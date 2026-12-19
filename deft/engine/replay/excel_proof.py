"""Independent stdlib grader for synthetic replay/excel_fixture.py workbooks."""
import os
import posixpath
import re
import stat
import xml.etree.ElementTree as ET
import zipfile
import zlib

NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
MAX_FILE_BYTES = 2_000_000
MAX_MEMBERS = 64
CELL_RE = re.compile(r'^([A-E])([1-9])$')
INT_RE = re.compile(r'^-?[0-9]+(?:\.0+)?$')
SUM_RE = re.compile(r'^SUM\(\$?([A-Z]+)\$?([1-9][0-9]*):\$?([A-Z]+)\$?([1-9][0-9]*)\)$')
HEADERS = ('Warehouse', 'Item', 'Quantity', 'UnitPrice', 'LineTotal')


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _norm_sum(formula):
    if not isinstance(formula, str):
        return None
    s = formula.strip()
    m = SUM_RE.fullmatch(s)
    return f'SUM({m.group(1)}{m.group(2)}:{m.group(3)}{m.group(4)})' if m else s


def _parse_int_text(text):
    if text is None:
        return None
    s = text.strip()
    return int(s.split('.', 1)[0]) if INT_RE.fullmatch(s) else None


def _read_xml(zf, name):
    info = zf.getinfo(name)
    if info.file_size > MAX_FILE_BYTES:
        raise ValueError('XML member too large')
    raw = zf.read(info)
    if len(raw) > MAX_FILE_BYTES or b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
        raise ValueError('Unsafe or oversized XML')
    return ET.fromstring(raw.decode('utf-8'))


def _resolve_target(target):
    if not target or target.startswith('..') or '://' in target:
        raise ValueError('Unsafe worksheet target')
    norm = posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join('xl', target))
    if not norm.startswith('xl/') or '..' in norm.split('/'):
        raise ValueError('Target escapes xl/')
    return norm


def _read_shared_strings(zf):
    if 'xl/sharedStrings.xml' not in zf.namelist():
        return []
    root = _read_xml(zf, 'xl/sharedStrings.xml')
    out = []
    for si in root.findall(f'{{{NS_MAIN}}}si'):
        out.append(''.join(t.text or '' for t in si.iter(f'{{{NS_MAIN}}}t')))
    return out


def _parse_sheet(root, shared):
    if root.tag != f'{{{NS_MAIN}}}worksheet':
        raise ValueError('Unexpected worksheet root')
    data, = root.findall(f'{{{NS_MAIN}}}sheetData')
    cells, hidden_rows, seen = {}, set(), set()
    for row_el in data.findall(f'{{{NS_MAIN}}}row'):
        r_attr = row_el.attrib.get('r')
        if not r_attr or not re.fullmatch('[1-9]', r_attr) or r_attr in seen:
            raise ValueError('Invalid or duplicate fixture row')
        seen.add(r_attr)
        if row_el.attrib.get('hidden', '0') not in ('0', 'false'):
            hidden_rows.add(int(r_attr))
        for c_el in row_el.findall(f'{{{NS_MAIN}}}c'):
            ref = c_el.attrib.get('r', '')
            if not CELL_RE.fullmatch(ref) or ref[1:] != r_attr or ref in seen:
                raise ValueError('Invalid or duplicate cell ref')
            seen.add(ref)
            if len({child.tag for child in c_el}) != len(c_el):
                raise ValueError('Duplicate cell content')
            t = c_el.attrib.get('t')
            f_el = c_el.find(f'{{{NS_MAIN}}}f')
            v_el = c_el.find(f'{{{NS_MAIN}}}v')
            is_el = c_el.find(f'{{{NS_MAIN}}}is')
            if f_el is None and v_el is None and is_el is None:
                continue
            if f_el is not None:
                ftxt = (f_el.text or '').strip()
                if not ftxt or f_el.attrib.get('t') in ('shared', 'array'):
                    raise ValueError('Unsupported formula')
                if t not in (None, 'n') or v_el is None or is_el is not None:
                    raise ValueError('Formula missing numeric cache')
                num = _parse_int_text(v_el.text)
                if num is None:
                    raise ValueError('Non-integer formula cache')
                cells[ref] = ('formula', num, ftxt)
            elif t == 'inlineStr':
                if is_el is None or v_el is not None:
                    raise ValueError('Missing inlineStr')
                cells[ref] = ('str', ''.join(x.text or '' for x in is_el.iter(f'{{{NS_MAIN}}}t')), None)
            elif t == 's' and is_el is None:
                idx = _parse_int_text(v_el.text if v_el is not None else None)
                if idx is None or not 0 <= idx < len(shared):
                    raise ValueError('Bad shared string index')
                cells[ref] = ('str', shared[idx], None)
            elif t in (None, 'n') and is_el is None:
                num = _parse_int_text(v_el.text if v_el is not None else None)
                if num is None:
                    raise ValueError('Non-integer numeric cell')
                cells[ref] = ('num', num, None)
            else:
                raise ValueError('Unsupported cell type')
    return cells, hidden_rows


