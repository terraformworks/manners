"""Stdlib unit tests for linux/catalog_report.py (mocks only _convert LO boundary)."""
from hashlib import sha256
from html.parser import HTMLParser
import json
import math
import os
import pathlib
import signal
import sys
import tempfile
import unittest
from unittest import mock
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as xml_escape
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import catalog_report
from catalog_report import create_report, paragraphs

MIME = b"application/vnd.oasis.opendocument.text"
MANIFEST_XML = (
    b'<?xml version="1.0" encoding="UTF-8"?>'
    b'<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" '
    b'manifest:version="1.2">'
    b'<manifest:file-entry manifest:full-path="/" '
    b'manifest:media-type="application/vnd.oasis.opendocument.text"/>'
    b'<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
    b"</manifest:manifest>"
)
ODT_NS = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"'
)
OFFICE_NS = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
T_ROOT = f"{{{OFFICE_NS}}}document-content"
T_BODY = f"{{{OFFICE_NS}}}body"
T_TEXT = f"{{{OFFICE_NS}}}text"
T_P = f"{{{TEXT_NS}}}p"
T_SPAN = f"{{{TEXT_NS}}}span"
T_S = f"{{{TEXT_NS}}}s"
T_TAB = f"{{{TEXT_NS}}}tab"
A_C = f"{{{TEXT_NS}}}c"

P_HASH = "a" * 64
S_HASH = "b" * 64


class _HtmlParagraphParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.paragraphs = []
        self._buf = None

    def handle_starttag(self, tag, attrs):
        if tag.lower() in ("p", "h1", "h2", "h3", "li"):
            self._buf = []

    def handle_endtag(self, tag):
        if tag.lower() in ("p", "h1", "h2", "h3", "li") and self._buf is not None:
            text = "".join(self._buf)
            if text:
                self.paragraphs.append(text)
            self._buf = None

    def handle_data(self, data):
        if self._buf is not None:
            self._buf.append(data)


def _extract_inline(elem, out):
    if elem.text:
        out.append(elem.text)
    for child in elem:
        if child.tag == T_SPAN:
            _extract_inline(child, out)
        elif child.tag == T_S:
            out.append(" " * int(child.attrib.get(A_C, "1")))
        elif child.tag == T_TAB:
            out.append("\t")
        if child.tail:
            out.append(child.tail)


def _read_odt_paragraphs(odt_path):
    with zipfile.ZipFile(odt_path, "r") as zf:
        infos = zf.infolist()
        if not infos or infos[0].filename != "mimetype" or infos[0].compress_type != zipfile.ZIP_STORED:
            raise AssertionError("ODT mimetype must be first stored entry")
        if zf.read(infos[0]) != MIME:
            raise AssertionError("Unexpected ODT mimetype")
        xml_bytes = zf.read("content.xml")
    root = ET.fromstring(xml_bytes.decode("utf-8-sig"))
    if root.tag != T_ROOT:
        raise AssertionError(f"Unexpected ODT root tag: {root.tag}")
    body = root.find(T_BODY)
    text_el = body.find(T_TEXT) if body is not None else None
    if text_el is None:
        raise AssertionError("Missing office:body/office:text")
    found = []
    for child in text_el:
        if child.tag == T_P:
            buf = []
            _extract_inline(child, buf)
            found.append("".join(buf))
    return found


