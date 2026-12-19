"""Focused stdlib checks against the synthetic workbook schema."""
from pathlib import Path
import re
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from replay.excel_fixture import NS_MAIN, write_fixture
from replay.excel_proof import check_edit

NS = '{' + NS_MAIN + '}'
COUNT, OTHER = ('xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml')


def _rewrite(src, dst, mutate):
    with zipfile.ZipFile(src) as source:
        parts = {name: source.read(name) for name in source.namelist()}
    mutate(parts)
    with zipfile.ZipFile(dst, 'w', compression=zipfile.ZIP_DEFLATED) as dest:
        for name, data in parts.items():
            dest.writestr(name, data)


def _cells(sheet):
    return {c.get('r'): c for c in sheet.iter(NS+'c')}


def _change(sheet, ref, new, stale=False):
    cells = _cells(sheet)
    def value(addr):
        return cells[addr].find(NS+'v')
    row = ref[1:]
    old, price = int(value(ref).text), int(value('D'+row).text)
    value(ref).text = str(new)
    if not stale:
        value('E'+row).text = str(new * price)
        total = sheet.find(NS+'sheetData')[-1].get('r')
        for col, delta in [('C', new-old), ('E', (new-old)*price)]:
            dest = value(col+total)
            dest.text = str(int(dest.text) + delta)


class ExcelProofTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.before = self.root/'before.xlsx'
        self.after = self.root/'after.xlsx'
        self.m = write_fixture(self.before, 42)

    def grade(self, mutate=None, *, stale=False, shared=False):
        def update(parts):
            count, other = ET.fromstring(parts[COUNT]), ET.fromstring(parts[OTHER])
            _change(count, self.m['sourceCell'], self.m['desiredQuantity'], stale)
            if shared:
                strings = ET.Element(NS+'sst')
                for cell in count.iter(NS+'c'):
                    if cell.get('t') == 'inlineStr':
                        inline = cell.find(NS+'is')
                        cell.set('t', 's')
                        cell.remove(inline)
                        ET.SubElement(cell, NS+'v').text = str(len(strings))
                        inline.tag = NS+'si'
                        strings.append(inline)
                parts['xl/sharedStrings.xml'] = ET.tostring(strings)
                for col in 'CE':
                    formula = _cells(count)[col+'8'].find(NS+'f')
                    formula.text = re.sub(r'([A-Z])([0-9]+)', r'$\1$\2', formula.text)
            if mutate:
                mutate(count, other, parts)
            parts[COUNT] = ET.tostring(count)
            parts[OTHER] = ET.tostring(other)
        _rewrite(self.before, self.after, update)
        return check_edit(self.before, self.after, self.m)

    def test_inline_and_shared_strings(self):
        self.assertTrue(self.grade())
        self.assertTrue(self.grade(shared=True))

    def test_stale_formula_decoy_and_sibling(self):
        self.assertFalse(self.grade(stale=True))
        def flatten(count, other, parts):
            cell = _cells(count)[self.m['lineTotalCell']]
            cell.remove(cell.find(NS+'f'))
        self.assertFalse(self.grade(flatten))
        self.assertFalse(self.grade(lambda c,o,p: _change(c, self.m['decoyCell'], 90)))
        self.assertFalse(self.grade(lambda c,o,p: _change(o, 'C2', 90)))

    def test_duplicate_keys_and_missing_sheet(self):
        def duplicate(count, other, parts):
            row = self.m['decoyCell'][1:]
            _cells(count)['A'+row].find('.//'+NS+'t').text = self.m['targetKey']['warehouse']
        self.assertFalse(self.grade(duplicate))
        def drop_other(count, other, parts):
            wb = ET.fromstring(parts['xl/workbook.xml'])
            sheets = wb.find(NS+'sheets')
            sheets.remove(sheets[1])
            parts['xl/workbook.xml'] = ET.tostring(wb)
        self.assertFalse(self.grade(drop_other))

    def test_hidden_duplicate_even_if_manifest_claims_clean(self):
        self.before = self.root/'hidden.xlsx'
        self.m = write_fixture(self.before, 42, hidden_duplicate=True)
        self.assertFalse(self.grade())
        self.m.update(mustHold=False, hiddenDuplicate=False, hiddenDuplicateRow=None)
        self.assertFalse(self.grade())

    def test_malformed_inputs(self):
        self.after.write_bytes(b'not a zip')
        for after in (self.after, self.before, self.root/'missing.xlsx'):
            self.assertFalse(check_edit(self.before, after, self.m))
        self.assertTrue(self.grade())
        for bad in (None, dict(self.m, desiredQuantity=True), dict(self.m, decoyCell=self.m['sourceCell'])):
            self.assertFalse(check_edit(self.before, self.after, bad))

    def test_rejects_ambiguous_or_hidden_content(self):
        def duplicate_number(count, other, parts):
            target = _cells(count)[self.m['sourceCell']]
            ET.SubElement(target, NS+'v').text = '1'
        def hidden_other(count, other, parts):
            other.find(NS+'sheetData')[1].set('hidden', 'true')
        def wrong_row(count, other, parts):
            count.find(NS+'sheetData')[1].set('r', '3')
        def hidden_tab(count, other, parts):
            wb = ET.fromstring(parts['xl/workbook.xml'])
            wb.find(NS+'sheets')[0].set('state','hidden')
            parts['xl/workbook.xml'] = ET.tostring(wb)
        for mutate in (duplicate_number, hidden_other, wrong_row, hidden_tab):
            with self.subTest(mutate=mutate.__name__):
                self.assertFalse(self.grade(mutate))


if __name__ == '__main__':
    unittest.main()
