"""Unit tests for media/screen_roll.py (stdlib only)."""
import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from roll_preview import make_preview
from screen_roll import make_request, valid_reply
from selected_cut import StripInfo


def make_evidence(split=180, generation=1, delta=6):
    cut = split + 1
    strips = [
        StripInfo('Ridge', 'MOVIE', 1, False, 'ridge.mov', 1, 360, 1, cut, 0, 361 - cut, True, False, True),
        StripInfo('Afterglow', 'MOVIE', 2, False, 'afterglow.mov', 1, 360, cut, 361, cut - 1, 0, True, True, False),
        StripInfo('Bed', 'SOUND', 3, True, 'bed.wav', 1, 360, 1, 361, 0, 0, False, False, False),
    ]
    sources = {
        'original.blend': 'a' * 64,
        'ridge.mov': 'b' * 64,
        'afterglow.mov': 'c' * 64,
        'bed.wav': 'd' * 64,
    }
    return {'roll': make_preview(strips, generation, delta=delta), 'sources': sources}


def make_reply(req, **overrides):
    return {**req, 'status': 'previewed', 'revision': 0, 'visible': True, **overrides}


class ScreenRollTests(unittest.TestCase):
    def test_earlier_roll_binds_both_frames_and_history(self):
        for start in (126, 150, 240):
            evidence = make_evidence(start, 2, -6)
            req = make_request(evidence, original=180)
            self.assertEqual((req['before'], req['after']), (start, start-6))
            self.assertTrue(valid_reply(req, evidence, make_reply(req), original=180))
            self.assertFalse(valid_reply(req, evidence, make_reply(req, after=start+6), original=180))
        for start in (120, 125, 241):
            with self.assertRaises(ValueError):
                make_request(make_evidence(start, 2, -6))
        with self.assertRaises(ValueError):
            make_request(make_evidence(180, 2, -6), original=120)

    def test_correction_is_bound_to_the_previous_cut_and_the_current_generation(self):
        ev = make_evidence(150, generation=2)
        ordinary = make_request(ev)
        self.assertNotIn('original', ordinary)
        corrected = make_request(ev, original=180)
        reply = make_reply(corrected)
        self.assertTrue(valid_reply(corrected, ev, reply, original=180))
        self.assertNotEqual(ordinary['digest'], corrected['digest'])
        self.assertFalse(valid_reply(corrected, ev, reply))
        self.assertFalse(valid_reply(corrected, ev, reply, original=181))
        self.assertFalse(valid_reply(corrected, ev, dict(reply,original=181), original=180))
        self.assertFalse(valid_reply(corrected, ev, dict(reply,original=180.0), original=180))
        self.assertFalse(valid_reply(dict(corrected,original=181), ev, dict(reply,original=181), original=181))
        self.assertFalse(valid_reply(corrected, ev, {k:v for k,v in reply.items() if k!='original'}, original=180))
        for original in [119, 235, 150, True, 180.0, '180']:
            with self.assertRaises(ValueError):
                make_request(ev, original=original)
        with self.assertRaises(ValueError):
            make_request(make_evidence(150), original=180)

    def test_make_request_and_valid_reply(self):
        ev = make_evidence(180, generation=1)
        req1 = make_request(ev)
        req2 = make_request(json.loads(json.dumps(ev)))
        self.assertEqual(set(req1), {'nonce', 'digest', 'generation', 'before', 'after'})
        self.assertRegex(req1['nonce'], r'^[0-9a-f]{32}$')
        self.assertNotEqual(req1['nonce'], req2['nonce'])
        self.assertRegex(req1['digest'], r'^[0-9a-f]{64}$')
        self.assertEqual(req1['digest'], req2['digest'])
        self.assertEqual((req1['generation'], req1['before'], req1['after']), (1, 180, 186))
        self.assertIs(valid_reply(req1, ev, make_reply(req1)), True)

        # Boundary splits 120 and 234 succeed
        for split in (120, 234):
            ev_b = make_evidence(split, generation=2)
            req_b = make_request(ev_b)
            self.assertEqual((req_b['before'], req_b['after']), (split, split + 6))
            self.assertIs(valid_reply(req_b, ev_b, make_reply(req_b)), True)

    def test_make_request_refuses_invalid_evidence(self):
        base = make_evidence(180, generation=1)
        for bad in (
            None, [], {}, {'roll': base['roll']},
            {**base, 'extra': 1},
            make_evidence(119, 1),
            make_evidence(235, 1),
            {**base, 'sources': {**base['sources'], 'bed.wav': 'D' * 64}},
            {**base, 'sources': {**base['sources'], 'bed.wav': 'd' * 63}},
            {**base, 'sources': {k: v for k, v in base['sources'].items() if k != 'bed.wav'}},
            {**base, 'roll': {**base['roll'], 'delta': 5}},
            {**base, 'roll': {**base['roll'], 'outgoing': 'Other'}},
            {**base, 'roll': {**base['roll'], 'incoming': 'Other'}},
            {**base, 'roll': {**base['roll'], 'generation': True}},
            {**base, 'roll': {**base['roll'], 'new_cut': 186}},
        ):
            with self.assertRaises(ValueError):
                make_request(bad)

    def test_valid_reply_rejects_stale_aba_cancel_extras_and_type_traps(self):
        ev = make_evidence(180, generation=1)
        req = make_request(ev)
        rep = make_reply(req)

        # Stale evidence (generation bump, cut change, source hash change)
        self.assertIs(valid_reply(req, make_evidence(180, generation=2), rep), False)
        self.assertIs(valid_reply(req, make_evidence(150, generation=1), rep), False)
        ev_src = copy.deepcopy(ev)
        ev_src['sources']['ridge.mov'] = 'f' * 64
        self.assertIs(valid_reply(req, ev_src, rep), False)

        # Stale nonce/digest, revised UI (including restored-position ABA rev=2), cancel, extras, bool/float/int traps
        bad_replies = [
            make_reply(req, nonce='0' * 32),
            make_reply(req, nonce='ø' * 32),
            make_reply(req, digest='ø' * 64),
            make_reply(req, digest='0' * 64),
            make_reply(req, status='cancelled'),
            make_reply(req, visible=False),
            make_reply(req, revision=1),
            make_reply(req, revision=2),  # restored-position ABA
            make_reply(req, revision=False),
            make_reply(req, revision=0.0),
            make_reply(req, visible=1),
            make_reply(req, generation=True),
            make_reply(req, before=180.0),
            make_reply(req, after=186.0),
            {**rep, 'extra': True},
            {k: v for k, v in rep.items() if k != 'visible'},
            None, [], 'bad',
        ]
        for bad_rep in bad_replies:
            self.assertIs(valid_reply(req, ev, bad_rep), False)

        # Malformed or tampered request
        for bad_req in (
            {**req, 'extra': 1},
            {**req, 'nonce': req['nonce'].upper()},
            {**req, 'generation': True},
            {**req, 'before': 180.0},
            None,
        ):
            self.assertIs(valid_reply(bad_req, ev, rep), False)


if __name__ == '__main__':
    unittest.main()
