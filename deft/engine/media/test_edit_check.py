"""Synthetic stdlib unit tests for media/edit_check.py."""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from edit_check import grade_timeline


EDITS = [
    {"clip": 1, "start": 0, "end": 6},
    {"clip": 2, "start": 10, "end": 16},
    {"clip": 3, "start": 20, "end": 24},
]


def _render(edits):
    return [(e["clip"], f) for e in edits for f in range(e["start"], e["end"])]


class EditCheckTests(unittest.TestCase):
    def test_large_missing_suffix_is_counted_without_expansion(self):
        result = grade_timeline([{"clip": 1, "start": 0, "end": 10**12}], [(1, 0)])
        self.assertFalse(result["pass"])
        self.assertEqual(result["mismatches"], 10**12-1)
        self.assertEqual(len(result["details"]), 10)
        self.assertEqual(result["details"][-1]["expected"], (1, 10))

    def test_exact_match_passes(self):
        obs = _render(EDITS)
        res = grade_timeline(EDITS, obs)
        self.assertEqual(res, {"pass": True, "expectedFrames": 16, "actualFrames": 16, "mismatches": 0, "details": []})

    def test_incorrect_shot(self):
        obs = _render(EDITS)
        obs[7] = (3, 11)
        res = grade_timeline(EDITS, obs)
        self.assertFalse(res["pass"])
        self.assertEqual(res["mismatches"], 1)
        self.assertEqual(res["details"][0], {"frame": 7, "expected": (2, 11), "observed": (3, 11), "reason": "wrong clip"})

    def test_frozen_frame(self):
        obs = _render(EDITS)
        obs[3] = (1, 2)
        obs[4] = (1, 2)
        res = grade_timeline(EDITS, obs)
        self.assertFalse(res["pass"])
        self.assertEqual(res["mismatches"], 2)
        self.assertEqual(res["details"][0]["reason"], "wrong source frame")
        self.assertEqual(res["details"][0]["frame"], 3)

    def test_skipped_frame_and_missing_none(self):
        obs = _render(EDITS)
        del obs[3]
        res = grade_timeline(EDITS, obs)
        self.assertFalse(res["pass"])
        self.assertEqual((res["expectedFrames"], res["actualFrames"]), (16, 15))
        self.assertEqual(res["mismatches"], 13)
        self.assertEqual(len(res["details"]), 10)
        self.assertEqual(res["details"][0]["frame"], 3)

        obs_none = _render(EDITS)
        obs_none[5] = None
        res_none = grade_timeline(EDITS, obs_none)
        self.assertFalse(res_none["pass"])
        self.assertEqual(res_none["mismatches"], 1)
        self.assertEqual(res_none["details"][0], {"frame": 5, "expected": (1, 5), "observed": None, "reason": "missing frame"})

    def test_one_frame_shifted_edit(self):
        shifted = [
            {"clip": 1, "start": 0, "end": 7},
            {"clip": 2, "start": 10, "end": 15},
            {"clip": 3, "start": 20, "end": 24},
        ]
        res = grade_timeline(EDITS, _render(shifted))
        self.assertFalse(res["pass"])
        self.assertEqual((res["expectedFrames"], res["actualFrames"]), (16, 16))
        self.assertEqual(res["mismatches"], 6)
        self.assertEqual(res["details"][0], {"frame": 6, "expected": (2, 10), "observed": (1, 6), "reason": "wrong clip"})

    def test_extra_tail(self):
        obs = _render(EDITS) + [(3, 24), (3, 25)]
        res = grade_timeline(EDITS, obs)
        self.assertFalse(res["pass"])
        self.assertEqual((res["expectedFrames"], res["actualFrames"]), (16, 18))
        self.assertEqual(res["mismatches"], 2)
        self.assertEqual(res["details"][0], {"frame": 16, "expected": None, "observed": (3, 24), "reason": "extra tail"})
        self.assertEqual(res["details"][1], {"frame": 17, "expected": None, "observed": (3, 25), "reason": "extra tail"})

    def test_stale_and_reordered_source_clips(self):
        stale = [EDITS[0], {"clip": 2, "start": 4, "end": 10}, EDITS[2]]
        res_stale = grade_timeline(EDITS, _render(stale))
        self.assertFalse(res_stale["pass"])
        self.assertEqual(res_stale["mismatches"], 6)
        self.assertTrue(all(d["reason"] == "wrong source frame" for d in res_stale["details"]))

        reordered = [EDITS[1], EDITS[0], EDITS[2]]
        res_reord = grade_timeline(EDITS, _render(reordered))
        self.assertFalse(res_reord["pass"])
        self.assertEqual(res_reord["mismatches"], 12)
        self.assertEqual(len(res_reord["details"]), 10)
        self.assertTrue(all(d["reason"] == "wrong clip" for d in res_reord["details"]))

    def test_fail_closed_malformed_inputs(self):
        good_obs = _render(EDITS)
        bad_edits = [
            None, [], "bad", {}, [None],
            [{"clip": 1, "start": 0}],
            [{"clip": 1, "start": 5, "end": 5}],
            [{"clip": 1, "start": 6, "end": 5}],
            [{"clip": -1, "start": 0, "end": 2}],
            [{"clip": True, "start": 0, "end": 2}],
            [{"clip": 1, "start": 0.0, "end": 2}],
            [{"clip": 1, "start": 0, "end": False}],
        ]
        for bad in bad_edits:
            res = grade_timeline(bad, good_obs)
            self.assertFalse(res["pass"], f"expected fail for edits={bad!r}")
            self.assertGreaterEqual(res["mismatches"], 1)

        for bad_obs in (None, "bad", {}, 123, tuple(good_obs)):
            res = grade_timeline(EDITS, bad_obs)
            self.assertFalse(res["pass"], f"expected fail for observed={bad_obs!r}")
            self.assertEqual(res["expectedFrames"], 16)
            self.assertEqual(res["actualFrames"], 0)

        for bad_frame in ([1, 0], (True, 0), (1, 0.0), (1, -1), (1,), (1, 0, 9), "bad"):
            obs = _render(EDITS)
            obs[0] = bad_frame
            res = grade_timeline(EDITS, obs)
            self.assertFalse(res["pass"], f"expected fail for frame={bad_frame!r}")
            self.assertEqual(res["details"][0]["reason"], "malformed frame")


if __name__ == "__main__":
    unittest.main()
