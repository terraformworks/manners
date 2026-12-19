"""Synthetic unit tests for media/trailer_proof.py (stdlib only, no Blender imports)."""
import copy
from itertools import permutations
import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from trailer_proof import check_trailer
from snapshot_json import read_snapshot


def _before():
    return {
        "Shot1": {"source": "clip1.mov", "channel": 1, "locked": False, "span": [1, 301], "offset": 0},
        "Shot2": {"source": "clip2.mov", "channel": 2, "locked": False, "span": [301, 601], "offset": 0},
        "Shot3": {"source": "clip3.mov", "channel": 3, "locked": False, "span": [601, 901], "offset": 0},
        "Shot4": {"source": "clip4.mov", "channel": 4, "locked": False, "span": [901, 1201], "offset": 0},
        "Shot5": {"source": "clip5.mov", "channel": 5, "locked": False, "span": [1201, 1501], "offset": 0},
        "Shot6": {"source": "clip6.mov", "channel": 6, "locked": False, "span": [1501, 1801], "offset": 0},
        "Bed": {"source": "bed.wav", "channel": 7, "locked": True, "span": [1, 1801], "offset": 0},
    }


def _after():
    return {
        "Shot1": {"source": "clip1.mov", "channel": 1, "locked": False, "span": [1, 151], "offset": 0},
        "Shot4": {"source": "clip4.mov", "channel": 4, "locked": False, "span": [151, 451], "offset": 30},
        "Shot3": {"source": "clip3.mov", "channel": 3, "locked": False, "span": [451, 721], "offset": 60},
        "Shot2": {"source": "clip2.mov", "channel": 2, "locked": False, "span": [721, 1081], "offset": 0},
        "Shot5": {"source": "clip5.mov", "channel": 5, "locked": False, "span": [1081, 1441], "offset": 0},
        "Shot6": {"source": "clip6.mov", "channel": 6, "locked": False, "span": [1441, 1801], "offset": 0},
        "Bed": {"source": "bed.wav", "channel": 7, "locked": True, "span": [1, 1801], "offset": 0},
    }


