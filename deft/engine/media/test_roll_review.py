"""Synthetic stdlib unit tests for media/roll_review.py."""
import copy
import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from roll_review import verified_summary


def _snap(split):
    cut = split + 1
    return {
        'Ridge': {'span': [1, cut], 'channel': 1, 'locked': False, 'source': 'ridge.mov'},
        'Afterglow': {'span': [cut, 361], 'channel': 2, 'locked': False, 'source': 'afterglow.mov'},
        'Bed': {'span': [1, 361], 'channel': 3, 'locked': True, 'source': 'bed.wav'},
    }


def _report(before=180, delta=6, *, corrected_from=None):
    after = before + delta
    gen = 2 if corrected_from is not None else 1
    rep = {
        'originalPreserved': True,
        'sequenceVerified': True,
        'wrongCutRejected': True,
        'previewReadOnly': True,
        'editDispatched': True,
        'generation': gen,
        'delta': delta,
        'control': {'split': before, 'frames': {}},
        'check': {'split': after, 'frames': {}},
        'screen': {
            'matched': True,
            'packetSha256': 'a' * 64,
            'frame': min(before, after),
            'currentCut': before,
            'proposedCut': after,
            'waitMs': 12.5,
        },
        'decode': {'pass': True, 'frames': 360, 'split': after, 'errors': []},
        'timeline': {'pass': True, 'expectedFrames': 360, 'actualFrames': 360, 'mismatches': 0, 'details': []},
        'frozenControl': {
            'pass': False,
            'expectedFrames': 360,
            'actualFrames': 360,
            'mismatches': 1,
            'details': [{'frame': 72, 'expected': (1, 72), 'observed': (1, 71), 'reason': 'wrong source frame'}],
        },
    }
    if corrected_from is not None:
        rep['correctedPreserved'] = True
        rep['correction'] = {
            'original': corrected_from,
            'supersededTarget': corrected_from + delta,
            'corrected': before,
            'proposed': after,
            'generation': gen,
            'source': 'corrected.blend',
            'rearmed': True,
            'originalSha256': 'b' * 64,
            'correctedSha256': 'c' * 64,
            'elapsedMs': 50.0,
        }
    return rep


class RollReviewTests(unittest.TestCase):
    def test_valid_plus_and_minus_six_and_json_roundtrip(self):
        rep = _report(180, 6)
        out = verified_summary(rep, None, _snap(180), _snap(186))
        self.assertEqual(out, {
            'before': 180, 'after': 186, 'delta': 6, 'frames': 360,
            'originalPreserved': True, 'correctedPreserved': False,
        })
        rep_neg = json.loads(json.dumps(_report(150, -6)))
        out_neg = verified_summary(rep_neg, _snap(150), _snap(150), _snap(144))
        self.assertEqual(out_neg, {
            'before': 150, 'after': 144, 'delta': -6, 'frames': 360,
            'originalPreserved': True, 'correctedPreserved': False,
        })

    def test_valid_corrected_rearmed_roll(self):
        rep = _report(168, -6, corrected_from=180)
        out = verified_summary(rep, _snap(180), _snap(168), _snap(162))
        self.assertEqual(out, {
            'before': 168, 'after': 162, 'delta': -6, 'frames': 360,
            'originalPreserved': True, 'correctedPreserved': True,
        })

    def test_rejects_export_frozen_screen_and_preservation_failures(self):
        base = _report(180, 6)
        mutations = [
            lambda r: r.update(status='held'),
            lambda r: r.update(status='failed'),
            lambda r: r.update(correctedPreserved=0),
            lambda r: r.update(originalPreserved=False),
            lambda r: r.update(delta=12),
            lambda r: r['decode'].update(split=180),
            lambda r: r['decode'].update(frames=359),
            lambda r: r['timeline'].update(mismatches=1),
            lambda r: r['timeline'].update(expectedFrames=359),
            lambda r: r['frozenControl'].update(pass_=True),
            lambda r: r['frozenControl'].update({'pass': True}),
            lambda r: r['frozenControl'].update(mismatches=0),
            lambda r: r['frozenControl']['details'][0].update(frame=73),
            lambda r: r['frozenControl']['details'][0].update(expected=(1, 82)),
            lambda r: r['frozenControl']['details'][0].update(expected=(True, 72)),
            lambda r: r['frozenControl']['details'][0].update(reason='missing frame'),
            lambda r: r['frozenControl']['details'][0].update(observed=(2, 71)),
            lambda r: r['screen'].update(matched=False),
            lambda r: r['screen'].update(frame=186),
            lambda r: r['screen'].update(currentCut=179),
            lambda r: r['screen'].update(proposedCut=185),
            lambda r: r.pop('timeline'),
        ]
        for mutate in mutations:
            with self.subTest(line=mutate.__code__.co_firstlineno):
                bad = copy.deepcopy(base)
                mutate(bad)
                self.assertIsNone(verified_summary(bad, None, _snap(180), _snap(186)))

    def test_rejects_correction_rearm_hash_and_live_snapshot_mismatches(self):
        base = _report(168, 6, corrected_from=180)
        for mutate in (
            lambda r: r['correction'].update(rearmed=False),
            lambda r: r.update(correctedPreserved=False),
            lambda r: r['correction'].update(correctedSha256=r['correction']['originalSha256']),
            lambda r: r['correction'].update(supersededTarget=180),
            lambda r: r['correction'].update(generation=1),
        ):
            bad = copy.deepcopy(base)
            mutate(bad)
            self.assertIsNone(verified_summary(bad, _snap(180), _snap(168), _snap(174)))

        self.assertIsNone(verified_summary(base, _snap(174), _snap(168), _snap(174)))
        self.assertIsNone(verified_summary(base, None, _snap(168), _snap(174)))
        self.assertIsNone(verified_summary(base, _snap(180), _snap(168), _snap(168)))
        self.assertIsNone(verified_summary({'status': 'ok'}, None, _snap(180), _snap(186)))


if __name__ == '__main__':
    unittest.main()
