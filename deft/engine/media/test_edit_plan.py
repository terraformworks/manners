"""Unit tests for media/edit_plan.py (stdlib unittest only). CU lead, 14 Dec 2026."""
import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import edit_plan as ep
from edit_plan import compile_plan, expected_source_frame, parse_clause, rough_snapshot, verify_snapshot


def snapshot_from(plan):
    """Build a snapshot from (clip, source_start, source_end) in timeline order, as trailer_proof does."""
    snap, cursor = {}, 1
    for clip, begin, end in plan:
        snap[f'Shot{clip}'] = {'source': f'clip{clip}.mov', 'channel': clip, 'locked': False,
                               'span': [cursor, cursor + end - begin], 'offset': begin}
        cursor += end - begin
    snap['Bed'] = {'source': 'bed.wav', 'channel': 7, 'locked': True, 'span': [1, 1801], 'offset': 0}
    return snap


ROUGH = ((1, 0, 300), (2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 300), (6, 0, 300))
PLAN_A = ['extend Shot1 by 30 frames', 'move Shot4 before Shot2', 'shorten Shot6 by 0.5s']
PLAN_B = ['swap Shot3 and Shot5', 'hold Shot2 1 second longer', 'move Shot6 after Shot1',
          'trim Shot2 100 ms earlier']


class ConstantsAndRoughTests(unittest.TestCase):
    def test_constants(self):
        self.assertEqual((ep.FPS, ep.START, ep.TOTAL_FRAMES, ep.END), (30, 1, 1800, 1801))
        self.assertEqual((ep.SOURCE_FRAMES, ep.MIN_CLIP_FRAMES, ep.MAX_SINGLE_DELTA), (360, 15, 120))

    def test_rough_snapshot_matches_trailer_proof_layout(self):
        rough = rough_snapshot()
        self.assertEqual(rough, snapshot_from(ROUGH))
        self.assertEqual(rough['Shot6']['span'], [1501, 1801])
        self.assertIs(rough['Bed']['locked'], True)
        rough['Shot1']['span'][0] = 99
        self.assertEqual(rough_snapshot()['Shot1']['span'], [1, 301])  # Fresh copy each call.


