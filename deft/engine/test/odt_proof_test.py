import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))
from linux.odt_proof import check

MIME = b"application/vnd.oasis.opendocument.text"
MANIFEST = (
    b'<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">'
    b'<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>'
    b'<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>'
)
NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"'
EXPECTED = ["Widget Alpha", "42 units"]


def doc(body, kind="office:text"):
    return f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {NS} office:version="1.2"><office:body><{kind}>{body}</{kind}></office:body></office:document-content>'.encode()


class OdtProofTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def odt(self, name, content, mime=MIME, extra=None):
        p = self.root / name
        with zipfile.ZipFile(p, "w") as zf:
            if mime is not None:
                zf.writestr("mimetype", mime, compress_type=zipfile.ZIP_STORED)
            zf.writestr("META-INF/manifest.xml", MANIFEST)
            if content is not None:
                zf.writestr("content.xml", content)
            for k, v in (extra or {}).items():
                zf.writestr(k, v)
        return str(p)

    def test_valid_mimetype_paragraphs_and_spans(self):
        ok = self.odt("ok.odt", doc("\n  <text:p>Widget Alpha</text:p>\n  <text:p>42 units</text:p>\n"))
        sp = self.odt("sp.odt", doc("<text:p>Widget <text:span>Alpha</text:span></text:p><text:p><text:span>42</text:span> units</text:p>"))
        self.assertIs(check(ok, EXPECTED), True)
        self.assertIs(check(sp, EXPECTED), True)

    def test_exact_list_and_single_line_writer_contracts(self):
        single = self.odt("single.odt", doc("<text:p>Widget Alpha</text:p><text:p/>"))
        self.assertIs(check(single, "Widget Alpha"), True)
        self.assertIs(check(single, ["Widget Alpha"]), False)
        extra = "<text:p>Widget Alpha</text:p><text:p>42 units</text:p><text:p/>"
        self.assertIs(check(self.odt("extra-empty.odt", doc(extra)), EXPECTED), False)
        self.assertIs(check(single, []), False)
        self.assertIs(check(single, ["Widget Alpha", ""]), False)

    def test_unsupported_compression_returns_false(self):
        path = self.root / "unsupported.odt"
        self.odt(path.name, doc("<text:p>Widget Alpha</text:p>"))
        data = bytearray(path.read_bytes())
        # Change the compression method of content.xml in both ZIP headers.
        for header, offset in [(b"PK\x03\x04", 8), (b"PK\x01\x02", 10)]:
            index = data.rindex(header) + offset
            data[index:index + 2] = b"\xff\xff"
        path.write_bytes(data)
        self.assertIs(check(path, "Widget Alpha"), False)

    def test_decoy_tables(self):
        t1 = doc("<table:table><table:table-row><table:table-cell><text:p>Widget Alpha</text:p><text:p>42 units</text:p></table:table-cell></table:table-row></table:table>")
        t2 = doc("<text:p>Widget Alpha</text:p><text:p>42 units</text:p><table:table><table:table-row><table:table-cell><text:p>Decoy</text:p></table:table-cell></table:table-row></table:table>")
        self.assertIs(check(self.odt("t1.odt", t1), EXPECTED), False)
        self.assertIs(check(self.odt("t2.odt", t2), EXPECTED), False)

    def test_wrong_metadata(self):
        body = doc("<text:p>Widget Alpha</text:p><text:p>42 units</text:p>")
        meta = b'<?xml version="1.0"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Widget Alpha</dc:title><dc:description>42 units</dc:description></office:meta></office:document-meta>'
        for path in [
            self.odt("m1.odt", body, mime=b"application/vnd.oasis.opendocument.spreadsheet"),
            self.odt("m2.odt", body, mime=None),
            self.odt("m3.odt", doc("<text:p>Widget Alpha</text:p><text:p>42 units</text:p>", "office:spreadsheet")),
            self.odt("m4.odt", doc("<text:p>Wrong</text:p>"), extra={"meta.xml": meta}),
        ]:
            self.assertIs(check(path, EXPECTED), False)

    def test_missing_extra_whitespace_and_wrong_text(self):
        for i, body in enumerate([
            "<text:p>Widget Alpha</text:p>",
            "<text:p>Widget Alpha</text:p><text:p>42 units</text:p><text:p>Extra</text:p>",
            "",
            "<text:p>   </text:p><text:p>\t</text:p>",
            "<text:p>Widget Alpha</text:p><text:p>   </text:p><text:p>42 units</text:p>",
            "<text:p>Widget Alpha 42 units</text:p>",
            "<text:p>WidgetAlpha</text:p><text:p>42 units</text:p>",
            "<text:p>  Widget Alpha  </text:p><text:p>42 units</text:p>",
            "<text:p>Widget Beta</text:p><text:p>42 units</text:p>",
            "<text:p>42 units</text:p><text:p>Widget Alpha</text:p>",
            "<text:p>Widget Alpha extra</text:p><text:p>42 units</text:p>",
        ]):
            self.assertIs(check(self.odt(f"c{i}.odt", doc(body)), EXPECTED), False)

    def test_corrupt_and_malformed(self):
        raw, trunc = self.root / "raw.odt", self.root / "trunc.odt"
        raw.write_bytes(b"not a zip archive")
        good = Path(self.odt("g.odt", doc("<text:p>Widget Alpha</text:p><text:p>42 units</text:p>"))).read_bytes()
        trunc.write_bytes(good[: len(good) // 2])
        for path in [
            str(raw), str(trunc), str(self.root / "missing.odt"),
            self.odt("nocontent.odt", None),
            self.odt("broken.odt", b"<office:document-content><text:p>Widget Alpha"),
            self.odt("wrongroot.odt", b"<root><p>Widget Alpha</p><p>42 units</p></root>"),
            self.odt("badutf8.odt", b"\xff\xfe<text:p>Widget Alpha</text:p>"),
        ]:
            self.assertIs(check(path, EXPECTED), False)


if __name__ == "__main__":
    unittest.main()
