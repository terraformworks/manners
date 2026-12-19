"""Synthetic unit tests for media/sequence_proof.py (stdlib only)."""
import copy, pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from sequence_proof import check_edit


def _snap(split):
    cut = split + 1
    return {
        "Ridge": {"span": [1, cut], "channel": 1, "locked": False, "source": "ridge.mov"},
        "Afterglow": {"span": [cut, 361], "channel": 2, "locked": False, "source": "afterglow.mov"},
        "Bed": {"span": [1, 361], "channel": 3, "locked": True, "source": "bed.wav"},
    }


class SequenceProofTests(unittest.TestCase):
    def test_original_and_requested_cut_are_graded_separately(self):
        self.assertTrue(check_edit(_snap(150), _snap(156), 156, original_split=150))
        self.assertFalse(check_edit(_snap(150), _snap(156), 156))
        self.assertFalse(check_edit(_snap(180), _snap(156), 156, original_split=150))
        self.assertFalse(check_edit(_snap(150), _snap(186), 156, original_split=150))
        for invalid in (True, 150.0, 0, 360):
            self.assertFalse(check_edit(_snap(150), _snap(156), 156, original_split=invalid))

    def test_valid_edits(self):
        self.assertTrue(check_edit(_snap(180), _snap(186), 186))
        self.assertTrue(check_edit(_snap(180), _snap(1), 1))
        self.assertTrue(check_edit(_snap(180), _snap(359), 359))

    def test_boundary_and_extent_failures(self):
        self.assertFalse(check_edit(_snap(181), _snap(186), 186))
        self.assertFalse(check_edit(_snap(180), _snap(180), 186))
        self.assertFalse(check_edit(_snap(180), _snap(185), 186))
        for strip, span in (("Ridge", [1, 186]), ("Afterglow", [187, 360]), ("Bed", [2, 361])):
            bad = _snap(186)
            bad[strip]["span"] = span
            self.assertFalse(check_edit(_snap(180), bad, 186))

    def test_strip_sound_channel_and_membership_failures(self):
        mutations = [
            lambda d: d["Bed"].update(locked=False),
            lambda d: d["Bed"].update(channel=4),
            lambda d: d["Bed"].update(source="other.wav"),
            lambda d: d["Ridge"].update(channel=2),
            lambda d: d["Ridge"].update(locked=True),
            lambda d: d["Afterglow"].update(source="ridge.mov"),
            lambda d: d.update(Extra=copy.deepcopy(d["Ridge"])),
            lambda d: d.pop("Bed"),
            lambda d: d["Ridge"].update(extra=1),
            lambda d: d["Ridge"].pop("source"),
        ]
        for mutate in mutations:
            bad = _snap(186)
            mutate(bad)
            self.assertFalse(check_edit(_snap(180), bad, 186))

    def test_malformed_and_wrong_types(self):
        b, a = _snap(180), _snap(186)
        for bad_split in (0, 360, -1, True, 186.0, "186", None):
            self.assertFalse(check_edit(b, a, bad_split))
        for bad_obj in (None, [], "bad", 42):
            self.assertFalse(check_edit(bad_obj, a, 186))
            self.assertFalse(check_edit(b, bad_obj, 186))
        type_traps = [
            lambda d: d["Ridge"].update(span=[True, 187]),
            lambda d: d["Ridge"].update(span=[1.0, 187]),
            lambda d: d["Ridge"].update(span=(1, 187)),
            lambda d: d["Ridge"].update(channel=True),
            lambda d: d["Ridge"].update(locked=0),
            lambda d: d["Bed"].update(locked=1),
            lambda d: d["Bed"].update(source=123),
        ]
        for mutate in type_traps:
            bad = _snap(186)
            mutate(bad)
            self.assertFalse(check_edit(b, bad, 186))


if __name__ == "__main__":
    unittest.main()
