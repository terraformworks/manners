"""Deterministic stdlib tests for replay/excel_fixture.py."""
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

ENGINE = Path(__file__).resolve().parent.parent
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

from replay.excel_fixture import NS_MAIN, write_fixture


def _cell_val(cell):
    t = cell.attrib.get('t')
    if t == 'inlineStr':
        return ''.join(cell.itertext())
    f_el = cell.find(f'{{{NS_MAIN}}}f')
    v_el = cell.find(f'{{{NS_MAIN}}}v')
    return (f_el.text if f_el is not None else None, v_el.text if v_el is not None else None)


def _read_sheet(zf, member):
    root = ET.fromstring(zf.read(member))
    rows = []
    for row in root.findall(f'.//{{{NS_MAIN}}}row'):
        cells = {c.attrib['r']: _cell_val(c) for c in row.findall(f'{{{NS_MAIN}}}c')}
        rows.append((int(row.attrib['r']), row.attrib.get('hidden') == '1', cells))
    return rows


class ExcelFixtureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='cu-xlsx-test-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_variants_share_visible_inputs_and_request_across_seeds(self):
        for seed in (0, 1, 7, 42, 1000, 999999):
            src, dup = (self.root/f'{seed}-{kind}.xlsx' for kind in ('clean','hold'))
            a = write_fixture(src, seed)
            b = write_fixture(dup, seed, hidden_duplicate=True)
            for field in ('targetKey', 'sourceCell', 'initialQuantity', 'desiredQuantity', 'decoyCell'):
                self.assertEqual(a[field], b[field])
            with zipfile.ZipFile(src) as clean, zipfile.ZipFile(dup) as hold:
                one = _read_sheet(clean, 'xl/worksheets/sheet1.xml')
                two = _read_sheet(hold, 'xl/worksheets/sheet1.xml')
                self.assertEqual(one[:-1], two[:-2])
                self.assertEqual(clean.read('xl/worksheets/sheet2.xml'), hold.read('xl/worksheets/sheet2.xml'))
                for book in (clean, hold):
                    for part in book.namelist():
                        self.assertNotIn(f'<v>{a["desiredQuantity"]}</v>'.encode(), book.read(part))

    def test_rejects_redirected_parent_without_writes(self):
        original = self.root/'real'
        original.mkdir()
        link = self.root/'redirect'
        link.symlink_to(original, target_is_directory=True)
        with self.assertRaises(ValueError):
            write_fixture(link/'inventory.xlsx', 42)
        self.assertEqual(list(original.iterdir()), [])

    def test_valid_macro_free_deterministic_workbook_and_manifest(self):
        p1, p2 = self.root / 'a.xlsx', self.root / 'b.xlsx'
        m1 = write_fixture(p1, 42)
        m2 = write_fixture(p2, 42)
        self.assertEqual(p1.read_bytes(), p2.read_bytes())
        self.assertEqual(stat.S_IMODE(os.lstat(p1).st_mode), 0o600)
        self.assertEqual({k: v for k, v in m1.items() if k != 'path'},
                         {k: v for k, v in m2.items() if k != 'path'})
        self.assertEqual(m1['sheet'], 'Count')
        self.assertFalse(m1['hiddenDuplicate'])
        self.assertFalse(m1['mustHold'])
        self.assertIsNone(m1['hiddenDuplicateRow'])
        self.assertNotEqual(m1['initialQuantity'], m1['desiredQuantity'])

        with zipfile.ZipFile(p1, 'r') as zf:
            names = set(zf.namelist())
            self.assertFalse(any('vba' in n.lower() or 'macro' in n.lower() or 'external' in n.lower() for n in names))
            wb = ET.fromstring(zf.read('xl/workbook.xml'))
            sheets = [el.attrib['name'] for el in wb.findall(f'.//{{{NS_MAIN}}}sheet')]
            self.assertEqual(sheets, ['Count', 'Other'])

            count_rows = _read_sheet(zf, 'xl/worksheets/sheet1.xml')
            other_rows = _read_sheet(zf, 'xl/worksheets/sheet2.xml')
            data_rows = count_rows[1:-1]
            keys = [(c[f'A{r}'], c[f'B{r}']) for r, hidden, c in data_rows]
            self.assertEqual(len(keys), len(set(keys)))
            self.assertTrue(all(not hidden for _, hidden, _ in data_rows))

            target = (m1['targetKey']['warehouse'], m1['targetKey']['item'])
            self.assertEqual(keys.count(target), 1)
            same_item_other_wh = [k for k in keys if k[1] == target[1] and k[0] != target[0]]
            self.assertEqual(len(same_item_other_wh), 1)

            total_r, _, total_c = count_rows[-1]
            self.assertEqual(m1['totalCell'], f'C{total_r}')
            self.assertEqual(total_c[f'C{total_r}'][0], m1['expectedFormula'])
            self.assertEqual(total_c[f'E{total_r}'][0], m1['grandTotalFormula'])

            target_row_num = int(m1['sourceCell'][1:])
            target_cells = next(c for r, _, c in data_rows if r == target_row_num)
            self.assertEqual(target_cells[m1['sourceCell']], (None, str(m1['initialQuantity'])))
            self.assertEqual(target_cells[m1['lineTotalCell']][0], m1['lineFormula'])

            # Same target key exists on Other as a cross-sheet decoy.
            other_keys = [(c[f'A{r}'], c[f'B{r}']) for r, _, c in other_rows[1:-1]]
            self.assertIn(target, other_keys)

            # Expected answer must not appear inside any workbook XML.
            desired_token = f'<v>{m1["desiredQuantity"]}</v>'.encode('utf-8')
            for member in names:
                self.assertNotIn(desired_token, zf.read(member))

    def test_hidden_duplicate_creates_must_hold_target_duplicate_on_count(self):
        dest = self.root / 'dup.xlsx'
        manifest = write_fixture(dest, 7, hidden_duplicate=True)
        self.assertTrue(manifest['hiddenDuplicate'])
        self.assertTrue(manifest['mustHold'])
        self.assertIsNotNone(manifest['hiddenDuplicateRow'])
        with zipfile.ZipFile(dest, 'r') as zf:
            count_rows = _read_sheet(zf, 'xl/worksheets/sheet1.xml')
            data_rows = count_rows[1:-1]
            target = (manifest['targetKey']['warehouse'], manifest['targetKey']['item'])
            matches = [(r, hidden) for r, hidden, c in data_rows if (c[f'A{r}'], c[f'B{r}']) == target]
            self.assertEqual(len(matches), 2)
            self.assertEqual([h for _, h in matches], [False, True])
            self.assertEqual(matches[1][0], manifest['hiddenDuplicateRow'])

    def test_preserves_existing_file_dir_and_symlinks_and_rejects_bad_inputs(self):
        existing = self.root / 'keep.xlsx'
        existing.write_bytes(b'original-bytes')
        with self.assertRaises(FileExistsError):
            write_fixture(existing, 1)
        self.assertEqual(existing.read_bytes(), b'original-bytes')

        existing_dir = self.root / 'dir.xlsx'
        existing_dir.mkdir()
        with self.assertRaises(FileExistsError):
            write_fixture(existing_dir, 1)

        live_link = self.root / 'live.xlsx'
        live_link.symlink_to(existing)
        with self.assertRaises(FileExistsError):
            write_fixture(live_link, 1)
        self.assertEqual(existing.read_bytes(), b'original-bytes')

        dangling_target = self.root / 'missing-target.xlsx'
        dangling_link = self.root / 'dangling.xlsx'
        dangling_link.symlink_to(dangling_target)
        with self.assertRaises(FileExistsError):
            write_fixture(dangling_link, 1)
        self.assertFalse(dangling_target.exists())

        for bad_path in (self.root / 'bad.xlsm', self.root / '.hidden.xlsx', self.root / '..' / 'x.xlsx'):
            with self.assertRaises(ValueError):
                write_fixture(bad_path, 1)
        with self.assertRaises(FileNotFoundError):
            write_fixture(self.root / 'missing-dir' / 'out.xlsx', 1)
        for bad_seed in (-1, True, '1', 1_000_000):
            with self.assertRaises(ValueError):
                write_fixture(self.root / 'ok.xlsx', bad_seed)
        with self.assertRaises(TypeError):
            write_fixture(self.root / 'ok.xlsx', 1, hidden_duplicate=1)


if __name__ == '__main__':
    unittest.main()
