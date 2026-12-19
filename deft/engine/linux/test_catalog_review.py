"""Unit tests for linux/catalog_review.py (stdlib only)."""
import copy, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_reconcile import reconcile
from catalog_review import review_data

HASHES = {'primary': 'a' * 64, 'secondary': 'b' * 64}


def _fixture():
    observed = {'count': 4, 'rows': [
        {'seed': 1, 'code': 'A-100', 'revision': 'R01', 'title': 'Bolt Alpha', 'quantity': 10},
        {'seed': 2, 'code': 'B-200', 'revision': 'R01', 'title': 'Valve Beta', 'quantity': 10},
        {'seed': 3, 'code': 'C-300', 'revision': 'R02', 'title': 'Seal Gamma', 'quantity': 5},
        {'seed': 4, 'code': 'D-400', 'revision': 'R01', 'title': 'Clamp Delta', 'quantity': 3},
    ]}
    stock = {'version': 1, 'source': 'Synthetic stock register', 'rows': [
        {'sourceKey': 'S01', 'code': 'A-100', 'revision': 'R01', 'quantity': 10},
        {'sourceKey': 'S02', 'code': 'B-200', 'revision': 'R01', 'quantity': 14},
        {'sourceKey': 'S03', 'code': 'C-300', 'revision': 'R01', 'quantity': 5},
        {'sourceKey': 'S04', 'code': 'Z-900', 'revision': 'R01', 'quantity': 8},
    ]}
    rec = reconcile(observed, stock)
    rec['sourceHashes'] = dict(HASHES)
    index = {
        'status': 'complete', 'inputHashes': dict(HASHES), 'totals': dict(rec['totals']),
        'reports': [
            {'name': 'full', 'primaryRefs': ['P001', 'P002', 'P003', 'P004']},
            {'name': 'part-01', 'primaryRefs': ['P001', 'P002']},
            {'name': 'part-02', 'primaryRefs': ['P003', 'P004']},
        ],
    }
    return rec, index


class CatalogReviewTests(unittest.TestCase):
    def test_review_data_shapes_exceptions_candidates_parts_and_unused(self):
        rec, index = _fixture()
        out = review_data(rec, index)
        self.assertEqual(set(out), {'totals', 'exceptions', 'unused', 'sourceHashes'})
        self.assertEqual(out['totals'], rec['totals'])
        self.assertEqual(out['sourceHashes'], HASHES)

        sec = {item['sourceKey']: item for item in rec['secondary']}
        rows = {row['primaryRef']: row for row in rec['rows']}
        expected = [
            {**rows['P002'], 'part': 'part-01', 'candidates': [sec['S02']]},
            {**rows['P003'], 'part': 'part-02', 'candidates': [sec['S03']]},
            {**rows['P004'], 'part': 'part-02', 'candidates': []},
        ]
        self.assertEqual(out['exceptions'], expected)
        self.assertEqual(out['exceptions'][1]['candidates'][0]['primaryRefs'], ['P003'])
        self.assertEqual(out['unused'], [sec['S03'], sec['S04']])

    def test_rejects_stale_hashes_duplicate_or_dropped_parts_and_failed_status(self):
        rec, base = _fixture()
        mutators = [
            ('stale-primary', lambda d: d['inputHashes'].update(primary='f' * 64)),
            ('stale-secondary', lambda d: d['inputHashes'].update(secondary='f' * 64)),
            ('duplicated-partition', lambda d: d['reports'][2].update(primaryRefs=['P002', 'P003', 'P004'])),
            ('dropped-ref', lambda d: d['reports'][2].update(primaryRefs=['P003'])),
            ('failed-status', lambda d: d.update(status='failed')),
        ]
        for label, mutate in mutators:
            idx = copy.deepcopy(base)
            mutate(idx)
            with self.subTest(label=label):
                with self.assertRaises(ValueError):
                    review_data(rec, idx)


if __name__ == '__main__':
    unittest.main()
