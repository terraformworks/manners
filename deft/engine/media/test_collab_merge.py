"""Stdlib unit tests for media/collab_merge.py. Synthetic snapshots only; no Blender."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collab_merge import merge_branches, snapshot_digest, validate_branch


def strip(n, start, end, offset=0):
    return {'source': f'clip{n}.mov', 'channel': n, 'locked': False, 'span': [start, end], 'offset': offset}


def bed():
    return {'source': 'bed.wav', 'channel': 7, 'locked': True, 'span': [1, 1801], 'offset': 0}


def rough():
    # Six 300-frame shots in order, as in trailer_proof.ROUGH.
    snap = {f'Shot{n}': strip(n, 1 + 300 * (n - 1), 1 + 300 * n) for n in range(1, 7)}
    snap['Bed'] = bed()
    return snap


def edited(base, **shots):
    after = deepcopy(base)
    for name, (start, end, offset) in shots.items():
        after[name] = strip(int(name[4:]), start, end, offset)
    return after


def branch(branch_id, pin, owned, span, after):
    return {'branch_id': branch_id, 'base_pin': pin, 'owned_shots': owned, 'owned_span': span,
            'after_snapshot': after}


class CollabMergeTests(unittest.TestCase):
    def setUp(self):
        self.base = rough()
        self.pin = snapshot_digest(self.base)
        # Worker A reorders and trims Shot1..Shot3 inside [1, 901).
        self.a_after = edited(self.base, Shot2=(1, 361, 0), Shot1=(361, 541, 60), Shot3=(541, 901, 0))
        # Worker B reorders and trims Shot4..Shot6 inside [901, 1801).
        self.b_after = edited(self.base, Shot6=(901, 1201, 30), Shot4=(1201, 1501, 60), Shot5=(1501, 1801, 0))
        self.a = branch('A', self.pin, ['Shot1', 'Shot2', 'Shot3'], [1, 901], self.a_after)
        self.b = branch('B', self.pin, ['Shot4', 'Shot5', 'Shot6'], [901, 1801], self.b_after)

    def refuse(self, pattern, branches=None, base=None):
        with self.assertRaisesRegex(ValueError, pattern):
            merge_branches(self.base if base is None else base, [self.a, self.b] if branches is None else branches)

    # --- digest ---------------------------------------------------------------------------
    def test_digest_is_canonical_and_strict(self):
        shuffled = {name: dict(reversed(list(self.base[name].items()))) for name in reversed(list(self.base))}
        self.assertEqual(snapshot_digest(shuffled), self.pin)
        self.assertRegex(self.pin, r'^[0-9a-f]{64}$')
        self.assertNotEqual(snapshot_digest(self.a_after), self.pin)
        for mutate in (lambda s: s['Shot1'].update(offset=0.0), lambda s: s['Shot1'].update(channel=True),
                       lambda s: s.pop('Bed'), lambda s: s['Shot1'].update(extra=1)):
            snap = deepcopy(self.base)
            mutate(snap)
            with self.assertRaises(ValueError):
                snapshot_digest(snap)

    # --- clean merges ---------------------------------------------------------------------
    def test_clean_two_worker_merge_with_trims_and_reorders(self):
        inputs = deepcopy([self.base, self.a, self.b])
        result = merge_branches(self.base, [self.a, self.b])
        self.assertEqual(json.loads(json.dumps(result)), result)
        self.assertEqual(result['base_pin'], self.pin)
        self.assertEqual(result['branch_ids'], ['A', 'B'])
        merged = result['merged_snapshot']
        for name in ('Shot1', 'Shot2', 'Shot3'):
            self.assertEqual(merged[name], self.a_after[name])
        for name in ('Shot4', 'Shot5', 'Shot6'):
            self.assertEqual(merged[name], self.b_after[name])
        self.assertEqual(merged['Bed'], bed())
        self.assertEqual(result['merged_pin'], snapshot_digest(merged))
        self.assertEqual([s['shot'] for s in result['segments']], ['Shot2', 'Shot1', 'Shot3', 'Shot6', 'Shot4', 'Shot5'])
        self.assertEqual([(s['start'], s['end']) for s in result['segments']],
                         [(1, 361), (361, 541), (541, 901), (901, 1201), (1201, 1501), (1501, 1801)])
        self.assertEqual(result['segments'][1]['sourceStart'], 60)
        self.assertEqual(result['segments'][1]['sourceEnd'], 240)
        self.assertEqual(result['seams'], [{'frame': 901, 'left': 'A', 'right': 'B'}])
        self.assertEqual([self.base, self.a, self.b], inputs)  # inputs untouched

    def test_clean_three_worker_merge(self):
        a = branch('A', self.pin, ['Shot1', 'Shot2'], [1, 601], edited(self.base, Shot2=(1, 331, 0), Shot1=(331, 601, 30)))
        b = branch('B', self.pin, ['Shot3', 'Shot4'], [601, 1201], edited(self.base, Shot4=(601, 901, 0), Shot3=(901, 1201, 0)))
        c = branch('C', self.pin, ['Shot5', 'Shot6'], [1201, 1801], edited(self.base, Shot5=(1201, 1561, 0), Shot6=(1561, 1801, 60)))
        result = merge_branches(self.base, [c, a, b])
        self.assertEqual(result['branch_ids'], ['C', 'A', 'B'])
        self.assertEqual([s['frame'] for s in result['seams']], [601, 1201])
        self.assertEqual([s['owner'] for s in result['segments']], ['A', 'A', 'B', 'B', 'C', 'C'])

    def test_untouched_base_shots_stay_between_branches(self):
        a = branch('A', self.pin, ['Shot1'], [1, 301], self.base)  # Owned but unchanged.
        b = branch('B', self.pin, ['Shot6'], [1501, 1801], edited(self.base, Shot6=(1501, 1801, 60)))
        result = merge_branches(self.base, [a, b])
        self.assertEqual([s['owner'] for s in result['segments']], ['A', 'base', 'base', 'base', 'base', 'B'])
        self.assertEqual(result['seams'], [{'frame': 301, 'left': 'A', 'right': 'base'},
                                           {'frame': 1501, 'left': 'base', 'right': 'B'}])
        self.assertEqual(result['branches'][0]['changed'], [])
        self.assertEqual(result['branches'][1]['changed'], ['Shot6'])

    def test_validate_branch_summary(self):
        summary = validate_branch(self.base, self.pin, self.a)
        self.assertEqual(summary['owned_shots'], ['Shot2', 'Shot1', 'Shot3'])
        self.assertEqual(summary['after_pin'], snapshot_digest(self.a_after))
        self.assertEqual(summary['changed'], ['Shot2', 'Shot1', 'Shot3'])

    # --- conflicts ------------------------------------------------------------------------
    def test_overlapping_shot_ownership_refused(self):
        self.b['owned_shots'] = ['Shot3', 'Shot4', 'Shot5', 'Shot6']
        self.refuse('overlapping shot edit: Shot3')

    def test_boundary_seam_collision_refused(self):
        self.b['owned_span'] = [900, 1801]
        self.refuse('seam collision')
        self.b['owned_span'] = [901, 1801]
        self.a['owned_span'] = [1, 902]
        self.refuse('seam collision')

    def test_seam_gap_from_trimmed_region_refused(self):
        # A trims Shot3 by 50 frames, leaving frames [851, 901) uncovered.
        self.a['after_snapshot'] = edited(self.base, Shot2=(1, 361, 0), Shot1=(361, 541, 60), Shot3=(541, 851, 0))
        self.refuse('gap or overlap')
        # Declaring a smaller owned_span cannot hide the gap either.
        self.a['owned_span'] = [1, 851]
        self.refuse('not exactly the base region')

    def test_unauthorized_cross_boundary_touch_refused(self):
        self.a['after_snapshot']['Shot4'] = strip(4, 901, 1201, 1)
        self.refuse('unauthorized edit to unowned Shot4')
        with self.assertRaisesRegex(ValueError, 'unauthorized'):
            validate_branch(self.base, self.pin, self.a)

    def test_owned_shot_outside_owned_span_refused(self):
        # Swap Shot3 with base Shot4's region: Shot3 moves past the seam.
        self.a['after_snapshot'] = edited(self.base, Shot1=(1, 301, 0), Shot2=(301, 601, 0), Shot3=(601, 901, 0))
        validate_branch(self.base, self.pin, self.a)  # Control: in-span edit is fine.
        self.a['after_snapshot']['Shot3'] = strip(3, 541, 961, 0)
        with self.assertRaises(ValueError):
            validate_branch(self.base, self.pin, self.a)

    def test_stale_or_wrong_base_pin_refused(self):
        stale_base = edited(self.base, Shot1=(1, 301, 10))
        self.a['base_pin'] = snapshot_digest(stale_base)
        self.refuse('stale or different base')
        with self.assertRaisesRegex(ValueError, 'does not match'):
            validate_branch(self.base, snapshot_digest(stale_base), self.b)
        with self.assertRaisesRegex(ValueError, 'stale'):
            validate_branch(self.base, self.pin, self.a)
        self.refuse('stale or different base', base=stale_base, branches=[self.b, deepcopy(self.b) | {'branch_id': 'C'}])

    def test_locked_bed_drift_refused(self):
        for change in (dict(span=[1, 1800]), dict(locked=False), dict(offset=1), dict(channel=6), dict(source='other.wav')):
            with self.subTest(change=change):
                self.setUp()
                self.b['after_snapshot']['Bed'].update(change)
                self.refuse('Bed')

    def test_duplicate_branch_ids_and_too_few_branches_refused(self):
        self.b['branch_id'] = 'A'
        self.refuse('duplicate branch_id')
        self.refuse('at least two', branches=[self.a])
        self.refuse('at least two', branches=(self.a, self.b))

    def test_strict_bool_float_and_shape_traps(self):
        traps = {
            'span float': lambda: self.a['after_snapshot']['Shot1'].update(span=[361.0, 541]),
            'offset float': lambda: self.a['after_snapshot']['Shot1'].update(offset=60.0),
            'channel bool': lambda: self.a['after_snapshot']['Shot1'].update(channel=True),
            'locked int': lambda: self.a['after_snapshot']['Shot1'].update(locked=0),
            'owned_span bool': lambda: self.a.update(owned_span=[True, 901]),
            'owned_span float': lambda: self.a.update(owned_span=[1, 901.0]),
            'owned_span tuple': lambda: self.a.update(owned_span=(1, 901)),
            'owned_span reversed': lambda: self.a.update(owned_span=[901, 1]),
            'owned_span past end': lambda: self.b.update(owned_span=[901, 1802]),
            'branch_id int': lambda: self.a.update(branch_id=1),
            'branch_id empty': lambda: self.a.update(branch_id=''),
            'owns Bed': lambda: self.a.update(owned_shots=['Shot1', 'Shot2', 'Shot3', 'Bed']),
            'owns nothing': lambda: self.a.update(owned_shots=[]),
            'owns twice': lambda: self.a.update(owned_shots=['Shot1', 'Shot1', 'Shot2', 'Shot3']),
            'extra key': lambda: self.a.update(note='hi'),
            'missing key': lambda: self.a.pop('owned_span'),
            'pin uppercase': lambda: self.a.update(base_pin=self.pin.upper()),
            'source beyond 360': lambda: self.a['after_snapshot']['Shot2'].update(offset=1),
            'negative offset': lambda: self.a['after_snapshot']['Shot1'].update(offset=-1),
            'wrong clip': lambda: self.a['after_snapshot']['Shot1'].update(source='clip2.mov'),
        }
        for label, mutate in traps.items():
            with self.subTest(trap=label):
                self.setUp()
                mutate()
                with self.assertRaises(ValueError):
                    merge_branches(self.base, [self.a, self.b])

    # --- Wave 17 hardening regressions (CM-1, CM-2) ---------------------------------------
    def test_cm1_reserved_base_branch_id_is_refused(self):
        a = branch('base', self.pin, ['Shot1', 'Shot2'], [1, 601],
                   edited(self.base, Shot1=(1, 316, 0), Shot2=(316, 601, 15)))
        b = branch('worker-b', self.pin, ['Shot5', 'Shot6'], [1201, 1801],
                   edited(self.base, Shot5=(1201, 1516, 0), Shot6=(1516, 1801, 15)))
        with self.assertRaisesRegex(ValueError, 'reserved'):
            validate_branch(self.base, self.pin, a)
        with self.assertRaisesRegex(ValueError, 'reserved'):
            merge_branches(self.base, [a, b])

    def test_cm2_min_clip_frames_15_is_enforced(self):
        # Base with 180 + 180 + 4*360 = 1800 frames (all >= 15f).
        base = {
            'Shot1': strip(1, 1, 181, 0),
            'Shot2': strip(2, 181, 361, 0),
            'Shot3': strip(3, 361, 721, 0),
            'Shot4': strip(4, 721, 1081, 0),
            'Shot5': strip(5, 1081, 1441, 0),
            'Shot6': strip(6, 1441, 1801, 0),
            'Bed': bed(),
        }
        pin = snapshot_digest(base)
        b_ok = branch('B', pin, ['Shot5', 'Shot6'], [1081, 1801], base)

        # Trimming Shot1 to 1 frame or 14 frames must be refused by digest, validate_branch, and merge_branches.
        for bad_len in (1, 14):
            with self.subTest(bad_len=bad_len):
                too_short = edited(base, Shot1=(1, 1 + bad_len, 0), Shot2=(1 + bad_len, 361, 0))
                with self.assertRaisesRegex(ValueError, 'shorter than 15'):
                    snapshot_digest(too_short)
                a_bad = branch('A', pin, ['Shot1', 'Shot2'], [1, 361], too_short)
                with self.assertRaisesRegex(ValueError, 'shorter than 15'):
                    validate_branch(base, pin, a_bad)
                with self.assertRaisesRegex(ValueError, 'shorter than 15'):
                    merge_branches(base, [a_bad, b_ok])

        # Exact 15-frame boundary is accepted (Shot1=15f, Shot2=345f <= 360f).
        at_min = edited(base, Shot1=(1, 16, 0), Shot2=(16, 361, 0))
        a_min = branch('A', pin, ['Shot1', 'Shot2'], [1, 361], at_min)
        merged = merge_branches(base, [a_min, b_ok])
        self.assertEqual(merged['merged_snapshot']['Shot1']['span'], [1, 16])
        self.assertEqual(merged['merged_snapshot']['Shot2']['span'], [16, 361])


if __name__ == '__main__':
    unittest.main()