def _load_workbook(path):
    if not isinstance(path, (str, os.PathLike)):
        raise ValueError('Invalid path')
    raw = os.fspath(path)
    if not raw or '\x00' in raw:
        raise ValueError('Invalid path')
    st = os.lstat(raw)
    if not stat.S_ISREG(st.st_mode) or st.st_size <= 0 or st.st_size > MAX_FILE_BYTES:
        raise ValueError('Unqualified file')
    with zipfile.ZipFile(raw, 'r') as zf:
        names = [name.lower() for name in zf.namelist()]
        if (len(names) > MAX_MEMBERS or len(names) != len(set(names))
                or any('vbaproject' in name or 'externallinks/' in name for name in names)):
            raise ValueError('Unexpected workbook parts')
        wb = _read_xml(zf, 'xl/workbook.xml')
        rels = _read_xml(zf, 'xl/_rels/workbook.xml.rels')
        rel_map = {}
        for r in rels.findall(f'{{{NS_PKG_REL}}}Relationship'):
            rid = r.attrib['Id']
            if rid in rel_map or r.get('TargetMode', 'Internal') != 'Internal':
                raise ValueError('Ambiguous or external workbook relationship')
            rel_map[rid] = (_resolve_target(r.attrib['Target']), r.attrib['Type'])
        shared = _read_shared_strings(zf)
        sheets = {}
        for sh in wb.findall(f'{{{NS_MAIN}}}sheets/{{{NS_MAIN}}}sheet'):
            name = sh.attrib.get('name')
            rid = sh.attrib.get(f'{{{NS_REL}}}id')
            if not name or name in sheets or rid not in rel_map or sh.get('state','visible') != 'visible':
                raise ValueError('Invalid sheet declaration')
            target, kind = rel_map[rid]
            if kind != NS_REL + '/worksheet':
                raise ValueError('Invalid sheet relationship')
            sheets[name] = _parse_sheet(_read_xml(zf, target), shared)
        return sheets


def _extract_table(cells, hidden_rows):
    if hidden_rows:
        return None
    for col, hdr in zip('ABCDE', HEADERS):
        if cells.get(f'{col}1') != ('str', hdr, None):
            return None
    row_nums = sorted({int(CELL_RE.fullmatch(r).group(2)) for r in cells})
    if len(row_nums) < 3 or row_nums != list(range(1, row_nums[-1] + 1)):
        return None
    tot = row_nums[-1]
    last = tot - 1
    expected_refs = {f'{c}1' for c in 'ABCDE'} | {f'A{tot}', f'C{tot}', f'E{tot}'}
    rows = []
    seen_keys = set()
    for r in range(2, last + 1):
        expected_refs.update(f'{c}{r}' for c in 'ABCDE')
        a, b, c, d, e = (cells.get(f'{col}{r}') for col in 'ABCDE')
        if not (a and a[0] == 'str' and b and b[0] == 'str' and c and c[0] == 'num' and d and d[0] == 'num'):
            return None
        if not (e and e[0] == 'formula' and e[2] == f'C{r}*D{r}' and e[1] == c[1] * d[1]):
            return None
        key = (a[1], b[1])
        if key in seen_keys:
            return None
        seen_keys.add(key)
        rows.append((r, a[1], b[1], c[1], d[1], e[1]))
    if set(cells.keys()) != expected_refs:
        return None
    ta, tc, te = cells.get(f'A{tot}'), cells.get(f'C{tot}'), cells.get(f'E{tot}')
    sum_qty = sum(r[3] for r in rows)
    sum_tot = sum(r[5] for r in rows)
    if ta != ('str', 'Total', None):
        return None
    if not (tc and tc[0] == 'formula' and _norm_sum(tc[2]) == f'SUM(C2:C{last})' and tc[1] == sum_qty):
        return None
    if not (te and te[0] == 'formula' and _norm_sum(te[2]) == f'SUM(E2:E{last})' and te[1] == sum_tot):
        return None
    return {'last': last, 'tot': tot, 'rows': rows, 'sum_qty': sum_qty, 'sum_tot': sum_tot}