class TrailerProofTests(unittest.TestCase):
    def test_valid_trailer_edit(self):
        self.assertIs(check_trailer(_before(), _after()), True)

    def test_only_one_contiguous_shot_order_passes(self):
        before, after = _before(), _after()
        accepted = []
        for order in permutations(range(1, 7)):
            candidate = {"Bed": after["Bed"]}
            cursor = 1
            for clip in order:
                name = f"Shot{clip}"
                start, end = after[name]["span"]
                next_cut = cursor + (end - start)
                candidate[name] = {**after[name], "span": [cursor, next_cut]}
                cursor = next_cut
            self.assertEqual(cursor, 1801)
            if check_trailer(before, candidate):
                accepted.append(order)
        self.assertEqual(accepted, [(1, 4, 3, 2, 5, 6)])

    def test_duplicate_json_keys_cannot_hide_a_bad_strip_or_offset(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "snapshot.json"
            for snapshot in (_before(), _after()):
                clean = json.dumps(snapshot)
                path.write_text(clean, encoding="utf-8")
                self.assertEqual(read_snapshot(path), snapshot)
                for damaged in (
                    '{"Shot1":null,' + clean[1:],
                    clean.replace('"offset":', '"offset":99,"offset":', 1),
                    clean.replace('"locked":', r'"\u006cocked":true,"locked":', 1),
                ):
                    # Standard decoding silently returns the original valid state.
                    self.assertEqual(json.loads(damaged), snapshot)
                    path.write_text(damaged, encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "Duplicate key"):
                        read_snapshot(path)

    def test_stale_source_and_source_identity_failures(self):
        self.assertIs(check_trailer(_before(), _before()), False)
        self.assertIs(check_trailer(_after(), _after()), False)
        for mutate in (
            lambda d: d["Shot4"].update(source="clip1.mov"),
            lambda d: d["Shot4"].update(source="/tmp/clip4.mov"),
            lambda d: d["Shot2"].update(source="stale.mov"),
            lambda d: d["Bed"].update(source="other.wav"),
            lambda d: d["Bed"].update(source="/tmp/bed.wav"),
        ):
            bad = _after()
            mutate(bad)
            self.assertIs(check_trailer(_before(), bad), False)
        bad_before = _before()
        bad_before["Shot1"]["source"] = "stale.mov"
        self.assertIs(check_trailer(bad_before, _after()), False)

    def test_locked_bed_drift(self):
        for mutate in (
            lambda d: d["Bed"].update(locked=False),
            lambda d: d["Bed"].update(span=[2, 1801]),
            lambda d: d["Bed"].update(span=[1, 1800]),
            lambda d: d["Bed"].update(span=[1, 1802]),
            lambda d: d["Bed"].update(offset=1),
            lambda d: d["Bed"].update(channel=8),
        ):
            bad_after = _after()
            mutate(bad_after)
            self.assertIs(check_trailer(_before(), bad_after), False)
            bad_before = _before()
            mutate(bad_before)
            self.assertIs(check_trailer(bad_before, _after()), False)

    def test_gaps_and_overlaps(self):
        for strip, span in (
            ("Shot1", [1, 150]),
            ("Shot4", [152, 451]),
            ("Shot4", [150, 450]),
            ("Shot6", [1441, 1800]),
            ("Shot6", [1441, 1802]),
        ):
            bad = _after()
            bad[strip]["span"] = span
            self.assertIs(check_trailer(_before(), bad), False)
        bad_before = _before()
        bad_before["Shot2"]["span"] = [302, 601]
        self.assertIs(check_trailer(bad_before, _after()), False)

    def test_source_offset_failures(self):
        for strip, off in (("Shot4", 0), ("Shot4", 29), ("Shot4", 31), ("Shot3", 0), ("Shot3", 59), ("Shot1", 1)):
            bad = _after()
            bad[strip]["offset"] = off
            self.assertIs(check_trailer(_before(), bad), False)
        bad_before = _before()
        bad_before["Shot3"]["offset"] = 10
        self.assertIs(check_trailer(bad_before, _after()), False)

    def test_reaction_reveal_reversal(self):
        # Put reveal (Shot2, 360f) before reaction (Shot3, 270f) with contiguous 1800f span.
        reversed_after = _after()
        reversed_after["Shot2"]["span"] = [451, 811]
        reversed_after["Shot3"]["span"] = [811, 1081]
        self.assertIs(check_trailer(_before(), reversed_after), False)

        swapped_spans = _after()
        swapped_spans["Shot2"]["span"], swapped_spans["Shot3"]["span"] = (
            swapped_spans["Shot3"]["span"], swapped_spans["Shot2"]["span"],
        )
        self.assertIs(check_trailer(_before(), swapped_spans), False)

    def test_missing_and_extra_keys(self):
        for mutate in (
            lambda d: d.pop("Shot6"),
            lambda d: d.pop("Bed"),
            lambda d: d.update(Extra=copy.deepcopy(d["Shot1"])),
            lambda d: d.update(Reaction=d.pop("Shot3")),
            lambda d: d["Shot1"].pop("offset"),
            lambda d: d["Shot1"].pop("source"),
            lambda d: d["Shot1"].update(extra=1),
            lambda d: d["Bed"].update(extra=True),
        ):
            bad_after = _after()
            mutate(bad_after)
            self.assertIs(check_trailer(_before(), bad_after), False)
            bad_before = _before()
            mutate(bad_before)
            self.assertIs(check_trailer(bad_before, _after()), False)

    def test_channels_locks_and_strict_types(self):
        for bad_obj in (None, [], "bad", 42):
            self.assertIs(check_trailer(bad_obj, _after()), False)
            self.assertIs(check_trailer(_before(), bad_obj), False)
        for mutate in (
            lambda d: d["Shot4"].update(channel=2),
            lambda d: d["Shot1"].update(locked=True),
            lambda d: d["Shot1"].update(offset=False),
            lambda d: d["Shot4"].update(offset=30.0),
            lambda d: d["Shot4"].update(offset="30"),
            lambda d: d["Shot1"].update(span=[True, 151]),
            lambda d: d["Shot1"].update(span=[1.0, 151]),
            lambda d: d["Shot1"].update(span=(1, 151)),
            lambda d: d["Shot1"].update(span=[1, 151, 0]),
            lambda d: d["Shot1"].update(channel=True),
            lambda d: d["Shot1"].update(locked=0),
            lambda d: d["Bed"].update(locked=1),
            lambda d: d["Bed"].update(source=123),
        ):
            bad = _after()
            mutate(bad)
            self.assertIs(check_trailer(_before(), bad), False)


if __name__ == "__main__":
    unittest.main()
