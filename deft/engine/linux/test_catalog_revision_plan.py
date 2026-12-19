"""Pure revision planning tests with a synthetic six-report index."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_revision_plan import plan_revision


def raw(doc):
    return (json.dumps(doc, sort_keys=True) + '\n').encode()


def digest(data):
    return sha256(data).hexdigest()


def pins(inputs):
    return dict(zip(('pin', 'old_stock_pin', 'stock_pin', 'index_pin'), map(digest, inputs)))


def baseline(*, shared_target=False, before=201):
    rows = [dict(seed=n, code=f'C{n:03}', revision='R01', title=f'Part {n}', quantity=10)
            for n in range(300, 0, -1)]
    rows[0]['quantity'] = 194
    rows[-1].update(code='C300' if shared_target else 'C299', revision='R02')
    observed = dict(count=300, rows=rows)
    stock = [dict(sourceKey=f'S{i:03}', code=row['code'], revision=row['revision'],
                  quantity=row['quantity']) for i, row in enumerate(rows, 1)]
    stock[0]['quantity'] = before
    for part in range(5):
        code = next(c for c in (f'EXTRA-{k}' for k in range(256)) if sha256(c.encode()).digest()[0] % 5 == part)
        stock.append(dict(sourceKey=f'X{part+1:02}', code=code, revision='R00', quantity=11))
    old = dict(version=1, source='Synthetic stock register', rows=stock)
    new = deepcopy(old)
    new['rows'][0]['quantity'] = 194

    # The shared code takes two places in the first bin. The other sorts last.
    first, last = (0, 1) if shared_target else (1, 0)
    parts = [[first, *range(241, 300)], list(range(181, 241)), list(range(121, 181)),
             list(range(61, 121)), [last, *range(2, 61)]]
    reports = []
    for part, indices in enumerate([range(300), *parts]):
        name = f'part-{part:02}' if part else 'full'
        primary = dict(count=60, rows=[rows[i] for i in indices]) if part else observed
        secondary = dict(old, rows=[stock[i] for i in indices] + [stock[299 + part]]) if part else old
        files = {f: digest((name + f).encode()) for f in
                 ('report.odt', 'reconciliation.json', 'reopen.txt', 'result.json')}
        reports.append(dict(name=name, path=name, status='verified', files=files,
                            primaryRefs=[f'P{i+1:03}' for i in indices],
                            secondaryRefs=[r['sourceKey'] for r in secondary['rows']],
                            sourceHashes=dict(primary=digest(raw(primary)), secondary=digest(raw(secondary)))))
    totals = dict(primaryRows=300, secondaryRows=305, matched=299, exceptions=1,
                  unusedSecondary=5, primaryQuantity=3184, secondaryQuantity=2990 + before + 55)
    index = dict(version=1, status='complete', elapsedSeconds=1.5, errors=[], reports=reports,
                 inputHashes=reports[0]['sourceHashes'].copy(), totals=totals)
    return observed, old, new, index


class RevisionPlanTests(unittest.TestCase):
    def setUp(self):
        self.observed, self.old, self.new, self.index = baseline()

    def inputs(self):
        return list(map(raw, (self.observed, self.old, self.new, self.index)))

    def reject(self, inputs):
        with self.assertRaises(ValueError):
            plan_revision(*inputs, **pins(inputs))

    def test_reordered_correction_rerenders_only_full_and_code_owner(self):
        self.new['rows'].reverse()
        inputs = self.inputs()
        result = plan_revision(*inputs, **pins(inputs))
        self.assertEqual(result['version'], 1)
        self.assertEqual(result['inputHashes'], dict(zip(
            ('primary', 'oldStock', 'newStock', 'oldIndex'), map(digest, inputs))))
        self.assertEqual(result['correction'], dict(sourceKey='S001', code='C300', revision='R01',
                                                    before=201, after=194))
        for key in ('before', 'after'):
            self.assertIs(type(result['correction'][key]), int)
        self.assertEqual(result['affectedPart'], 'part-05')
        self.assertEqual(result['rerender'], ['full', 'part-05'])
        self.assertEqual(result['reuse'], ['part-01', 'part-02', 'part-03', 'part-04'])
        self.assertEqual(result['beforeTotals'], self.index['totals'])
        self.assertEqual(result['afterTotals'], dict(self.index['totals'], matched=300, exceptions=0,
                                                     secondaryQuantity=3239))

    def test_target_sharing_a_code_has_one_exact_revision_and_one_owner(self):
        inputs = list(map(raw, baseline(shared_target=True)))
        result = plan_revision(*inputs, **pins(inputs))
        self.assertEqual(result['affectedPart'], 'part-01')
        self.assertEqual(result['rerender'], ['full', 'part-01'])
        self.assertEqual(result['reuse'], ['part-02', 'part-03', 'part-04', 'part-05'])

    def test_consistent_baseline_with_wrong_starting_quantity(self):
        self.reject(list(map(raw, baseline(before=200))))

    def test_each_pin_binds_original_bytes_before_decoding(self):
        inputs = self.inputs()
        for i in range(4):
            changed = inputs.copy()
            changed[i] += b' '
            with self.subTest(input=i), self.assertRaises(ValueError):
                plan_revision(*changed, **pins(inputs))

    def test_repinned_duplicate_json_keys_and_invalid_utf8(self):
        for i, data in enumerate(self.inputs()):
            for bad in (data.replace(b'{', b'{"rows":[],' if i < 3 else b'{"reports":[],', 1),
                        data.replace(b'C300' if i < 3 else b'full', b'\xff', 1)):
                inputs = self.inputs()
                inputs[i] = bad
                with self.subTest(input=i, invalid_utf8=b'\xff' in bad):
                    self.reject(inputs)

    def test_only_the_exact_resolving_change_is_permitted(self):
        for i, change in ((0, dict(quantity=201)), (0, dict(quantity=193)), (0, dict(quantity=194.0)),
                          (0, dict(revision='R02')), (0, dict(code='C299')), (0, dict(sourceKey='UNKNOWN')),
                          (1, dict(quantity=11)), (1, dict(sourceKey='S001')),
                          (2, dict(code='C300')), (-1, dict(sourceKey='X99'))):
            revised = deepcopy(self.new)
            revised['rows'][i].update(change)
            with self.subTest(row=i, change=change):
                self.reject([raw(self.observed), raw(self.old), raw(revised), raw(self.index)])

    def test_repinned_changed_baseline_is_not_the_indexed_source(self):
        self.observed['rows'][1]['title'] = 'Changed title'
        self.reject(self.inputs())
        self.observed['rows'][1]['title'] = 'Part 299'
        self.old['rows'][0]['quantity'] = 200
        self.reject(self.inputs())

    def test_repinned_stale_index_or_incomplete_coverage(self):
        for reason, mutate in {
            'stock pin': lambda x: x['inputHashes'].update(secondary='0' * 64),
            'totals': lambda x: x['totals'].update(matched=300),
            'failed index': lambda x: x.update(status='failed'),
            'missing report': lambda x: x['reports'].pop(),
            'failed report': lambda x: x['reports'][3].update(status='failed'),
            'duplicate name': lambda x: x['reports'][4].update(name='part-01'),
            'full source': lambda x: x['reports'][0]['sourceHashes'].update(primary='0' * 64),
            'missing primary': lambda x: x['reports'][5]['primaryRefs'].pop(0),
            'missing stock': lambda x: x['reports'][5]['secondaryRefs'].pop(0),
        }.items():
            index = deepcopy(self.index)
            mutate(index)
            with self.subTest(reason=reason):
                self.reject([raw(self.observed), raw(self.old), raw(self.new), raw(index)])

    def test_split_revision_group_even_with_complete_global_coverage(self):
        first, last = self.index['reports'][1], self.index['reports'][5]
        for field in ('primaryRefs', 'secondaryRefs'):
            a, b = first[field], last[field]
            a[0], b[0] = b[0], a[0]
        self.reject(self.inputs())


if __name__ == '__main__':
    unittest.main()