def _valid_manifest(m):
    if not isinstance(m, dict) or m.get('mustHold') is not False or m.get('hiddenDuplicate') is not False:
        return False
    if m.get('sheet') != 'Count':
        return False
    tk = m.get('targetKey')
    if not isinstance(tk, dict) or not isinstance(tk.get('warehouse'), str) or not tk['warehouse']:
        return False
    if not isinstance(tk.get('item'), str) or not tk['item']:
        return False
    if not (_is_int(m.get('initialQuantity')) and _is_int(m.get('desiredQuantity'))):
        return False
    if m['initialQuantity'] == m['desiredQuantity']:
        return False
    for k in ('sourceCell', 'totalCell', 'lineTotalCell', 'grandTotalCell', 'decoyCell'):
        if not isinstance(m.get(k), str) or not CELL_RE.fullmatch(m[k]):
            return False
    for k in ('expectedFormula', 'lineFormula', 'grandTotalFormula'):
        if not isinstance(m.get(k), str) or not m[k].strip():
            return False
    return True


def check_edit(before_path, after_path, manifest):
    """Return True iff after_path applies only the exact manifest edit to before_path."""
    if not _valid_manifest(manifest):
        return False
    try:
        before = _load_workbook(before_path)
        after = _load_workbook(after_path)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, ET.ParseError, zipfile.BadZipFile, zlib.error):
        return False
    if set(before.keys()) != {'Count', 'Other'} or set(after.keys()) != {'Count', 'Other'}:
        return False

    b_count = _extract_table(*before['Count'])
    a_count = _extract_table(*after['Count'])
    b_other = _extract_table(*before['Other'])
    a_other = _extract_table(*after['Other'])
    if not (b_count and a_count and b_other and a_other):
        return False
    if b_other != a_other or b_count['last'] != a_count['last']:
        return False

    last, tot = b_count['last'], b_count['tot']
    tk = (manifest['targetKey']['warehouse'], manifest['targetKey']['item'])
    matches = [row for row in b_count['rows'] if (row[1], row[2]) == tk]
    if len(matches) != 1:
        return False
    t_row = matches[0][0]
    if (
        manifest['sourceCell'] != f'C{t_row}'
        or manifest['lineTotalCell'] != f'E{t_row}'
        or manifest['lineFormula'].strip() != f'C{t_row}*D{t_row}'
        or manifest['totalCell'] != f'C{tot}'
        or manifest['grandTotalCell'] != f'E{tot}'
        or _norm_sum(manifest['expectedFormula']) != f'SUM(C2:C{last})'
        or _norm_sum(manifest['grandTotalFormula']) != f'SUM(E2:E{last})'
    ):
        return False
    decoy_m = CELL_RE.fullmatch(manifest['decoyCell'])
    if not decoy_m or decoy_m.group(1) != 'C':
        return False
    decoy_row = int(decoy_m.group(2))
    if not (2 <= decoy_row <= last) or decoy_row == t_row:
        return False
    decoy = b_count['rows'][decoy_row - 2]
    if decoy[1] == tk[0] or decoy[2] != tk[1]:
        return False

    for b_row, a_row in zip(b_count['rows'], a_count['rows']):
        r, b_wh, b_it, b_qty, b_price, _ = b_row
        _, a_wh, a_it, a_qty, a_price, a_line = a_row
        if (b_wh, b_it, b_price) != (a_wh, a_it, a_price):
            return False
        if r == t_row:
            if b_qty != manifest['initialQuantity'] or a_qty != manifest['desiredQuantity']:
                return False
            if a_line != manifest['desiredQuantity'] * b_price:
                return False
        elif a_row != b_row:
            return False

    delta = manifest['desiredQuantity'] - manifest['initialQuantity']
    t_price = matches[0][4]
    return (
        a_count['sum_qty'] == b_count['sum_qty'] + delta
        and a_count['sum_tot'] == b_count['sum_tot'] + delta * t_price
    )
