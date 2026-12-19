#!/usr/bin/env python3
"""Independent verifier for exact ASCII paragraphs in synthetic Writer ODT archives."""
import json, os, stat, sys, zipfile, zlib
import xml.etree.ElementTree as ET

MIME = b"application/vnd.oasis.opendocument.text"
OFFICE, TEXT = "urn:oasis:names:tc:opendocument:xmlns:office:1.0", "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
MAX_FILE, MAX_XML, MAX_TEXT, MAX_ENTRIES, MAX_PARAS, MAX_DEPTH = 4_000_000, 1_048_576, 65_536, 256, 1024, 32
T_ROOT, T_BODY, T_TEXT = f"{{{OFFICE}}}document-content", f"{{{OFFICE}}}body", f"{{{OFFICE}}}text"
T_FORMS, T_SEQ_DECLS, T_SEQ_DECL = f"{{{OFFICE}}}forms", f"{{{TEXT}}}sequence-decls", f"{{{TEXT}}}sequence-decl"
T_P, T_SPAN, T_S, T_TAB, A_C = f"{{{TEXT}}}p", f"{{{TEXT}}}span", f"{{{TEXT}}}s", f"{{{TEXT}}}tab", f"{{{TEXT}}}c"

def _read_bounded(zf, info, limit):
    if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED): return None
    if (info.flag_bits & 0x1) or info.file_size < 0 or info.file_size > limit: return None
    with zf.open(info, "r") as fp: data = fp.read(limit + 1)
    return data if len(data) <= limit else None

def _extract_inline(elem, out, total, depth):
    if depth > MAX_DEPTH: return None
    if elem.text:
        total += len(elem.text)
        if total > MAX_TEXT: return None
        out.append(elem.text)
    for child in elem:
        if child.tag == T_SPAN:
            total = _extract_inline(child, out, total, depth + 1)
            if total is None: return None
        elif child.tag == T_S:
            c_raw = child.attrib.get(A_C, "1")
            if len(child) or child.text or not (c_raw.isascii() and c_raw.isdigit()): return None
            cnt = int(c_raw)
            if cnt < 1 or total + cnt > MAX_TEXT: return None
            total += cnt; out.append(" " * cnt)
        elif child.tag == T_TAB:
            if len(child) or child.text or total + 1 > MAX_TEXT: return None
            total += 1; out.append("\t")
        else: return None
        if child.tail:
            total += len(child.tail)
            if total > MAX_TEXT: return None
            out.append(child.tail)
    return total

def _valid_prelude(elem):
    if (elem.text or "").strip(): return False
    if elem.tag == T_FORMS: return len(elem) == 0
    if elem.tag == T_SEQ_DECLS:
        return all(c.tag == T_SEQ_DECL and len(c) == 0 and not (c.text or "").strip() and not (c.tail or "").strip() for c in elem)
    return False

def _check_xml(raw, expected, allow_trailing_empty):
    text_xml = raw.decode("utf-8-sig")
    if "<!DOCTYPE" in text_xml.upper() or "<!ENTITY" in text_xml.upper(): return False
    root = ET.fromstring(text_xml)
    if root.tag != T_ROOT: return False
    bodies = [c for c in root if c.tag == T_BODY]
    if len(bodies) != 1 or (bodies[0].text or "").strip() or len(bodies[0]) != 1 or bodies[0][0].tag != T_TEXT: return False
    doc = bodies[0][0]
    if (doc.text or "").strip() or (doc.tail or "").strip(): return False
    paras = []
    for child in doc:
        if (child.tail or "").strip(): return False
        if child.tag == T_P:
            if len(paras) >= MAX_PARAS: return False
            buf = []
            if _extract_inline(child, buf, 0, 0) is None: return False
            paras.append("".join(buf))
        elif not paras and _valid_prelude(child): continue
        else: return False
    if allow_trailing_empty:
        return paras[:1] == expected and all(p == "" for p in paras[1:])
    return paras == expected

def check(path, expected):
    """Lists require exact paragraphs. Single-line Writer imports may end in blank paragraphs."""
    single_line = isinstance(expected, str)
    if single_line:
        expected = [expected]
    if not isinstance(expected, list) or not 1 <= len(expected) <= MAX_PARAS: return False
    if any(not isinstance(p, str) or not p.strip() or not p.isascii() or len(p)>MAX_TEXT for p in expected): return False
    try:
        p = os.fspath(path)
        if not isinstance(p, str) or not p or "\x00" in p: return False
        st = os.lstat(p)
        if not stat.S_ISREG(st.st_mode) or st.st_size <= 0 or st.st_size > MAX_FILE: return False
        with zipfile.ZipFile(p, "r") as zf:
            infos = zf.infolist()
            if not infos or len(infos) > MAX_ENTRIES: return False
            if infos[0].filename != "mimetype" or infos[0].compress_type != zipfile.ZIP_STORED: return False
            if sum(1 for i in infos if i.filename == "mimetype") != 1: return False
            c_infos = [i for i in infos if i.filename == "content.xml"]
            if len(c_infos) != 1 or _read_bounded(zf, infos[0], len(MIME)) != MIME: return False
            raw_xml = _read_bounded(zf, c_infos[0], MAX_XML)
        return raw_xml is not None and _check_xml(raw_xml, expected, single_line)
    except (OSError, TypeError, ValueError, NotImplementedError, zipfile.BadZipFile, zipfile.LargeZipFile, zlib.error, ET.ParseError):
        return False

def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    ok = len(args) == 2 and check(args[0], args[1])
    print(json.dumps({"pass": ok}, separators=(",", ":"))); return 0 if ok else 1

if __name__ == "__main__": raise SystemExit(main())
