"""Synthetic reconciliation contract. No browser, generated answers or office process."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_reconcile import reconcile, reconcile_files


def registers():
    primary = [(8, 'A', 'R1', 0), (2, 'A', 'R2', 9), (7, 'A', 'R3', 1),
               (5, 'B', 'R1', 3), (0, 'C', 'R1', 2), (4, 'D', 'R1', 0)]
    secondary = [('S010', 'C', 'R1', 4), ('S002', 'A', 'R2', 0), ('S999', 'EXTRA', 'R1', 7),
                 ('S004', 'D', 'R1', 5), ('S003', 'C', 'R1', 2), ('S001', 'A', 'R1', 0)]
    observed = dict(count=6, verified=6, rows=[
        dict(seed=s, code=c, revision=r, title=f'Part {s}', quantity=q, elapsedMs=3)
        for s, c, r, q in primary])
    stock = dict(version=1, source='Synthetic stock register', rows=[
        dict(sourceKey=k, code=c, revision=r, quantity=q) for k, c, r, q in secondary])
    return observed, stock


class ReconcileTests(unittest.TestCase):
    def test_all_rows_and_quantities_accounted_for_in_both_directions(self):
        observed, stock = registers()
        original = deepcopy((observed, stock))
        result = reconcile(observed, stock)
        self.assertEqual((observed, stock), original)
        self.assertEqual(result['matched'], ['P001'])
        self.assertEqual(result['exceptions'], ['P002', 'P003', 'P004', 'P005', 'P006'])
        self.assertEqual(result['unusedSecondary'], ['S003', 'S010', 'S999'])
        self.assertEqual(result['totals'], dict(primaryRows=6, secondaryRows=6, matched=1,
                         exceptions=5, unusedSecondary=3, primaryQuantity=15, secondaryQuantity=18))
        expected = [
            ('matched', ['S001'], 0, 0), ('quantity', ['S002'], 0, -9),
            ('wrong_revision', ['S001', 'S002'], None, None), ('missing', [], None, None),
            ('ambiguous', ['S003', 'S010'], None, None), ('quantity', ['S004'], 5, 5)]
        self.assertEqual(result['rows'], [
            dict(primaryRef=f'P{i:03}', seed=row['seed'], code=row['code'], revision=row['revision'],
                 title=row['title'], primaryQuantity=row['quantity'], status=status,
                 secondaryRefs=refs, secondaryQuantity=quantity, delta=delta)
            for i, (row, (status, refs, quantity, delta)) in enumerate(zip(observed['rows'], expected), 1)])
        references = {
            'S001': (['P001', 'P003'], True), 'S002': (['P002', 'P003'], True),
            'S003': (['P005'], False), 'S004': (['P006'], True),
            'S010': (['P005'], False), 'S999': ([], False)}
        by_key = {row['sourceKey']: row for row in stock['rows']}
        self.assertEqual(result['secondary'], [
            dict(by_key[key], primaryRefs=refs, used=used) for key, (refs, used) in references.items()])
        for row in result['secondary']:
            self.assertIs(type(row['used']), bool)
        self.assertEqual(reconcile(observed, dict(stock, rows=stock['rows'][::-1])), result)

    def test_duplicate_primary_key_never_selects_even_the_equal_quantity(self):
        observed, stock = registers()
        observed['rows'][1]['revision'] = 'R1'
        result = reconcile(observed, stock)
        for row in result['rows'][:2]:
            self.assertEqual(row['status'], 'ambiguous')
            self.assertEqual(row['secondaryRefs'], ['S001'])
            self.assertIsNone(row['secondaryQuantity'])
            self.assertIsNone(row['delta'])
        self.assertEqual(result['secondary'][0]['primaryRefs'], ['P001', 'P002', 'P003'])
        self.assertEqual(result['unusedSecondary'], ['S001', 'S002', 'S003', 'S010', 'S999'])

    def test_exact_case_and_revision_with_no_fallback_pairing(self):
        observed, stock = registers()
        observed['rows'][0]['code'] = 'a'
        observed['rows'][1]['revision'] = 'r2'
        result = reconcile(observed, stock)
        self.assertEqual(result['rows'][0]['status'], 'missing')
        self.assertEqual(result['rows'][1]['status'], 'wrong_revision')
        self.assertEqual(result['secondary'][0]['primaryRefs'], ['P002', 'P003'])
        self.assertFalse(result['secondary'][0]['used'])

    def test_strict_envelopes_and_count(self):
        observed, stock = registers()
        large = [dict(observed['rows'][0], seed=i) for i in range(1001)]
        for change in (dict(count=0, rows=[]), dict(count=1001, rows=large), dict(count=5),
                       dict(count=6.0), dict(count=True, rows=large[:1]), dict(rows=None)):
            with self.subTest(primary=change.get('count')), self.assertRaises(ValueError):
                reconcile(dict(observed, **change), stock)
        for change in (dict(version=True), dict(version=1.0), dict(version=2), dict(source='Other'),
                       dict(extra=True), dict(rows={})):
            with self.subTest(stock=change), self.assertRaises(ValueError):
                reconcile(observed, dict(stock, **change))

    def test_row_types_keys_and_uniqueness(self):
        common = dict(code=['', None], revision=['', 1], quantity=[True, -1, 2**53, 1.0, '1'])
        primary = dict(common, seed=[True, -1, 2, 8.0, '8'], title=['', 'bad\nline', None])
        secondary = dict(common, sourceKey=['', 10, 'S002'], extra=[1])
        for side, fields in enumerate((primary, secondary)):
            for field, values in fields.items():
                if field != 'extra':
                    inputs = registers()
                    del inputs[side]['rows'][0][field]
                    with self.subTest(side=side, missing=field), self.assertRaises(ValueError):
                        reconcile(*inputs)
                for value in values:
                    inputs = registers()
                    inputs[side]['rows'][0][field] = value
                    with self.subTest(side=side, field=field, value=value), self.assertRaises(ValueError):
                        reconcile(*inputs)


class PinnedFileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name).resolve()
        self.paths = [base / 'observed.json', base / 'stock.json']
        self.raw = [(json.dumps(doc, indent=2) + '\n').encode() for doc in registers()]
        for path, raw in zip(self.paths, self.raw):
            path.write_bytes(raw)

    def read(self, primary, secondary):
        return reconcile_files(*self.paths, pin=sha256(primary).hexdigest(),
                               stock_pin=sha256(secondary).hexdigest())

    def test_binds_each_raw_file_and_preserves_inputs(self):
        result = self.read(*self.raw)
        self.assertEqual(result['sourceHashes'], dict(primary=sha256(self.raw[0]).hexdigest(),
                                                      secondary=sha256(self.raw[1]).hexdigest()))
        for key, value in reconcile(*registers()).items():
            self.assertEqual(result[key], value)
        for side in (0, 1):
            stale = self.raw.copy()
            stale[side] = stale[side].rstrip()
            with self.subTest(side=side), self.assertRaises(ValueError):
                self.read(*stale)
        self.assertEqual([p.read_bytes() for p in self.paths], self.raw)

    def test_malformed_pins(self):
        for key in ('pin', 'stock_pin'):
            for value in (None, 42, 'g' * 64, 'a' * 63):
                pins = dict(pin=sha256(self.raw[0]).hexdigest(), stock_pin=sha256(self.raw[1]).hexdigest())
                pins[key] = value
                with self.subTest(key=key, value=value), self.assertRaises((TypeError, ValueError)):
                    reconcile_files(*self.paths, **pins)

    def test_matching_pins_do_not_excuse_duplicate_fields_or_invalid_utf8(self):
        for side, raw in enumerate(self.raw):
            for bad in (raw.replace(b'"code":', b'"code": "other", "code":', 1),
                        raw.replace(b'"code": "', b'"code": "\xff', 1)):
                inputs = self.raw.copy()
                inputs[side] = bad
                self.paths[side].write_bytes(bad)
                with self.subTest(side=side, utf8=b'\xff' not in bad), self.assertRaises(ValueError):
                    self.read(*inputs)
            self.paths[side].write_bytes(raw)

    def test_symlink_to_correct_bytes_is_refused_on_either_side(self):
        for side, path in enumerate(self.paths):
            target = path.rename(path.with_suffix('.real'))
            path.symlink_to(target)
            with self.subTest(side=side), self.assertRaises((ValueError, OSError)):
                self.read(*self.raw)
            path.unlink()
            target.rename(path)


if __name__ == '__main__':
    unittest.main()
