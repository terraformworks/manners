"""Stdlib unit tests for linux/catalog_letters.py (mocks only batch convert; no Office)."""
from hashlib import sha256
from html.parser import HTMLParser
import json
import math
import os
import pathlib
import sqlite3
import stat
import sys
import tempfile
import threading
import unittest
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as xml_escape
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from catalog_letters import deliver, letter_paragraphs, records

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


def _make_observed_100():
    rows = []
    for i in range(100):
        title = 'Bearing <tag> & "Seal"' if i == 0 else f"Precision Assembly {i + 1:03d}"
        rows.append({
            "seed": 300 - i,
            "code": f"BRM-{1001 + i}",
            "revision": "R01",
            "title": title,
            "quantity": 10 + (i % 9),
        })
    return {"count": 100, "rows": rows}


def _expected_lines(rec, pin):
    return [
        "Synthetic stock note",
        f"Item: {rec['code']}",
        f"Revision: {rec['revision']}",
        f"Description: {rec['title']}",
        f"Quantity: {rec['quantity']} units",
        f"Source seed: {rec['seed']}",
        f"Source SHA-256: {pin}",
    ]


def _content_sha(lines):
    return sha256(("\n".join(lines) + "\n").encode("utf-8")).hexdigest()


class CatalogLettersTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="catalog-letters-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _write_observed(self, payload=None, name="observed.json"):
        data = _make_observed_100() if payload is None else payload
        raw = (json.dumps(data, sort_keys=True) + "\n").encode("utf-8")
        path = self.base / name
        path.write_bytes(raw)
        return path, raw, sha256(raw).hexdigest()

    def _make_fake_convert(self):
        lock = threading.Lock()
        state = {"active": 0, "max_active": 0, "calls": []}

        def fake_convert(sources, output_dir, profile, fmt):
            sources = [pathlib.Path(s) for s in sources]
            output_dir = pathlib.Path(output_dir)
            profile = pathlib.Path(profile)
            with lock:
                state["active"] += 1
                state["max_active"] = max(state["max_active"], state["active"])
                state["calls"].append({
                    "sources": sources,
                    "output_dir": output_dir,
                    "profile": profile,
                    "fmt": fmt,
                })
            try:
                if not 1 <= len(sources) <= 10:
                    raise AssertionError(f"Batch size must be in 1..10, got {len(sources)}")
                output_dir.mkdir(parents=True, exist_ok=True)
                outputs = []
                if fmt == "odt":
                    for src in sources:
                        dest = output_dir / f"{src.stem}.odt"
                        _write_minimal_odt(dest, _source_to_lines(src))
                        outputs.append(dest)
                    return outputs
                if fmt == "txt" or fmt.startswith("txt"):
                    for src in sources:
                        dest = output_dir / f"{src.stem}.txt"
                        lines = _read_odt_paragraphs(src)
                        dest.write_text("\n".join(lines) + "\n", encoding="utf-8")
                        outputs.append(dest)
                    return outputs
                raise ValueError(f"Unsupported format: {fmt}")
            finally:
                with lock:
                    state["active"] -= 1

        return state, fake_convert

    def _assert_blocked(self, fn, out, state):
        res = None
        raised = False
        try:
            res = fn()
        except (ValueError, RuntimeError, OSError):
            raised = True
        if not raised:
            self.assertEqual(res["status"], "blocked")
            self.assertEqual(res["rendered"], 0)
            self.assertGreater(len(res["errors"]), 0)
            saved = json.loads((out / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["status"], "blocked")
        elif (out / "index.json").is_file():
            saved = json.loads((out / "index.json").read_text(encoding="utf-8"))
            self.assertNotIn(saved["status"], ("complete", "stopped"))
        self.assertEqual(state["calls"], [], "blocked preflight must not invoke batch conversion")

    def test_records_and_letter_paragraphs_safe_keys_content_and_pins(self):
        _, raw, pin = self._write_observed()
        recs = records(raw, pin)
        self.assertEqual(len(recs), 30)
        self.assertEqual([r["seed"] for r in recs], list(range(300, 270, -1)))
        for r in recs:
            self.assertEqual(set(r.keys()), {"key", "seed", "code", "revision", "title", "quantity"})
            self.assertEqual(r["key"], f"{r['code']}--{r['revision']}")

        lines0 = letter_paragraphs(recs[0], pin)
        self.assertEqual(lines0, _expected_lines(recs[0], pin))
        self.assertEqual(lines0[3], 'Description: Bearing <tag> & "Seal"')

        # Bad pins rejected
        for bad_pin in ("0" * 64, pin.upper(), pin[:32]):
            with self.assertRaises(ValueError):
                records(raw, bad_pin)

        # Unsafe keys, duplicate identities, too few rows, and duplicate JSON keys rejected
        base = _make_observed_100()
        bad_payloads = []
        for bad_code in ("../escape", "BRM/1", "BRM.1", "-LEAD", ""):
            d = json.loads(json.dumps(base))
            d["rows"][0]["code"] = bad_code
            bad_payloads.append(("bad-code-" + bad_code, (json.dumps(d) + "\n").encode("utf-8")))
        for bad_rev in ("R01/2", "R.1", ".."):
            d = json.loads(json.dumps(base))
            d["rows"][0]["revision"] = bad_rev
            bad_payloads.append(("bad-rev-" + bad_rev, (json.dumps(d) + "\n").encode("utf-8")))
        dup_key = json.loads(json.dumps(base))
        dup_key["rows"][1]["code"] = dup_key["rows"][0]["code"]
        dup_key["rows"][1]["revision"] = dup_key["rows"][0]["revision"]
        bad_payloads.append(("dup-key", (json.dumps(dup_key) + "\n").encode("utf-8")))
        short = {"count": 29, "rows": base["rows"][:29]}
        bad_payloads.append(("too-few", (json.dumps(short) + "\n").encode("utf-8")))
        bad_payloads.append(("dup-json-field", b'{"count":30,"count":30,"rows":[]}'))

        for label, bad_raw in bad_payloads:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    records(bad_raw, sha256(bad_raw).hexdigest())

    def test_stop_10_resume_20_skip_30_batches_profiles_and_sibling_isolation(self):
        obs_path, obs_raw, pin = self._write_observed()
        expected_recs = records(obs_raw, pin)
        first_key = expected_recs[0]["key"]

        # Same-name sibling outside job directory must remain byte-unchanged
        sibling_dir = self.base / "sibling"
        sibling_dir.mkdir(mode=0o700)
        sibling_odt = sibling_dir / f"{first_key}.odt"
        _write_minimal_odt(sibling_odt, ["SIBLING SENTINEL DO NOT TOUCH"])
        sibling_sha = sha256(sibling_odt.read_bytes()).hexdigest()

        out = self.base / "letters-job"

        # Pass 1: stop_after=10 -> 10 verified, 20 pending, zero attempted leftovers
        st1, conv1 = self._make_fake_convert()
        idx1 = deliver(obs_path, out, pin=pin, stop_after=10, convert=conv1)
        self.assertTrue(out.is_dir() and not out.is_symlink())
        self.assertEqual(os.stat(out).st_mode & 0o077, 0)
        self.assertEqual(idx1, json.loads((out / "index.json").read_text(encoding="utf-8")))
        self.assertEqual(idx1["version"], 1)
        self.assertEqual(idx1["status"], "stopped")
        self.assertEqual(idx1["sourcePin"], pin)
        self.assertEqual(idx1["sourceKind"], "captured-chrome-cli")
        self.assertEqual(idx1["completed"], 10)
        self.assertEqual(idx1["remaining"], 20)
        self.assertEqual(idx1["rendered"], 10)
        self.assertEqual(idx1["skipped"], 0)
        self.assertEqual(idx1["errors"], [])
        self.assertTrue(isinstance(idx1["elapsedSeconds"], (int, float)) and not isinstance(idx1["elapsedSeconds"], bool))
        self.assertTrue(math.isfinite(idx1["elapsedSeconds"]) and idx1["elapsedSeconds"] >= 0)

        # Verify batch size <= 10, <= 2 concurrent, and distinct private profiles for odt vs txt
        self.assertLessEqual(st1["max_active"], 2)
        odt_calls_1 = [c for c in st1["calls"] if c["fmt"] == "odt"]
        txt_calls_1 = [c for c in st1["calls"] if c["fmt"] == "txt" or c["fmt"].startswith("txt")]
        self.assertEqual(sum(len(c["sources"]) for c in odt_calls_1), 10)
        self.assertEqual(sum(len(c["sources"]) for c in txt_calls_1), 10)
        home = pathlib.Path.home().resolve()
        odt_profiles = {c["profile"].resolve() for c in odt_calls_1}
        txt_profiles = {c["profile"].resolve() for c in txt_calls_1}
        self.assertTrue(odt_profiles.isdisjoint(txt_profiles))
        self.assertNotIn(home, odt_profiles | txt_profiles)

        # Verify first 10 ODTs and remaining 20 pending entries
        self.assertEqual(len(idx1["entries"]), 30)
        self.assertEqual(len(list((out / "letters").iterdir())), 10)
        first_ten_snap = {}
        for i, (rec, entry) in enumerate(zip(expected_recs, idx1["entries"])):
            self.assertEqual(entry["key"], rec["key"])
            self.assertEqual(entry["file"], f"letters/{rec['key']}.odt")
            self.assertEqual(entry["seed"], rec["seed"])
            lines = _expected_lines(rec, pin)
            csha = _content_sha(lines)
            if i < 10:
                self.assertEqual(entry["state"], "verified")
                odt_file = out / entry["file"]
                st_info = os.lstat(odt_file)
                self.assertTrue(stat.S_ISREG(st_info.st_mode))
                self.assertEqual(st_info.st_nlink, 1)
                raw_odt = odt_file.read_bytes()
                self.assertEqual(entry["sha256"], sha256(raw_odt).hexdigest())
                self.assertEqual(entry["contentSha256"], csha)
                self.assertEqual(_read_odt_paragraphs(odt_file), lines)
                first_ten_snap[rec["key"]] = (raw_odt, st_info.st_dev, st_info.st_ino)
            else:
                self.assertEqual(entry["state"], "pending")
                self.assertIsNone(entry["sha256"])
                self.assertIn(entry["contentSha256"], (None, csha))

        # Pass 2: normal resume -> renders 20, skips 10, preserves first 10 bytes & inodes
        st2, conv2 = self._make_fake_convert()
        idx2 = deliver(obs_path, out, pin=pin, convert=conv2)
        self.assertEqual(idx2, json.loads((out / "index.json").read_text(encoding="utf-8")))
        self.assertEqual(idx2["status"], "complete")
        self.assertEqual(idx2["completed"], 30)
        self.assertEqual(idx2["remaining"], 0)
        self.assertEqual(idx2["rendered"], 20)
        self.assertEqual(idx2["skipped"], 10)
        self.assertEqual(idx2["errors"], [])
        self.assertLessEqual(st2["max_active"], 2)
        self.assertEqual(sum(len(c["sources"]) for c in st2["calls"] if c["fmt"] == "odt"), 20)
        self.assertEqual(len(list((out / "letters").iterdir())), 30)

        for key, (old_bytes, old_dev, old_ino) in first_ten_snap.items():
            odt_file = out / "letters" / f"{key}.odt"
            st_info = os.lstat(odt_file)
            self.assertEqual(odt_file.read_bytes(), old_bytes)
            self.assertEqual((st_info.st_dev, st_info.st_ino), (old_dev, old_ino))

        for rec, entry in zip(expected_recs, idx2["entries"]):
            self.assertEqual(entry["state"], "verified")
            odt_file = out / entry["file"]
            lines = _expected_lines(rec, pin)
            self.assertEqual(entry["sha256"], sha256(odt_file.read_bytes()).hexdigest())
            self.assertEqual(entry["contentSha256"], _content_sha(lines))
            self.assertEqual(_read_odt_paragraphs(odt_file), lines)

        # Pass 3: restart on complete job -> 0 renders, 30 skipped, zero convert calls
        st3, conv3 = self._make_fake_convert()
        idx3 = deliver(obs_path, out, pin=pin, convert=conv3)
        self.assertEqual(idx3["status"], "complete")
        self.assertEqual(idx3["completed"], 30)
        self.assertEqual(idx3["remaining"], 0)
        self.assertEqual(idx3["rendered"], 0)
        self.assertEqual(idx3["skipped"], 30)
        self.assertEqual(st3["calls"], [])

        # Sibling ODT and observed input never modified
        self.assertEqual(sha256(sibling_odt.read_bytes()).hexdigest(), sibling_sha)
        self.assertEqual(obs_path.read_bytes(), obs_raw)

    def test_tamper_unknown_pending_file_and_attempted_state_block_before_convert(self):
        obs_path, obs_raw, pin = self._write_observed(name="tamper-obs.json")
        recs = records(obs_raw, pin)

        def seed_ten(label):
            out = self.base / label
            _, conv = self._make_fake_convert()
            idx = deliver(obs_path, out, pin=pin, stop_after=10, convert=conv)
            self.assertEqual(idx["status"], "stopped")
            return out

        # Case 1: byte-flipped verified ODT blocks before any conversion and is NOT regenerated
        out1 = seed_ten("tamper-byte")
        victim = out1 / "letters" / f"{recs[0]['key']}.odt"
        corrupted = bytearray(victim.read_bytes())
        corrupted[-1] ^= 0xFF
        victim.write_bytes(bytes(corrupted))
        st1, conv1 = self._make_fake_convert()
        self._assert_blocked(lambda: deliver(obs_path, out1, pin=pin, convert=conv1), out1, st1)
        self.assertEqual(victim.read_bytes(), bytes(corrupted))
        self.assertEqual(len(list((out1 / "letters").iterdir())), 10)

        # Case 2: unknown extra ODT in letters/ blocks before conversion
        out2 = seed_ten("unknown-odt")
        rogue = out2 / "letters" / "ROGUE--R00.odt"
        _write_minimal_odt(rogue, ["Rogue letter"])
        rogue_bytes = rogue.read_bytes()
        st2, conv2 = self._make_fake_convert()
        self._assert_blocked(lambda: deliver(obs_path, out2, pin=pin, convert=conv2), out2, st2)
        self.assertEqual(rogue.read_bytes(), rogue_bytes)

        # Case 3: pending output file already exists on disk -> blocks without overwriting/adopting
        out3 = seed_ten("pending-exists")
        pending_file = out3 / "letters" / f"{recs[10]['key']}.odt"
        pending_file.write_bytes(b"PREEXISTING-SENTINEL")
        st3, conv3 = self._make_fake_convert()
        self._assert_blocked(lambda: deliver(obs_path, out3, pin=pin, convert=conv3), out3, st3)
        self.assertEqual(pending_file.read_bytes(), b"PREEXISTING-SENTINEL")

        # Case 4: durable 'attempted' row in state.sqlite blocks with zero retries
        out4 = seed_ten("attempted-leftover")
        conn = sqlite3.connect(out4 / "state.sqlite")
        try:
            conn.execute("UPDATE letters SET state='attempted' WHERE key=?", (recs[10]["key"],))
            conn.commit()
        finally:
            conn.close()
        st4, conv4 = self._make_fake_convert()
        self._assert_blocked(lambda: deliver(obs_path, out4, pin=pin, convert=conv4), out4, st4)
        self.assertFalse((out4 / "letters" / f"{recs[10]['key']}.odt").exists())

    def test_no_overwrite_missing_ledger_symlink_and_bad_pins_refuse(self):
        obs_path, obs_raw, pin = self._write_observed(name="guard-obs.json")

        # Existing non-empty dir without state.sqlite must refuse without overwriting
        existing = self.base / "no-ledger-dir"
        existing.mkdir(mode=0o700)
        sentinel = existing / "keep.txt"
        sentinel.write_text("untouched", encoding="utf-8")
        st, conv = self._make_fake_convert()
        with self.assertRaises((ValueError, OSError)):
            deliver(obs_path, existing, pin=pin, convert=conv)
        self.assertEqual(st["calls"], [])
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")
        self.assertFalse((existing / "state.sqlite").exists())

        # Symlink out refused
        sym_out = self.base / "sym-letters"
        sym_out.symlink_to(existing, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            deliver(obs_path, sym_out, pin=pin, convert=conv)
        self.assertEqual(st["calls"], [])

        # Wrong pin on fresh out refuses before creating output
        bad_out = self.base / "bad-pin-out"
        with self.assertRaises((ValueError, OSError)):
            deliver(obs_path, bad_out, pin="0" * 64, convert=conv)
        self.assertEqual(st["calls"], [])
        self.assertFalse(os.path.lexists(bad_out))

        # Mismatched pin on resume refuses and preserves existing job
        res_out = self.base / "resume-wrong-pin"
        _, conv_seed = self._make_fake_convert()
        idx = deliver(obs_path, res_out, pin=pin, stop_after=10, convert=conv_seed)
        self.assertEqual(idx["status"], "stopped")
        other_data = _make_observed_100()
        other_data["rows"][0]["quantity"] += 1
        other_obs, _, other_pin = self._write_observed(other_data, name="other-obs.json")
        st_bad, conv_bad = self._make_fake_convert()
        with self.assertRaises((ValueError, OSError)):
            deliver(other_obs, res_out, pin=other_pin, convert=conv_bad)
        self.assertEqual(st_bad["calls"], [])
        self.assertEqual(len(list((res_out / "letters").iterdir())), 10)
        self.assertEqual(obs_path.read_bytes(), obs_raw)


if __name__ == "__main__":
    unittest.main()