class ParseClauseTests(unittest.TestCase):
    def test_unit_conversions_at_30_fps(self):
        cases = {
            'extend Shot1 by 30 frames': {'op': 'trim', 'target': 'Shot1', 'delta': 30},
            'shorten Shot2 by 0.5s': {'op': 'trim', 'target': 'Shot2', 'delta': -15},
            'trim Shot3 400 ms earlier': {'op': 'trim', 'target': 'Shot3', 'delta': -12, 'mode': 'boundary'},
            'hold Shot1 1 second longer': {'op': 'trim', 'target': 'Shot1', 'delta': 30},
            'Extend SHOT4 by 1 frame': {'op': 'trim', 'target': 'Shot4', 'delta': 1},
            'lengthen shot 5 by 2 sec': {'op': 'trim', 'target': 'Shot5', 'delta': 60},
            'trim Shot6 100ms later': {'op': 'trim', 'target': 'Shot6', 'delta': 3, 'mode': 'boundary'},
            'make Shot2 1.5 seconds shorter': {'op': 'trim', 'target': 'Shot2', 'delta': -45},
            '  hold   Shot3 for 4 secs longer.  ': {'op': 'trim', 'target': 'Shot3', 'delta': 120},
            'shorten Shot1 by .1 s': {'op': 'trim', 'target': 'Shot1', 'delta': -3},
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(parse_clause(text), expected)

    def test_non_integer_frame_amounts_are_refused(self):
        for text in ('extend Shot1 by 50 ms', 'extend Shot1 by 0.01s', 'extend Shot1 by 1.5 frames',
                     'trim Shot2 10 ms later', 'hold Shot1 0.05 seconds longer'):
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_clause(text)

    def test_zero_and_oversized_amounts_are_refused(self):
        for text in ('extend Shot1 by 0 frames', 'extend Shot1 by 0 ms', 'extend Shot1 by 121 frames',
                     'shorten Shot2 by 5 seconds'):
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_clause(text)

    def test_moves_and_swaps(self):
        self.assertEqual(parse_clause('move Shot4 before Shot2'),
                         {'op': 'move', 'target': 'Shot4', 'where': 'before', 'anchor': 'Shot2'})
        self.assertEqual(parse_clause('Move shot4 AFTER shot1'),
                         {'op': 'move', 'target': 'Shot4', 'where': 'after', 'anchor': 'Shot1'})
        self.assertEqual(parse_clause('swap Shot3 and Shot5'), {'op': 'swap', 'target': 'Shot3', 'other': 'Shot5'})
        self.assertEqual(parse_clause('swap Shot3 with Shot5'), {'op': 'swap', 'target': 'Shot3', 'other': 'Shot5'})

    def test_locked_bed_mentions_are_refused(self):
        for text in ('extend Bed by 30 frames', 'move the music after Shot1', 'shorten audio by 1 second',
                     'swap Shot1 and Bed', 'extend Shot1 by 30 frames keeping the soundtrack'):
            with self.subTest(text=text):
                with self.assertRaisesRegex(ValueError, 'locked'):
                    parse_clause(text)

    def test_control_bidi_ambiguous_and_unknown_clauses_are_refused(self):
        for text in ('extend Shot1 by 30 frames\x00', 'extend Shot1 by 30\nframes',
                     'extend Shot1 by 30 frames‮', 'extend Sh​ot1 by 30 frames',
                     'extend Shot1 by 30 frames and shorten Shot2 by 15 frames',
                     'extend Shot1 by 30 frames; move Shot4 before Shot2',
                     'extend Shot1 by 30', 'extend Shot7 by 30 frames', 'extend Shot1 30 frames',
                     'trim Shot1 by 30 frames', 'move Shot4 before Shot4', 'swap Shot3 and Shot3',
                     'move Shot4', 'make it better', '', 'x' * 201, None, 30, b'extend Shot1 by 30 frames'):
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_clause(text)


class CompilePlanTests(unittest.TestCase):
    def test_compound_plan_a_trims_and_reorders(self):
        compiled = compile_plan(rough_snapshot(), PLAN_A)
        expected = snapshot_from(((1, 0, 330), (4, 0, 300), (2, 30, 300), (3, 0, 300), (5, 0, 315), (6, 15, 300)))
        self.assertEqual(compiled['after'], expected)
        self.assertTrue(verify_snapshot(compiled, expected))
        self.assertEqual(compiled['before'], rough_snapshot())
        self.assertEqual(compiled['operations'], [
            {'op': 'trim', 'target': 'Shot1', 'delta': 30},
            {'op': 'move', 'target': 'Shot4', 'where': 'before', 'anchor': 'Shot2'},
            {'op': 'trim', 'target': 'Shot6', 'delta': -15},
        ])
        self.assertEqual([s['shot'] for s in compiled['frame_map']],
                         ['Shot1', 'Shot4', 'Shot2', 'Shot3', 'Shot5', 'Shot6'])
        for frame, clip_frame in ((1, (1, 0)), (330, (1, 329)), (331, (4, 0)), (630, (4, 299)), (631, (2, 30)),
                                  (1515, (5, 314)), (1516, (6, 15)), (1800, (6, 299))):
            with self.subTest(frame=frame):
                self.assertEqual(expected_source_frame(compiled, frame), clip_frame)

    def test_compound_plan_b_swap_hold_move_and_trim(self):
        compiled = compile_plan(rough_snapshot(), PLAN_B)
        expected = snapshot_from(((1, 0, 300), (6, 0, 300), (2, 0, 327), (5, 27, 300), (4, 0, 300), (3, 0, 300)))
        self.assertEqual(compiled['after'], expected)
        self.assertEqual(compiled['operations'][1], {'op': 'trim', 'target': 'Shot2', 'delta': 30})
        self.assertEqual(compiled['operations'][3], {'op': 'trim', 'target': 'Shot2', 'delta': -3, 'mode': 'boundary'})
        self.assertEqual(expected_source_frame(compiled, 927), (2, 326))
        self.assertEqual(expected_source_frame(compiled, 928), (5, 27))

    def test_frame_map_covers_every_frame_once(self):
        for plan in (PLAN_A, PLAN_B):
            compiled = compile_plan(rough_snapshot(), plan)
            segments = compiled['frame_map']
            self.assertEqual(segments[0]['timeline_start'], 1)
            self.assertEqual(segments[-1]['timeline_end'], 1801)
            for left, right in zip(segments, segments[1:]):
                self.assertEqual(left['timeline_end'], right['timeline_start'])
            for segment in segments:
                self.assertEqual(segment['timeline_end'] - segment['timeline_start'],
                                 segment['source_end'] - segment['source_start'])
                self.assertGreaterEqual(segment['source_end'] - segment['source_start'], 15)
                self.assertTrue(0 <= segment['source_start'] < segment['source_end'] <= 360)
            self.assertEqual(sum(s['timeline_end'] - s['timeline_start'] for s in segments), 1800)
            json.dumps(compiled)

    def test_structured_and_clause_operations_agree_and_results_chain(self):
        structured = [parse_clause(text) for text in PLAN_A]
        self.assertEqual(compile_plan(rough_snapshot(), PLAN_A), compile_plan(rough_snapshot(), structured))
        first = compile_plan(rough_snapshot(), PLAN_A[:1])
        second = compile_plan(first['after'], PLAN_A[1:])
        self.assertEqual(second['after'], compile_plan(rough_snapshot(), PLAN_A)['after'])

    def test_last_shot_balances_with_preceding_shot(self):
        compiled = compile_plan(rough_snapshot(), ['shorten Shot6 by 2 seconds'])
        self.assertEqual(compiled['after'], snapshot_from(
            ((1, 0, 300), (2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 360), (6, 60, 300))))
        moved = compile_plan(rough_snapshot(), ['move Shot1 after Shot6', 'shorten Shot1 by 30 frames'])
        self.assertEqual(moved['after'], snapshot_from(
            ((2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 300), (6, 0, 330), (1, 30, 300))))

    def test_source_bounds_are_enforced(self):
        rough = rough_snapshot()
        for plan in (['extend Shot1 by 61 frames'],             # Shot1 would end at source frame 361.
                     ['shorten Shot2 by 15 frames'],            # Shot3 would start before source frame 0.
                     ['extend Shot6 by 1 frame'],               # Last shot has no head handle.
                     ['extend Shot1 by 60 frames', 'extend Shot1 by 1 frame']):
            with self.subTest(plan=plan):
                with self.assertRaises(ValueError):
                    compile_plan(rough, plan)
        self.assertEqual(compile_plan(rough, ['extend Shot1 by 60 frames'])['after']['Shot1']['span'], [1, 361])

    def test_minimum_clip_length_boundary(self):
        base = snapshot_from(((1, 0, 360), (2, 0, 20), (3, 20, 360), (4, 0, 360), (5, 0, 360), (6, 0, 360)))
        compiled = compile_plan(base, ['shorten Shot2 by 5 frames'])
        self.assertEqual(compiled['after']['Shot2']['span'], [361, 376])
        self.assertEqual(compiled['after']['Shot3']['offset'], 15)
        with self.assertRaisesRegex(ValueError, 'shorter than 15'):
            compile_plan(base, ['shorten Shot2 by 6 frames'])

    def test_invalid_structured_operations_are_refused(self):
        rough = rough_snapshot()
        bad = [
            {'op': 'trim', 'target': 'Bed', 'delta': 30},
            {'op': 'trim', 'target': 'Shot1', 'delta': 0},
            {'op': 'trim', 'target': 'Shot1', 'delta': True},
            {'op': 'trim', 'target': 'Shot1', 'delta': 30.0},
            {'op': 'trim', 'target': 'Shot1', 'delta': 121},
            {'op': 'trim', 'target': 'Shot1', 'delta': -121},
            {'op': 'trim', 'target': 'Shot7', 'delta': 30},
            {'op': 'trim', 'target': 'Shot1', 'delta': 30, 'extra': 1},
            {'op': 'move', 'target': 'Shot4', 'where': 'beside', 'anchor': 'Shot2'},
            {'op': 'move', 'target': 'Shot2', 'where': 'after', 'anchor': 'Shot1'},  # No change.
            {'op': 'move', 'target': 'Bed', 'where': 'after', 'anchor': 'Shot1'},
            {'op': 'swap', 'target': 'Shot3', 'other': 'Shot3'},
            {'op': 'ripple', 'target': 'Shot1'},
            {'target': 'Shot1', 'delta': 30},
            'make it pop',
            None,
        ]
        for operation in bad:
            with self.subTest(operation=operation):
                with self.assertRaises(ValueError):
                    compile_plan(rough, [operation])
        for operations in ([], [parse_clause('extend Shot1 by 1 frame')] * 7, 'extend Shot1 by 30 frames', None):
            with self.subTest(operations=operations):
                with self.assertRaises(ValueError):
                    compile_plan(rough, operations)

    def test_invalid_base_snapshots_are_refused(self):
        def mutated(change):
            snap = rough_snapshot()
            change(snap)
            return snap

        bad = [
            mutated(lambda s: s['Shot1']['span'].__setitem__(1, 300)),            # Gap at 300.
            mutated(lambda s: s['Shot2'].__setitem__('channel', True)),           # bool for int.
            mutated(lambda s: s['Shot2'].__setitem__('offset', 0.0)),             # float for int.
            mutated(lambda s: s['Shot3'].__setitem__('locked', 0)),               # int for bool.
            mutated(lambda s: s['Bed'].__setitem__('locked', False)),             # Unlocked Bed.
            mutated(lambda s: s['Bed']['span'].__setitem__(1, 1800)),             # Bed drift.
            mutated(lambda s: s['Shot4'].__setitem__('source', 'clip5.mov')),
            mutated(lambda s: s['Shot5'].__setitem__('offset', 61)),              # Past source end.
            mutated(lambda s: s['Shot6'].__setitem__('extra', 1)),
            mutated(lambda s: s.__setitem__('Shot7', s['Shot6'])),
            mutated(lambda s: s.pop('Bed')),
            [],
        ]
        for snap in bad:
            with self.subTest(snap=snap):
                with self.assertRaises(ValueError):
                    compile_plan(snap, ['extend Shot1 by 30 frames'])

    def test_compile_is_deterministic_and_does_not_mutate_inputs(self):
        base = rough_snapshot()
        operations = [parse_clause(text) for text in PLAN_B]
        base_copy, ops_copy = copy.deepcopy(base), copy.deepcopy(operations)
        first = compile_plan(base, operations)
        second = compile_plan(base, operations)
        self.assertEqual(json.dumps(first, sort_keys=True), json.dumps(second, sort_keys=True))
        self.assertEqual(base, base_copy)
        self.assertEqual(operations, ops_copy)
        first['after']['Shot1']['span'][0] = 0
        self.assertEqual(second['after']['Shot1']['span'][0], 1)


class ExpectedFrameTests(unittest.TestCase):
    def test_out_of_range_and_wrong_types(self):
        compiled = compile_plan(rough_snapshot(), PLAN_A)
        for frame in (0, 1801, -1, True, 1.0, '1', None):
            with self.subTest(frame=frame):
                with self.assertRaises(ValueError):
                    expected_source_frame(compiled, frame)
        with self.assertRaises(ValueError):
            expected_source_frame({'frame_map': []}, 1)


class VerifySnapshotTests(unittest.TestCase):
    def setUp(self):
        self.compiled = compile_plan(rough_snapshot(), PLAN_A)

    def observed(self):
        return json.loads(json.dumps(self.compiled['after']))

    def test_exact_round_trip_is_accepted(self):
        self.assertTrue(verify_snapshot(self.compiled, self.observed()))

    def test_drift_and_type_confusion_are_rejected(self):
        changes = [
            lambda s: s['Shot2']['span'].__setitem__(0, s['Shot2']['span'][0] + 1),
            lambda s: s['Shot2']['span'].__setitem__(1, s['Shot2']['span'][1] - 1),
            lambda s: s['Shot6'].__setitem__('offset', 16),
            lambda s: s['Shot1'].__setitem__('channel', True),
            lambda s: s['Shot1'].__setitem__('locked', 0),
            lambda s: s['Shot3'].__setitem__('offset', 0.0),
            lambda s: s['Bed'].__setitem__('locked', False),
            lambda s: s['Bed']['span'].__setitem__(0, 2),
            lambda s: s['Shot4'].__setitem__('note', 'x'),
            lambda s: s.__setitem__('Extra', {}),
            lambda s: s['Shot5'].__setitem__('span', tuple(s['Shot5']['span'])),
        ]
        for index, change in enumerate(changes):
            with self.subTest(change=index):
                snap = self.observed()
                change(snap)
                self.assertFalse(verify_snapshot(self.compiled, snap))

    def test_rough_cut_is_not_the_edited_result(self):
        self.assertFalse(verify_snapshot(self.compiled, rough_snapshot()))

    def test_malformed_compiled_input_fails_closed(self):
        for compiled in (None, {}, {'after': rough_snapshot() | {'Shot7': {}}}, {'after': []}):
            with self.subTest(compiled=compiled):
                self.assertFalse(verify_snapshot(compiled, self.observed()))


class Wave17HardeningTests(unittest.TestCase):
    def test_ep1_expected_source_frame_validates_entire_frame_map(self):
        valid = compile_plan(rough_snapshot(), PLAN_A)['frame_map']

        def bad_map(mutate):
            fm = copy.deepcopy(valid)
            mutate(fm)
            return {'frame_map': fm}

        cases = {
            'single forged segment': {'frame_map': [{
                'shot': 'XXXX99', 'source': 'evil.mov', 'timeline_start': False, 'timeline_end': 1801,
                'source_start': 350, 'source_end': 360,
            }]},
            'int shot raises ValueError not TypeError': bad_map(lambda m: m[0].__setitem__('shot', 123)),
            'unknown shot name': bad_map(lambda m: m[-1].__setitem__('shot', 'XXXX99')),
            'wrong source on trailing segment': bad_map(lambda m: m[-1].__setitem__('source', 'clip1.mov')),
            'bool timeline_start': bad_map(lambda m: m[0].__setitem__('timeline_start', True)),
            'float source_start': bad_map(lambda m: m[-1].__setitem__('source_start', 15.0)),
            'source_end past SOURCE_FRAMES': bad_map(
                lambda m: m[-1].update(source_start=76, source_end=361)
            ),
            'duration mismatch': bad_map(lambda m: m[-1].__setitem__('source_end', m[-1]['source_end'] - 1)),
            'too short clip': bad_map(lambda m: (
                m[0].update(timeline_end=15, source_end=14),
                m[1].update(timeline_start=15, timeline_end=331, source_start=0, source_end=316),
            )),
            'duplicate shot': bad_map(lambda m: m[-1].update(shot='Shot1', source='clip1.mov')),
            'overlap on trailing segment': bad_map(lambda m: m[-1].__setitem__('timeline_start', m[-1]['timeline_start'] - 1)),
            'gap before trailing segment': bad_map(lambda m: m[-1].__setitem__('timeline_start', m[-1]['timeline_start'] + 1)),
            'truncated 5-segment map': {'frame_map': copy.deepcopy(valid[:-1])},
        }
        for label, compiled in cases.items():
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    expected_source_frame(compiled, 1)

    def test_ep2_last_slot_boundary_trims_move_cut_in_requested_direction(self):
        # Shot6 has 30f head handle (offset=30, end=330) so it can roll both earlier and later.
        with_handle = snapshot_from(((1, 0, 300), (2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 300), (6, 30, 330)))

        earlier = compile_plan(with_handle, ['trim Shot6 15 frames earlier'])
        self.assertEqual(earlier['after']['Shot5']['span'], [1201, 1486])
        self.assertEqual(earlier['after']['Shot6']['span'], [1486, 1801])
        self.assertEqual(earlier['after']['Shot6']['offset'], 15)

        later = compile_plan(with_handle, ['trim Shot6 15 frames later'])
        self.assertEqual(later['after']['Shot5']['span'], [1201, 1516])
        self.assertEqual(later['after']['Shot6']['span'], [1516, 1801])
        self.assertEqual(later['after']['Shot6']['offset'], 45)

        # Same boundary semantics when Shot1 is moved into the last slot.
        shot1_handle = snapshot_from(((1, 30, 330), (2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 300), (6, 0, 300)))
        moved_earlier = compile_plan(shot1_handle, ['move Shot1 after Shot6', 'trim Shot1 15 frames earlier'])
        self.assertEqual(moved_earlier['after']['Shot6']['span'], [1201, 1486])
        self.assertEqual(moved_earlier['after']['Shot1']['span'], [1486, 1801])
        self.assertEqual(moved_earlier['after']['Shot1']['offset'], 15)

        moved_later = compile_plan(shot1_handle, ['move Shot1 after Shot6', 'trim Shot1 15 frames later'])
        self.assertEqual(moved_later['after']['Shot6']['span'], [1201, 1516])
        self.assertEqual(moved_later['after']['Shot1']['span'], [1516, 1801])
        self.assertEqual(moved_later['after']['Shot1']['offset'], 45)

        # Structured dict without mode keeps duration semantics; explicit mode='boundary' matches clause.
        dur_dict = compile_plan(with_handle, [{'op': 'trim', 'target': 'Shot6', 'delta': -15}])
        self.assertEqual(dur_dict['after']['Shot6']['span'], [1516, 1801])
        bnd_dict = compile_plan(with_handle, [{'op': 'trim', 'target': 'Shot6', 'delta': -15, 'mode': 'boundary'}])
        self.assertEqual(bnd_dict['after'], earlier['after'])
        with self.assertRaises(ValueError):
            compile_plan(with_handle, [{'op': 'trim', 'target': 'Shot6', 'delta': -15, 'mode': 'bogus'}])

    def test_ep3_contradictory_hold_shorter_is_refused(self):
        for clause in ('hold Shot1 for 15 frames shorter', 'hold Shot2 1 second shorter', 'HOLD shot3 300 ms shorter'):
            with self.subTest(clause=clause):
                with self.assertRaises(ValueError):
                    parse_clause(clause)
        self.assertEqual(parse_clause('hold Shot1 for 15 frames longer'), {'op': 'trim', 'target': 'Shot1', 'delta': 15})
        self.assertEqual(parse_clause('make Shot1 15 frames shorter'), {'op': 'trim', 'target': 'Shot1', 'delta': -15})


if __name__ == '__main__':
    unittest.main()
