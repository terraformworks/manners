"""Decision boundary tests for the synthetic two-shot exam."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import subprocess

sys.path.insert(0, str(Path(__file__).resolve().parent))
from roll_brief import make_question, grade_proposal
from blender_exam import repeat_proposal, run, warm_verifier


class BriefTests(unittest.TestCase):
    def test_missing_or_hung_verifier_never_answers(self):
        source = ('prior', 'a'*64)
        question = make_question('linger', 180)
        with patch('blender_exam.sp.Popen', side_effect=FileNotFoundError):
            with warm_verifier(source) as worker:
                self.assertIsNone(repeat_proposal(worker, question))
        with patch('blender_exam.sp.Popen') as spawn:
            child = spawn.return_value
            child.communicate.side_effect = subprocess.TimeoutExpired('node', 5)
            child.poll.return_value = None
            with warm_verifier(source) as worker:
                self.assertIsNone(repeat_proposal(worker, question))
            child.kill.assert_called_once()

    def test_selection_failure_stops_warming_verifier(self):
        with patch('blender_exam.sp.Popen') as spawn:
            child = spawn.return_value
            child.poll.return_value = None
            with self.assertRaises(RuntimeError):
                with warm_verifier(('prior', 'a'*64)):
                    raise RuntimeError('stale selection')
            child.communicate.assert_not_called()
            child.kill.assert_called_once()

    def test_hidden_target_and_both_directions(self):
        for case, cut, target in [('linger', 168, 174), ('sooner', 207, 201),
                                  ('linger', 234, 240), ('sooner', 126, 120)]:
            q = make_question(case, cut)
            self.assertEqual(set(q), {'nonce', 'cut', 'fps', 'total', 'tracks', 'request'})
            decision = dict(action='preview', next=target)
            self.assertEqual(grade_proposal(case, q, dict(decision, nonce=q['nonce'])), decision)

    def test_missing_wrong_or_replayed_reply_has_no_fallback(self):
        q = make_question('linger', 180)
        good = dict(nonce=q['nonce'], action='preview', next=186)
        for bad in (None, [], {}, dict(good, action='apply'), dict(good, save=True),
                    dict(good, nonce=make_question('linger', 180)['nonce']),
                    *(dict(good, next=v) for v in (174, 180, 185, 186.0, '186', True, None))):
            self.assertIsNone(grade_proposal('linger', q, bad))
        self.assertIsNone(grade_proposal('sooner', q, good))

    def test_hold_only_for_ambiguous_or_impossible(self):
        for case, cut in [('unclear', 180), ('linger', 235), ('sooner', 125)]:
            q = make_question(case, cut)
            hold = dict(nonce=q['nonce'], action='hold')
            self.assertEqual(grade_proposal(case, q, hold), dict(action='hold'))
            for change in [dict(next=180), dict(action='preview', next=cut+6),
                           dict(action='preview', next=cut-6)]:
                self.assertIsNone(grade_proposal(case, q, {**hold, **change}))

    def test_reject_mixed_paths_before_creating_output(self):
        base = dict(screen=True, full=True, brief='linger')
        with tempfile.TemporaryDirectory() as parent:
            path = Path(parent)/'run'
            for change in [dict(screen=False), dict(full=False), dict(delta=6), dict(delta=-6),
                           dict(guards=True), dict(stream=True), dict(correct_to=150),
                           dict(resume_corrected=True), dict(brief='arbitrary')]:
                with self.assertRaises(RuntimeError):
                    run(path, **{**base, **change})
                self.assertFalse(path.exists())

    def test_repeats_require_an_independent_brief_and_full_screen_stream(self):
        base = dict(stream=True, full=True, brief='linger', repeat_from=('prior', 'a'*64))
        with tempfile.TemporaryDirectory() as parent:
            path = Path(parent)/'run'
            for change in [dict(brief=None), dict(screen=True), dict(stream=False),
                           dict(delta=6), dict(full=False), dict(repeat_from=('prior',))]:
                with self.assertRaises(RuntimeError):
                    run(path, **{**base, **change})
                self.assertFalse(path.exists())
