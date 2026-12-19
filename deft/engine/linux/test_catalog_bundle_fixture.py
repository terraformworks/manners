"""Synthetic 300-row fixtures for the catalog bundle. No report rendering."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_bundle_fixture import build_stock, partition_indices


def observed():
    rows = [dict(seed=n, code=f'C{n:03}', revision=f'R{n % 9 + 1:02}', title=f'Part {n}', quantity=n)
            for n in range(300, 0, -1)]
    rows[0]['code'] = rows[-1]['code'] = 'Z-SHARED'
    rows[0]['revision'], rows[-1]['revision'] = 'R01', 'R02'
    return dict(count=300, verified=300, rows=rows)


# The pair sorts first by size despite its code sorting last. C002..C059
# fill its bin. The remaining codes fill four successive bins of sixty.
PARTS = [[0, *range(241, 300)], list(range(181, 241)), list(range(121, 181)),
         list(range(61, 121)), list(range(1, 61))]


class CatalogBundleFixtureTests(unittest.TestCase):
    def test_first_fit_keeps_cross_block_revisions_together_in_request_order(self):
        data = observed()
        original = deepcopy(data)
        self.assertEqual(partition_indices(data), PARTS)
        self.assertEqual(partition_indices(data), PARTS)
        self.assertEqual(data, original)

    def test_partition_accepts_duplicate_exact_keys_but_fixture_refuses_them(self):
        data = observed()
        data['rows'][-1]['revision'] = 'R01'
        self.assertEqual(partition_indices(data), PARTS)
        with self.assertRaises(ValueError):
            build_stock(data)

    def test_stock_has_exact_mutations_and_unused_rows_in_every_part(self):
        data = observed()
        original = deepcopy(data)
        stock = build_stock(data)
        self.assertEqual(build_stock(deepcopy(original)), stock)
        self.assertEqual(data, original)
        self.assertEqual(stock, dict(version=1, source='Synthetic stock register', rows=stock['rows']))
        rows = stock['rows']
        self.assertEqual(len(rows), 305)
        actual = {row['sourceKey']: row for row in rows}
        self.assertEqual(len(actual), 305)
        self.assertNotEqual(list(actual), sorted(actual))

        for part, indices in enumerate(PARTS, 1):
            with self.subTest(part=part):
                # Neither occurrence of Z-SHARED is eligible for a mutation.
                change, omit, stale, duplicate = [i for i in indices if i not in (0, 299)][:4]
                expected = {}
                for i in indices:
                    key = f'S{i+1:03}'
                    if i == omit:
                        self.assertNotIn(key, actual)
                        continue
                    row = original['rows'][i]
                    item = dict(sourceKey=key, code=row['code'], revision=row['revision'],
                                quantity=row['quantity'])
                    expected[key] = item
                    if i == change:
                        item['quantity'] += 7
                    elif i == stale:
                        item['revision'] = 'STALE-' + row['revision']
                    elif i == duplicate:
                        expected[key + '-DUP'] = dict(item, sourceKey=key + '-DUP',
                                                      quantity=item['quantity'] + 1)
                extra = f'X{part:02}'
                candidates = (f'EXTRA-B{part:02}-{k}' for k in range(256))
                code = next(c for c in candidates if sha256(c.encode()).digest()[0] % 5 == part - 1)
                expected[extra] = dict(sourceKey=extra, code=code, revision='R00', quantity=11)
                self.assertEqual(len(expected), 61)
                self.assertEqual({key: actual.get(key) for key in expected}, expected)

    def test_rejects_oversized_group_and_impossible_packing(self):
        for size in (61, 50):  # Six groups of 50 cannot fit five bins of 60.
            data = observed()
            for i, row in enumerate(data['rows']):
                row.update(code=f'Group-{i // size}', revision=f'R{i:03}')
            with self.subTest(size=size), self.assertRaises(ValueError):
                partition_indices(data)

    def test_rejects_wrong_declared_or_actual_row_count(self):
        data = observed()
        for count, rows in ((299, data['rows']), (300, data['rows'][:-1]),
                            (299, data['rows'][:-1]), (300.0, data['rows'])):
            for fn in (partition_indices, build_stock):
                with self.subTest(fn=fn.__name__, count=count, size=len(rows)), self.assertRaises(ValueError):
                    fn(dict(count=count, rows=rows))

    def test_fixture_rejects_invalid_seed_or_record(self):
        for change in (dict(seed=299), dict(seed=301), dict(seed=300.0), dict(code=''),
                       dict(revision=''), dict(quantity=True), dict(quantity=-1)):
            data = observed()
            data['rows'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                build_stock(data)


if __name__ == '__main__':
    unittest.main()
