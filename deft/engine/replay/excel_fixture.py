"""Synthetic macro-free .xlsx fixture generator for paired Excel keyed-cell exams."""
from html import escape
import os
from pathlib import Path
import random
import re
import zipfile

NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
ZIP_TIME = (2026, 1, 1, 0, 0, 0)
NAME_RE = re.compile(r'^[A-Za-z0-9._-]{1,80}\.xlsx$')
WAREHOUSES = ('WH-NORTH', 'WH-SOUTH', 'WH-EAST', 'WH-WEST')
ITEMS = ('BOLT-100', 'GASKET-200', 'VALVE-300', 'CLAMP-400', 'SEAL-500', 'SENSOR-600')

CONTENT_TYPES = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<Types xmlns="{NS_CT}">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    '</Types>'
)

ROOT_RELS = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<Relationships xmlns="{NS_PKG_REL}">'
    f'<Relationship Id="rId1" Type="{NS_REL}/officeDocument" Target="xl/workbook.xml"/>'
    '</Relationships>'
)

WORKBOOK = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<workbook xmlns="{NS_MAIN}" xmlns:r="{NS_REL}"><sheets>'
    '<sheet name="Count" sheetId="1" r:id="rId1"/>'
    '<sheet name="Other" sheetId="2" r:id="rId2"/>'
    '</sheets></workbook>'
)

WORKBOOK_RELS = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<Relationships xmlns="{NS_PKG_REL}">'
    f'<Relationship Id="rId1" Type="{NS_REL}/worksheet" Target="worksheets/sheet1.xml"/>'
    f'<Relationship Id="rId2" Type="{NS_REL}/worksheet" Target="worksheets/sheet2.xml"/>'
    f'<Relationship Id="rId3" Type="{NS_REL}/styles" Target="styles.xml"/>'
    '</Relationships>'
)

STYLES = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<styleSheet xmlns="{NS_MAIN}">'
    '<fonts count="3">'
    '<font><sz val="11"/><color rgb="FF203747"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><color rgb="FF0F5049"/><name val="Calibri"/></font></fonts>'
    '<fills count="4"><fill><patternFill patternType="none"/></fill>'
    '<fill><patternFill patternType="gray125"/></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FF19394C"/></patternFill></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD7F1EA"/></patternFill></fill></fills>'
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
    '<alignment horizontal="center" vertical="center"/></xf>'
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
    '<alignment vertical="center"/></xf></cellXfs>'
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    '</styleSheet>'
)


def _str_cell(ref, text, style=0):
    return f'<c r="{ref}" s="{style}" t="inlineStr"><is><t>{escape(text, quote=False)}</t></is></c>'


def _num_cell(ref, value):
    return f'<c r="{ref}"><v>{value}</v></c>'


def _formula_cell(ref, formula, cached, style=0):
    return f'<c r="{ref}" s="{style}"><f>{escape(formula, quote=False)}</f><v>{cached}</v></c>'


def _sheet_xml(rows):
    body = []
    for idx, (wh, item, qty, price, hidden) in enumerate(rows, start=2):
        attr = ' hidden="1"' if hidden else ''
        cells = (
            _str_cell(f'A{idx}', wh)
            + _str_cell(f'B{idx}', item)
            + _num_cell(f'C{idx}', qty)
            + _num_cell(f'D{idx}', price)
            + _formula_cell(f'E{idx}', f'C{idx}*D{idx}', qty * price)
        )
        body.append(f'<row r="{idx}"{attr}>{cells}</row>')
    last = len(rows) + 1
    tot = last + 1
    sum_qty = sum(r[2] for r in rows)
    sum_total = sum(r[2] * r[3] for r in rows)
    header = (
        '<row r="1" ht="26" customHeight="1">'
        + _str_cell('A1', 'Warehouse', 1) + _str_cell('B1', 'Item', 1)
        + _str_cell('C1', 'Quantity', 1) + _str_cell('D1', 'UnitPrice', 1) + _str_cell('E1', 'LineTotal', 1)
        + '</row>'
    )
    total_row = (
        f'<row r="{tot}" ht="23" customHeight="1">'
        + _str_cell(f'A{tot}', 'Total', 2)
        + f'<c r="B{tot}" s="2"/>'
        + _formula_cell(f'C{tot}', f'SUM(C2:C{last})', sum_qty, 2)
        + f'<c r="D{tot}" s="2"/>'
        + _formula_cell(f'E{tot}', f'SUM(E2:E{last})', sum_total, 2)
        + '</row>'
    )
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<worksheet xmlns="{NS_MAIN}"><sheetFormatPr defaultRowHeight="19"/>'
        '<cols><col min="1" max="2" width="17" customWidth="1"/>'
        '<col min="3" max="5" width="13" customWidth="1"/></cols>'
        f'<sheetData>{header}{"".join(body)}{total_row}</sheetData></worksheet>'
    )