def _write_minimal_odt(path, lines):
    body = "".join(f"<text:p>{xml_escape(line)}</text:p>" for line in lines)
    content = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<office:document-content {ODT_NS} office:version="1.2">'
        f"<office:body><office:text>{body}</office:text></office:body>"
        f"</office:document-content>"
    ).encode("utf-8")
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("mimetype", MIME, compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/manifest.xml", MANIFEST_XML, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("content.xml", content, compress_type=zipfile.ZIP_DEFLATED)


def _source_to_lines(source):
    suffix = source.suffix.lower()
    if suffix == ".odt":
        return _read_odt_paragraphs(source)
    raw = source.read_text(encoding="utf-8")
    stripped = raw.lstrip()
    if suffix in (".fodt", ".xml") or stripped.startswith("<?xml"):
        root = ET.fromstring(raw)
        lines = []
        for elem in root.iter(T_P):
            buf = []
            _extract_inline(elem, buf)
            lines.append("".join(buf))
        return lines
    if suffix in (".html", ".htm", ".xhtml") or stripped.lower().startswith(("<!doctype", "<html")):
        parser = _HtmlParagraphParser()
        parser.feed(raw)
        return parser.paragraphs
    return raw.splitlines()


def _sample_inputs():
    observed = {
        "count": 6,
        "rows": [
            {"seed": 300, "code": "BRM-1001", "revision": "R01", "title": 'Bearing <tag> & "Seal"', "quantity": 10},
            {"seed": 299, "code": "BRM-1002", "revision": "R01", "title": "Shaft Collar", "quantity": 10},
            {"seed": 298, "code": "BRM-1003", "revision": "R01", "title": "Clamp Plate", "quantity": 12},
            {"seed": 297, "code": "BRM-1004", "revision": "R01", "title": "Gasket Ring", "quantity": 5},
            {"seed": 296, "code": "BRM-1005", "revision": "R02", "title": "Guide Rail", "quantity": 8},
            {"seed": 295, "code": "BRM-1006", "revision": "R01", "title": "Pivot Pin", "quantity": 4},
        ],
    }
    # Deliberately shuffled stock rows to ensure deterministic sorted accountability.
    stock = {
        "version": 1,
        "source": "Synthetic stock register",
        "rows": [
            {"sourceKey": "S999", "code": "EXTRA-ONLY", "revision": "R00", "quantity": 11},
            {"sourceKey": "S005-DUP", "code": "BRM-1006", "revision": "R01", "quantity": 5},
            {"sourceKey": "S002", "code": "BRM-1002", "revision": "R01", "quantity": 17},
            {"sourceKey": "S004", "code": "BRM-1005", "revision": "STALE-R02", "quantity": 8},
            {"sourceKey": "S001", "code": "BRM-1001", "revision": "R01", "quantity": 10},
            {"sourceKey": "S005", "code": "BRM-1006", "revision": "R01", "quantity": 4},
            {"sourceKey": "S003", "code": "BRM-1003", "revision": "R01", "quantity": 9},
        ],
    }
    return observed, stock


def _sample_result(primary_hash=P_HASH, secondary_hash=S_HASH, title='Bearing <tag> & "Seal"'):
    return {
        "sourceHashes": {"primary": primary_hash, "secondary": secondary_hash},
        "matched": ["P001"],
        "exceptions": ["P002", "P003", "P004", "P005", "P006"],
        "rows": [
            {
                "primaryRef": "P001", "seed": 300, "code": "BRM-1001", "revision": "R01",
                "title": title, "primaryQuantity": 10, "status": "matched",
                "secondaryRefs": ["S001"], "secondaryQuantity": 10, "delta": 0,
            },
            {
                "primaryRef": "P002", "seed": 299, "code": "BRM-1002", "revision": "R01",
                "title": "Shaft Collar", "primaryQuantity": 10, "status": "quantity",
                "secondaryRefs": ["S002"], "secondaryQuantity": 17, "delta": 7,
            },
            {
                "primaryRef": "P003", "seed": 298, "code": "BRM-1003", "revision": "R01",
                "title": "Clamp Plate", "primaryQuantity": 12, "status": "quantity",
                "secondaryRefs": ["S003"], "secondaryQuantity": 9, "delta": -3,
            },
            {
                "primaryRef": "P004", "seed": 297, "code": "BRM-1004", "revision": "R01",
                "title": "Gasket Ring", "primaryQuantity": 5, "status": "missing",
                "secondaryRefs": [], "secondaryQuantity": None, "delta": None,
            },
            {
                "primaryRef": "P005", "seed": 296, "code": "BRM-1005", "revision": "R02",
                "title": "Guide Rail", "primaryQuantity": 8, "status": "wrong_revision",
                "secondaryRefs": ["S004"], "secondaryQuantity": None, "delta": None,
            },
            {
                "primaryRef": "P006", "seed": 295, "code": "BRM-1006", "revision": "R01",
                "title": "Pivot Pin", "primaryQuantity": 4, "status": "ambiguous",
                "secondaryRefs": ["S005", "S005-DUP"], "secondaryQuantity": None, "delta": None,
            },
        ],
        "secondary": [
            {"sourceKey": "S001", "code": "BRM-1001", "revision": "R01", "quantity": 10, "primaryRefs": ["P001"], "used": True},
            {"sourceKey": "S002", "code": "BRM-1002", "revision": "R01", "quantity": 17, "primaryRefs": ["P002"], "used": True},
            {"sourceKey": "S003", "code": "BRM-1003", "revision": "R01", "quantity": 9, "primaryRefs": ["P003"], "used": True},
            {"sourceKey": "S004", "code": "BRM-1005", "revision": "STALE-R02", "quantity": 8, "primaryRefs": ["P005"], "used": False},
            {"sourceKey": "S005", "code": "BRM-1006", "revision": "R01", "quantity": 4, "primaryRefs": ["P006"], "used": False},
            {"sourceKey": "S005-DUP", "code": "BRM-1006", "revision": "R01", "quantity": 5, "primaryRefs": ["P006"], "used": False},
            {"sourceKey": "S999", "code": "EXTRA-ONLY", "revision": "R00", "quantity": 11, "primaryRefs": [], "used": False},
        ],
        "unusedSecondary": ["S004", "S005", "S005-DUP", "S999"],
        "totals": {
            "primaryRows": 6, "secondaryRows": 7, "matched": 1, "exceptions": 5,
            "unusedSecondary": 4, "primaryQuantity": 49, "secondaryQuantity": 64,
        },
    }


def _expected_paragraphs(primary_hash=P_HASH, secondary_hash=S_HASH, title='Bearing <tag> & "Seal"'):
    p1 = f"P001 | BRM-1001@R01 | matched | browser=10 | stock=10 | delta=0 | stock refs=S001 | {title}"
    p2 = "P002 | BRM-1002@R01 | quantity | browser=10 | stock=17 | delta=7 | stock refs=S002 | Shaft Collar"
    p3 = "P003 | BRM-1003@R01 | quantity | browser=12 | stock=9 | delta=-3 | stock refs=S003 | Clamp Plate"
    p4 = "P004 | BRM-1004@R01 | missing | browser=5 | stock=- | delta=- | stock refs=- | Gasket Ring"
    p5 = "P005 | BRM-1005@R02 | wrong_revision | browser=8 | stock=- | delta=- | stock refs=S004 | Guide Rail"
    p6 = "P006 | BRM-1006@R01 | ambiguous | browser=4 | stock=- | delta=- | stock refs=S005,S005-DUP | Pivot Pin"
    s1 = "S001 | BRM-1001@R01 | quantity=10 | browser refs=P001 | used"
    s2 = "S002 | BRM-1002@R01 | quantity=17 | browser refs=P002 | used"
    s3 = "S003 | BRM-1003@R01 | quantity=9 | browser refs=P003 | used"
    s4 = "S004 | BRM-1005@STALE-R02 | quantity=8 | browser refs=P005 | unused"
    s5 = "S005 | BRM-1006@R01 | quantity=4 | browser refs=P006 | unused"
    s5d = "S005-DUP | BRM-1006@R01 | quantity=5 | browser refs=P006 | unused"
    s9 = "S999 | EXTRA-ONLY@R00 | quantity=11 | browser refs=- | unused"
    return [
        "Synthetic stock register reconciliation",
        "Browser rows: 6 | Stock rows: 7 | Matched: 1 | Exceptions: 5 | Unused stock rows: 4",
        "Quantity totals (all rows): browser=49 | stock=64",
        f"Browser SHA-256: {primary_hash}",
        f"Stock SHA-256: {secondary_hash}",
        "Exceptions",
        p2, p3, p4, p5, p6,
        "Unused stock rows",
        s4, s5, s5d, s9,
        "Key-by-key reconciliation",
        p1, p2, p3, p4, p5, p6,
        "Stock row accountability",
        s1, s2, s3, s4, s5, s5d, s9,
    ]


class CatalogReportTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="catalog-report-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _write_inputs(self, subdir="inputs"):
        folder = self.base / subdir
        folder.mkdir(mode=0o700)
        os.chmod(folder, 0o700)
        observed, stock = _sample_inputs()
        obs_path = folder / "observed.json"
        stk_path = folder / "stock.json"
        obs_bytes = (json.dumps(observed, indent=2) + "\n").encode("utf-8")
        stk_bytes = (json.dumps(stock, indent=2) + "\n").encode("utf-8")
        obs_path.write_bytes(obs_bytes)
        stk_path.write_bytes(stk_bytes)
        return (
            obs_path,
            stk_path,
            sha256(obs_bytes).hexdigest(),
            sha256(stk_bytes).hexdigest(),
            obs_bytes,
            stk_bytes,
        )

    def _make_fake_convert(self, calls, *, corrupt_odt=False, tamper_reopen=False):
        def fake_convert(source, output_dir, profile, fmt):
            source = pathlib.Path(source)
            output_dir = pathlib.Path(output_dir)
            profile = pathlib.Path(profile)
            calls.append({"source": source, "output_dir": output_dir, "profile": profile, "fmt": fmt})
            output_dir.mkdir(parents=True, exist_ok=True)
            if fmt == "odt":
                dest = output_dir / f"{source.stem}.odt"
                lines = _source_to_lines(source)
                if corrupt_odt:
                    lines = ["Tampered paragraph"]
                _write_minimal_odt(dest, lines)
                return dest
            if fmt == "txt" or fmt.startswith("txt"):
                dest = output_dir / f"{source.stem}.txt"
                lines = _read_odt_paragraphs(source)
                if tamper_reopen:
                    lines = lines[:-1]
                dest.write_text("\n".join(lines) + "\n", encoding="utf-8")
                return dest
            raise ValueError(f"Unsupported format: {fmt}")

        return fake_convert

    def test_report_separates_review_from_appendices_without_splitting_rows(self):
        lines = _expected_paragraphs()
        tree = ET.fromstring(catalog_report._flat_odt(lines))
        ns = catalog_report.NS
        styles = {s.get('{%s}name' % ns['style']): s for s in tree.findall('.//style:style', ns)}
        rows = tree.findall('.//office:text/text:p', ns)
        self.assertEqual(len(rows), len(lines))

        def props(index):
            style = styles[rows[index].get('{%s}style-name' % ns['text'])]
            return style.find('style:paragraph-properties', ns)

        for heading in ('Key-by-key reconciliation', 'Stock row accountability'):
            at = lines.index(heading)
            self.assertEqual(props(at).get('{%s}break-before' % ns['fo']), 'page')
            self.assertEqual(props(at).get('{%s}keep-with-next' % ns['fo']), 'always')
            self.assertEqual(props(at+1).get('{%s}keep-together' % ns['fo']), 'always')

    def test_paragraphs_exact_grammar_order_and_no_truncation(self):
        long_title = 'Bearing <tag> & "Seal" ' + ("X" * 120)
        res = _sample_result(title=long_title)
        got = paragraphs(res)
        expected = _expected_paragraphs(title=long_title)
        self.assertEqual(got, expected)
        self.assertEqual(paragraphs(res), expected)  # deterministic

        # Exceptions and unused sections precede full key-by-key and accountability appendices
        self.assertLess(got.index("Exceptions"), got.index("Unused stock rows"))
        self.assertLess(got.index("Unused stock rows"), got.index("Key-by-key reconciliation"))
        self.assertLess(got.index("Key-by-key reconciliation"), got.index("Stock row accountability"))

    def test_paragraphs_clean_run_uses_none_placeholders(self):
        clean = {
            "sourceHashes": {"primary": P_HASH, "secondary": S_HASH},
            "matched": ["P001"],
            "exceptions": [],
            "rows": [
                {
                    "primaryRef": "P001", "seed": 300, "code": "BRM-1001", "revision": "R01",
                    "title": "Clean Part", "primaryQuantity": 10, "status": "matched",
                    "secondaryRefs": ["S001"], "secondaryQuantity": 10, "delta": 0,
                },
            ],
            "secondary": [
                {"sourceKey": "S001", "code": "BRM-1001", "revision": "R01", "quantity": 10, "primaryRefs": ["P001"], "used": True},
            ],
            "unusedSecondary": [],
            "totals": {
                "primaryRows": 1, "secondaryRows": 1, "matched": 1, "exceptions": 0,
                "unusedSecondary": 0, "primaryQuantity": 10, "secondaryQuantity": 10,
            },
        }
        got = paragraphs(clean)
        self.assertEqual(
            got,
            [
                "Synthetic stock register reconciliation",
                "Browser rows: 1 | Stock rows: 1 | Matched: 1 | Exceptions: 0 | Unused stock rows: 0",
                "Quantity totals (all rows): browser=10 | stock=10",
                f"Browser SHA-256: {P_HASH}",
                f"Stock SHA-256: {S_HASH}",
                "Exceptions",
                "None",
                "Unused stock rows",
                "None",
                "Key-by-key reconciliation",
                "P001 | BRM-1001@R01 | matched | browser=10 | stock=10 | delta=0 | stock refs=S001 | Clean Part",
                "Stock row accountability",
                "S001 | BRM-1001@R01 | quantity=10 | browser refs=P001 | used",
            ],
        )

    def test_create_report_two_distinct_profiles_odt_reopen_hashes_and_escaping(self):
        obs_path, stk_path, pin, stock_pin, obs_bytes, stk_bytes = self._write_inputs()
        out = self.base / "report-out"
        calls = []
        with mock.patch.object(catalog_report, "_convert", side_effect=self._make_fake_convert(calls)):
            result = create_report(obs_path, stk_path, out, pin=pin, stock_pin=stock_pin)

        # Two separate conversions in two distinct private profiles (not inherited HOME)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["fmt"], "odt")
        self.assertTrue(calls[1]["fmt"] == "txt" or calls[1]["fmt"].startswith("txt"))
        p1, p2 = calls[0]["profile"].resolve(), calls[1]["profile"].resolve()
        self.assertNotEqual(p1, p2)
        home = pathlib.Path.home().resolve()
        self.assertNotEqual(p1, home)
        self.assertNotEqual(p2, home)

        # Output dir private and exact artifacts present as regular non-symlink files
        self.assertTrue(out.is_dir() and not out.is_symlink())
        self.assertEqual(os.stat(out).st_mode & 0o077, 0)
        odt_path = out / "report.odt"
        rec_path = out / "reconciliation.json"
        reopen_path = out / "reopen.txt"
        res_path = out / "result.json"
        for artifact in (odt_path, rec_path, reopen_path, res_path):
            self.assertTrue(artifact.is_file() and not artifact.is_symlink(), f"missing {artifact.name}")

        # ODT paragraphs (with XML-escaped title '<3> & "Seal"') match reopen.txt and paragraphs()
        expected_lines = _expected_paragraphs(primary_hash=pin, secondary_hash=stock_pin)
        reconciliation = json.loads(rec_path.read_text(encoding="utf-8"))
        self.assertEqual(paragraphs(reconciliation), expected_lines)
        self.assertEqual(_read_odt_paragraphs(odt_path), expected_lines)
        self.assertEqual(reopen_path.read_text(encoding="utf-8").splitlines(), expected_lines)

        # result.json matches return value, carries exact hashes & measured timings, no ratio/cost
        saved_result = json.loads(res_path.read_text(encoding="utf-8"))
        self.assertEqual(result, saved_result)
        self.assertIsInstance(result["status"], str)
        self.assertTrue(result["status"])
        self.assertEqual(result["sourceHashes"], {"primary": pin, "secondary": stock_pin})
        self.assertEqual(result["odtSha256"], sha256(odt_path.read_bytes()).hexdigest())
        self.assertEqual(result["reconciliationSha256"], sha256(rec_path.read_bytes()).hexdigest())
        self.assertEqual(result["reopenSha256"], sha256(reopen_path.read_bytes()).hexdigest())
        for key in ("elapsedSeconds", "convertSeconds", "reopenSeconds"):
            val = result[key]
            self.assertTrue(isinstance(val, (int, float)) and not isinstance(val, bool))
            self.assertTrue(math.isfinite(val) and val >= 0)
        for forbidden in ("speedRatio", "humanRatio", "speedup", "humanSeconds", "costUsd"):
            self.assertNotIn(forbidden, result)

        # Inputs never mutated
        self.assertEqual(obs_path.read_bytes(), obs_bytes)
        self.assertEqual(stk_path.read_bytes(), stk_bytes)

    def test_no_overwrite_and_bad_pins_refuse_before_convert_without_input_mutation(self):
        obs_path, stk_path, pin, stock_pin, obs_bytes, stk_bytes = self._write_inputs("guard-inputs")

        # Existing destination directory must not be overwritten
        existing = self.base / "existing-out"
        existing.mkdir(mode=0o700)
        sentinel = existing / "keep.txt"
        sentinel.write_text("untouched", encoding="utf-8")
        calls = []
        with mock.patch.object(catalog_report, "_convert", side_effect=self._make_fake_convert(calls)):
            with self.assertRaises((ValueError, OSError)):
                create_report(obs_path, stk_path, existing, pin=pin, stock_pin=stock_pin)
        self.assertEqual(calls, [])
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")

        # Symlink destination must be refused
        sym_out = self.base / "sym-out"
        sym_out.symlink_to(existing, target_is_directory=True)
        with mock.patch.object(catalog_report, "_convert", side_effect=self._make_fake_convert(calls)):
            with self.assertRaises((ValueError, OSError)):
                create_report(obs_path, stk_path, sym_out, pin=pin, stock_pin=stock_pin)
        self.assertEqual(calls, [])

        # Wrong or malformed pins must refuse before creating output or invoking _convert
        bad_pin_cases = (
            ("wrong-primary", "0" * 64, stock_pin),
            ("wrong-stock", pin, "f" * 64),
            ("uppercase-pin", pin.upper(), stock_pin),
            ("short-pin", pin[:32], stock_pin),
        )
        for label, p_arg, s_arg in bad_pin_cases:
            with self.subTest(case=label):
                out = self.base / f"bad-{label}"
                with mock.patch.object(catalog_report, "_convert", side_effect=self._make_fake_convert(calls)):
                    with self.assertRaises((ValueError, OSError)):
                        create_report(obs_path, stk_path, out, pin=p_arg, stock_pin=s_arg)
                self.assertEqual(calls, [])
                self.assertFalse(os.path.lexists(out))

        self.assertEqual(obs_path.read_bytes(), obs_bytes)
        self.assertEqual(stk_path.read_bytes(), stk_bytes)

    def test_corrupt_odt_and_reopen_mismatch_fail_closed(self):
        obs_path, stk_path, pin, stock_pin, _, _ = self._write_inputs("tamper-inputs")

        # Tampered ODT content fails verification
        calls_odt = []
        out_odt = self.base / "bad-odt-out"
        with mock.patch.object(
            catalog_report, "_convert", side_effect=self._make_fake_convert(calls_odt, corrupt_odt=True)
        ):
            with self.assertRaises((ValueError, RuntimeError, OSError)):
                create_report(obs_path, stk_path, out_odt, pin=pin, stock_pin=stock_pin)
        self.assertFalse((out_odt / "result.json").exists())

        # Reopen text mismatch fails verification
        calls_txt = []
        out_txt = self.base / "bad-reopen-out"
        with mock.patch.object(
            catalog_report, "_convert", side_effect=self._make_fake_convert(calls_txt, tamper_reopen=True)
        ):
            with self.assertRaises((ValueError, RuntimeError, OSError)):
                create_report(obs_path, stk_path, out_txt, pin=pin, stock_pin=stock_pin)
        self.assertFalse((out_txt / "result.json").exists())

    def test_cli_main_sigterm_kills_and_reaps_headless_office_group(self):
        obs_path, stk_path, pin, stock_pin, obs_bytes, stk_bytes = self._write_inputs("sigterm-inputs")
        out = self.base / "sigterm-out"
        old_umask = os.umask(0o077)
        os.umask(old_umask)
        self.addCleanup(os.umask, old_umask)

        registered = {}
        popen_calls = []
        killpg_calls = []

        class FakeChild:
            def __init__(self, pid):
                self.pid = pid
                self.returncode = None
                self.wait_calls = []

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.wait_calls.append(timeout)
                if len(self.wait_calls) == 1:
                    handler = registered.get(signal.SIGTERM)
                    if not callable(handler):
                        raise AssertionError("CLI main must register a SIGTERM handler before waiting on soffice")
                    handler(signal.SIGTERM, None)
                    raise AssertionError("SIGTERM handler must raise SystemExit so _convert finally kills soffice")
                return self.returncode

        child = FakeChild(pid=42424)

        def fake_signal(sig, handler):
            prev = registered.get(sig, signal.SIG_DFL)
            registered[sig] = handler
            return prev

        def fake_popen(argv, **kwargs):
            popen_calls.append((argv, kwargs))
            return child

        def fake_killpg(pgid, sig):
            killpg_calls.append((pgid, sig))
            if pgid == child.pid:
                child.returncode = -int(sig)

        argv = [str(obs_path), str(stk_path), str(out), "--pin", pin, "--stock-pin", stock_pin]
        with mock.patch.object(catalog_report, "_soffice", return_value="/usr/bin/soffice"), \
                mock.patch.object(catalog_report.signal, "signal", side_effect=fake_signal), \
                mock.patch.object(catalog_report.subprocess, "Popen", side_effect=fake_popen), \
                mock.patch.object(catalog_report.os, "killpg", side_effect=fake_killpg):
            with self.assertRaises(SystemExit) as ctx:
                catalog_report.main(argv)

        self.assertNotEqual(ctx.exception.code, 0)
        self.assertEqual(len(popen_calls), 1)

        # Verify detached headless Writer argv and uninherited GPU/display-free env
        cmd, kwargs = popen_calls[0]
        self.assertIsInstance(cmd, list)
        self.assertFalse(kwargs.get("shell", False))
        self.assertIs(kwargs.get("start_new_session"), True)
        for flag in ("--headless", "--invisible", "--nologo", "--nodefault", "--norestore", "--nolockcheck", "--convert-to"):
            self.assertIn(flag, cmd)
        self.assertTrue(any(arg.startswith("-env:UserInstallation=file://") for arg in cmd))
        env = kwargs["env"]
        self.assertNotIn("DISPLAY", env)
        self.assertNotIn("WAYLAND_DISPLAY", env)
        self.assertEqual(env.get("SAL_USE_VCLPLUGIN"), "svp")
        self.assertEqual(env.get("SAL_DISABLE_OPENCL"), "1")
        self.assertEqual(env.get("SAL_DISABLESKIA"), "1")
        self.assertNotEqual(pathlib.Path(env["HOME"]).resolve(), pathlib.Path.home().resolve())

        # Verify _convert finally killed private process group and reaped child; no result.json
        self.assertEqual(killpg_calls, [(child.pid, signal.SIGKILL)])
        self.assertEqual(len(child.wait_calls), 2)
        self.assertEqual(child.poll(), -signal.SIGKILL)
        self.assertFalse((out / "result.json").exists())
        self.assertEqual(obs_path.read_bytes(), obs_bytes)
        self.assertEqual(stk_path.read_bytes(), stk_bytes)


if __name__ == "__main__":
    unittest.main()
