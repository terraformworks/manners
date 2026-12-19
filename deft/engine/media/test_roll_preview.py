"""Unit tests for media/roll_preview.py (stdlib only)."""
import copy
from dataclasses import replace
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from roll_preview import make_preview, matches_preview
from selected_cut import StripInfo


def make_strips(split=180, source='ridge.mov'):
    cut = split + 1
    return [
        StripInfo('Ridge', 'MOVIE', 1, False, source, 1, 360, 1, cut, 0, 361 - cut, True, False, True),
        StripInfo('Afterglow', 'MOVIE', 2, False, 'afterglow.mov', 1, 360, cut, 361, cut - 1, 0, True, True, False),
        StripInfo('Bed', 'SOUND', 3, True, 'bed.wav', 1, 360, 1, 361, 0, 0, False, False, False),
    ]


class RollPreviewTests(unittest.TestCase):
    def test_direction_must_be_supplied_independently_of_saved_evidence(self):
        strips = make_strips(150)
        earlier = make_preview(strips, 2, delta=-6)
        later = make_preview(strips, 2)
        self.assertEqual(earlier['new_cut'], 145)
        self.assertTrue(matches_preview(earlier, strips, 2, delta=-6))
        self.assertFalse(matches_preview(earlier, strips, 2))
        self.assertFalse(matches_preview(later, strips, 2, delta=-6))
        self.assertFalse(matches_preview(earlier, strips, 2, delta=-6.0))

    def test_matches_reordered_strips_after_json_roundtrip(self):
        strips = make_strips(180)
        saved = json.loads(json.dumps(make_preview(strips, 1)))
        self.assertEqual(
            (saved['generation'], saved['outgoing'], saved['incoming'], saved['old_cut'], saved['new_cut'], saved['delta']),
            (1, 'Ridge', 'Afterglow', 181, 187, 6),
        )
        self.assertEqual([s['name'] for s in saved['strips']], ['Afterglow', 'Bed', 'Ridge'])
        self.assertIs(matches_preview(saved, reversed(strips), 1), True)
        self.assertEqual(make_preview(strips, 1), make_preview(reversed(strips), 1))

    def test_rejects_cut_generation_source_and_selection_changes(self):
        strips = make_strips(180)
        saved = json.loads(json.dumps(make_preview(strips, 1)))
        # Changed starting cut (still valid for +6 roll)
        self.assertIs(matches_preview(saved, make_strips(150), 1), False)
        # Generation bump after undo back to identical strips
        self.assertIs(matches_preview(saved, strips, 2), False)
        # Source drift
        self.assertIs(matches_preview(saved, make_strips(180, source='alt.mov'), 1), False)
        # Bad selection / unlocked audio
        self.assertIs(matches_preview(saved, [replace(strips[0], select_right=False), strips[1], strips[2]], 1), False)
        self.assertIs(matches_preview(saved, [strips[0], strips[1], replace(strips[2], locked=False)], 1), False)

    def test_rejects_bad_generation_bool_number_confusion_and_nested_tampering(self):
        strips = make_strips(180)
        for bad_gen in (0, -1, True, False, 1.0, '1', None):
            with self.assertRaises(ValueError):
                make_preview(strips, bad_gen)

        saved = json.loads(json.dumps(make_preview(strips, 1)))
        self.assertIs(matches_preview(saved, strips, True), False)
        self.assertIs(matches_preview(saved, strips, 1.0), False)

        # Bool/number confusion in top-level and nested strip fields
        for mutator in (
            lambda d: d.__setitem__('generation', True),
            lambda d: d.__setitem__('old_cut', 181.0),
            lambda d: d.__setitem__('new_cut', 186),
            lambda d: d.__setitem__('extra', 1),
            lambda d: d['strips'][1].__setitem__('locked', 1),
            lambda d: d['strips'][2].__setitem__('channel', True),
            lambda d: d['strips'][2].__setitem__('select_right', 1),
            lambda d: d['strips'][2].__setitem__('source', 'tampered.mov'),
            lambda d: d['strips'][2].__setitem__('injected', False),
            lambda d: d['strips'].reverse(),
        ):
            tampered = copy.deepcopy(saved)
            mutator(tampered)
            self.assertIs(matches_preview(tampered, strips, 1), False)

        for malformed in (None, [], 'bad', 1, {}):
            self.assertIs(matches_preview(malformed, strips, 1), False)


if __name__ == '__main__':
    unittest.main()