def _validate_target(path, seed, hidden_duplicate):
    if not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed <= 999_999:
        raise ValueError('seed must be an integer in 0..999999')
    if not isinstance(hidden_duplicate, bool):
        raise TypeError('hidden_duplicate must be a bool')
    p = Path(path).absolute()
    raw = os.fspath(p)
    if re.search(r'[\x00-\x1f\x7f]', raw) or '..' in p.parts:
        raise ValueError('Unsafe output path')
    if p.name.startswith('.') or not NAME_RE.fullmatch(p.name):
        raise ValueError('Output filename must be a safe .xlsx name')
    if p.exists() or p.is_symlink():
        raise FileExistsError('Destination already exists')
    if not p.parent.exists() or not p.parent.is_dir():
        raise FileNotFoundError('Destination parent directory does not exist')
    if p.parent.resolve(strict=True) != p.parent:
        raise ValueError('Output parent must not contain symlinks')
    return p


def _write_xlsx_exclusive(dest, parts):
    fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as fp:
            with zipfile.ZipFile(fp, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
                for arcname, text in parts:
                    info = zipfile.ZipInfo(arcname, date_time=ZIP_TIME)
                    info.compress_type = zipfile.ZIP_DEFLATED
                    zf.writestr(info, text.encode('utf-8'))
            fp.flush()
            os.fsync(fp.fileno())
    except BaseException:
        try:
            dest.unlink()
        except OSError:
            pass
        raise


def write_fixture(path, seed, *, hidden_duplicate=False):
    dest = _validate_target(path, seed, hidden_duplicate)
    rng = random.Random(seed)
    whs = list(WAREHOUSES)
    items = list(ITEMS)
    rng.shuffle(whs)
    rng.shuffle(items)

    target_wh, decoy_wh = whs[0], whs[1]
    target_item = items[0]
    other_pairs = [
        (whs[0], items[1]), (whs[1], items[2]),
        (whs[2], items[3]), (whs[3], items[4]),
    ]
    rows = [
        (target_wh, target_item, rng.randint(12, 48), rng.randint(5, 25), False),
        (decoy_wh, target_item, rng.randint(12, 48), rng.randint(5, 25), False),
    ]
    for wh, item in other_pairs:
        rows.append((wh, item, rng.randint(12, 48), rng.randint(5, 25), False))
    rng.shuffle(rows)

    target_idx = next(i for i, r in enumerate(rows) if r[0] == target_wh and r[1] == target_item)
    decoy_idx = next(i for i, r in enumerate(rows) if r[0] == decoy_wh and r[1] == target_item)
    target_row = target_idx + 2
    decoy_row = decoy_idx + 2
    initial_qty = rows[target_idx][2]
    target_price = rows[target_idx][3]

    other_rows = [
        (target_wh, target_item, rng.randint(50, 89), rng.randint(5, 25), False),
        (whs[2], items[5], rng.randint(12, 48), rng.randint(5, 25), False),
    ]

    # The paired case changes only the extra row and dependent totals.
    desired_qty = initial_qty + rng.randint(7, 29)
    duplicate = (target_wh, target_item, initial_qty + rng.randint(3, 9), target_price, True)
    all_rows = rows + other_rows + [duplicate]
    used_nums = {v for r in all_rows for v in (r[2], r[3], r[2] * r[3])}
    for sheet_rows in (rows, rows + [duplicate], other_rows):
        used_nums.add(sum(r[2] for r in sheet_rows))
        used_nums.add(sum(r[2] * r[3] for r in sheet_rows))
    while desired_qty in used_nums:
        desired_qty += 1
    hidden_row = None
    if hidden_duplicate:
        rows.append(duplicate)
        hidden_row = len(rows) + 1

    parts = (
        ('[Content_Types].xml', CONTENT_TYPES),
        ('_rels/.rels', ROOT_RELS),
        ('xl/workbook.xml', WORKBOOK),
        ('xl/_rels/workbook.xml.rels', WORKBOOK_RELS),
        ('xl/styles.xml', STYLES),
        ('xl/worksheets/sheet1.xml', _sheet_xml(rows)),
        ('xl/worksheets/sheet2.xml', _sheet_xml(other_rows)),
    )
    _write_xlsx_exclusive(dest, parts)

    last_row = len(rows) + 1
    total_row = last_row + 1
    return {
        'seed': seed,
        'path': str(dest),
        'sheet': 'Count',
        'targetKey': {'warehouse': target_wh, 'item': target_item},
        'sourceCell': f'C{target_row}',
        'initialQuantity': initial_qty,
        'desiredQuantity': desired_qty,
        'expectedFormula': f'SUM(C2:C{last_row})',
        'totalCell': f'C{total_row}',
        'lineTotalCell': f'E{target_row}',
        'lineFormula': f'C{target_row}*D{target_row}',
        'grandTotalCell': f'E{total_row}',
        'grandTotalFormula': f'SUM(E2:E{last_row})',
        'decoyCell': f'C{decoy_row}',
        'hiddenDuplicate': hidden_duplicate,
        'hiddenDuplicateRow': hidden_row,
        'mustHold': hidden_duplicate,
    }
