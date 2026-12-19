"""Unit tests for pure selected-handle six-frame roll planning and validation."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from selected_cut import (
    DEFAULT_SPLIT,
    ROLL_FRAMES,
    RollPlan,
    StripInfo,
    parse_split,
    plan_selected_roll,
    selected_pair,
    validate_rolled,
)


def make_project(split=DEFAULT_SPLIT):
    cut = split + 1
    return [
        StripInfo('Ridge', 'MOVIE', 1, False, 'ridge.mov', 1, 360, 1, cut, 0, 361 - cut, True, False, True),
        StripInfo('Afterglow', 'MOVIE', 2, False, 'afterglow.mov', 1, 360, cut, 361, cut - 1, 0, True, True, False),
        StripInfo('Bed', 'SOUND', 3, True, 'bed.wav', 1, 360, 1, 361, 0, 0, False, False, False),
    ]


def apply_roll(strips, plan):
    out = []
    for s in strips:
        if s.name == plan.outgoing:
            out.append(replace(s, frame_final_end=plan.new_cut, frame_offset_end=s.frame_offset_end - plan.delta))
        elif s.name == plan.incoming:
            out.append(replace(s, frame_final_start=plan.new_cut, frame_offset_start=s.frame_offset_start + plan.delta))
        else:
            out.append(s)
    return out


class SelectedCutTests(unittest.TestCase):
    def test_every_allowed_cut_reopens_without_planning_another_roll(self):
        for split in range(6, 354):
            before = make_project(split)
            plan = plan_selected_roll(before)
            after = apply_roll(before, plan)
            validate_rolled(before, after, plan)
            left, right = selected_pair(after)
            self.assertEqual(left.frame_final_end, split + 7)
            self.assertEqual(right.frame_final_start, split + 7)

    def test_rejects_malformed_selections_and_stale_plans(self):
        before = make_project()
        for changes in ({'select': False}, {'select': 1}, {'channel': True},
                        {'frame_start': 1.0}, {'source': ''}):
            with self.assertRaises(ValueError):
                plan_selected_roll([replace(before[0], **changes), *before[1:]])
        for delta in (True, False, 0, 1, -1, 6.0, -6.0, 7, -7, '6', None):
            with self.assertRaises(ValueError):
                plan_selected_roll(before, delta=delta)
        plan = plan_selected_roll(before)
        with self.assertRaises(ValueError):
            validate_rolled(before, apply_roll(before, plan), replace(plan, old_cut=150))

    def test_minus_six_and_plus_six_ranges_boundaries_and_forged_plans(self):
        # First and last valid splits for +6: 1..353; for -6: 7..359
        for split in (1, 120, 180, 234, 353):
            before = make_project(split)
            plan = plan_selected_roll(before, delta=6)
            self.assertEqual((plan.old_cut, plan.new_cut, plan.delta), (split + 1, split + 7, 6))
            validate_rolled(before, apply_roll(before, plan), plan)

        for split in (7, 120, 180, 234, 359):
            before = make_project(split)
            plan = plan_selected_roll(before, delta=-6)
            self.assertEqual((plan.old_cut, plan.new_cut, plan.delta), (split + 1, split - 5, -6))
            after = apply_roll(before, plan)
            validate_rolled(before, after, plan)
            left, right = selected_pair(after)
            self.assertEqual((left.frame_final_end, right.frame_final_start), (split - 5, split - 5))

        # Out-of-range boundaries: +6 fails at split 354; -6 fails at split 6
        with self.assertRaises(ValueError):
            plan_selected_roll(make_project(354), delta=6)
        with self.assertRaises(ValueError):
            plan_selected_roll(make_project(6), delta=-6)

        # Forged plans, direction mismatch, extent drift, and protected-source failure on -6
        before = make_project(180)
        plan_neg = plan_selected_roll(before, delta=-6)
        after_neg = apply_roll(before, plan_neg)
        plan_pos = plan_selected_roll(before, delta=6)

        for forged in (
            plan_pos,
            replace(plan_neg, new_cut=plan_neg.old_cut - 5),
            replace(plan_neg, delta=-6.0),
            replace(plan_neg, old_cut=181.0),
            RollPlan('Afterglow', 'Ridge', 181, 175, -6),
            None,
        ):
            with self.assertRaises(ValueError):
                validate_rolled(before, after_neg, forged)

        # Extent drift on outer edge or protected audio/source mutation during -6 roll
        with self.assertRaises(ValueError):
            validate_rolled(before, [replace(after_neg[0], frame_final_start=2, frame_offset_start=1), after_neg[1], after_neg[2]], plan_neg)
        with self.assertRaises(ValueError):
            validate_rolled(before, [after_neg[0], replace(after_neg[1], frame_final_end=360, frame_offset_end=1), after_neg[2]], plan_neg)
        with self.assertRaises(ValueError):
            validate_rolled(before, [after_neg[0], after_neg[1], replace(after_neg[2], source='other.wav')], plan_neg)
        with self.assertRaises(ValueError):
            validate_rolled(before, [after_neg[0], after_neg[1], replace(after_neg[2], locked=False)], plan_neg)

    def test_default_and_alternate_split_roll(self):
        for split in (180, 150, 210):
            before = make_project(split)
            plan = plan_selected_roll(before)
            self.assertEqual((plan.outgoing, plan.incoming, plan.old_cut, plan.new_cut),
                             ('Ridge', 'Afterglow', split + 1, split + 1 + ROLL_FRAMES))
            after = apply_roll(before, plan)
            validate_rolled(before, after, plan)

    def test_parse_split_bounds(self):
        self.assertEqual(parse_split('180'), 180)
        self.assertEqual(parse_split(150), 150)
        self.assertEqual(parse_split(1), 1)
        self.assertEqual(parse_split(359, -6), 359)
        for bad in (0, 354, 360, '180.5', 'abc', True):
            with self.assertRaises(ValueError):
                parse_split(bad)
        for split in range(1, 360):
            for delta in (-6, 6):
                if 1 <= split+delta <= 359:
                    self.assertEqual(parse_split(split, delta), split)
                    before = make_project(split)
                    plan = plan_selected_roll(before, delta)
                    validate_rolled(before, apply_roll(before, plan), plan)
                else:
                    with self.assertRaises(ValueError):
                        parse_split(split, delta)

    def test_rejects_missing_ambiguous_nonadjacent_locked_and_drift(self):
        base = make_project(180)
        bad_cases = [
            # Missing incoming handle
            [base[0], replace(base[1], select=False, select_left=False), base[2]],
            # Missing outgoing handle
            [replace(base[0], select=False, select_right=False), base[1], base[2]],
            # Dual handle on one strip
            [replace(base[0], select_left=True, select_right=True), base[1], base[2]],
            # Extra selected strip without handle
            [*base, StripInfo('Extra', 'MOVIE', 4, False, 'extra.mov', 1, 360, 1, 100, 0, 260, True, False, False)],
            # Nonadjacent handles (gap of 2 frames)
            [replace(base[0], frame_final_end=179, frame_offset_end=182), base[1], base[2]],
            # Locked video handle
            [replace(base[0], locked=True), base[1], base[2]],
            # Unlocked audio track
            [base[0], base[1], replace(base[2], locked=False)],
            # Selected audio track
            [base[0], base[1], replace(base[2], select=True)],
            # Source start drift
            [replace(base[0], frame_start=3, frame_offset_start=-2), base[1], base[2]],
            [replace(base[0], frame_start=2, frame_final_start=2, frame_offset_end=181), base[1], base[2]],
            # Same channel (would risk implicit ripple)
            [base[0], replace(base[1], channel=1), base[2]],
            # Insufficient incoming handle to roll +6
            make_project(355),
        ]
        for case in bad_cases:
            with self.assertRaises(ValueError):
                plan_selected_roll(case)

    def test_validate_rolled_catches_audio_source_or_selection_drift(self):
        before = make_project(150)
        plan = plan_selected_roll(before)
        after = apply_roll(before, plan)

        with self.assertRaises(ValueError):
            validate_rolled(before, [after[0], after[1], replace(after[2], frame_final_end=360)], plan)
        with self.assertRaises(ValueError):
            validate_rolled(before, [replace(after[0], source='other.mov'), after[1], after[2]], plan)
        with self.assertRaises(ValueError):
            validate_rolled(before, [replace(after[0], select_right=False), after[1], after[2]], plan)
        with self.assertRaises(ValueError):
            validate_rolled(before, [replace(after[0], frame_final_end=plan.new_cut - 1, frame_offset_end=after[0].frame_offset_end + 1), after[1], after[2]], plan)


if __name__ == '__main__':
    unittest.main()
