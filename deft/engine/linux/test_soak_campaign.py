"""Parent orchestration with synthetic clocks, no subprocesses or native cases."""
import json
import math
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import soak_campaign
import soak_run
from soak_campaign import build_spec, run_campaign

START = 1_700_000_000
MONO = 500


class CampaignSpecTests(unittest.TestCase):
    def test_exact_manifests(self):
        for mode, target, delay in (('smoke', 22, 16), ('five-hours', 18000, 9000)):
            with self.subTest(mode=mode):
                deadline = START + target + 60
                anchor = dict(id='anchor', revision='r1', released=START, deadline=deadline)
                delayed = dict(id='delayed', revision='r1', released=START + delay, deadline=deadline)
                revised = dict(anchor, revision='r2', released=START + target)
                self.assertEqual(build_spec(START, mode), dict(
                    version=1, mode=mode, startEpoch=START, targetSeconds=target, stages=[
                        dict(name='expiry', leaseUntil=START + 8, schedule=[anchor, delayed]),
                        dict(name='resume', leaseUntil=deadline, schedule=[anchor, delayed]),
                        dict(name='revision', leaseUntil=deadline, schedule=[revised, delayed]),
                    ]))

    def test_no_custom_duration(self):
        with self.assertRaises(ValueError):
            build_spec(START, '30s')


class CampaignTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name).resolve() / 'campaign'
        self.wall, self.mono = START, MONO
        self.calls, self.waits = [], []

    def advance(self, seconds):
        self.wall += seconds
        self.mono += seconds

    def poll(self, seconds):
        self.assertGreater(seconds, 0)
        self.assertLessEqual(seconds, 1)
        self.waits.append(seconds)
        self.advance(seconds)

    def launch(self, stage, root, timeout):
        self.assertEqual(root, self.out)
        self.assertGreater(timeout, 0)
        self.assertLessEqual(timeout, 22 + 65 - (self.mono - MONO))
        self.calls.append(stage['name'])
        index = len(self.calls) - 1
        wall, mono = self.wall, self.mono
        result = soak_run.run(root / 'job', stage['schedule'], lease_until=stage['leaseUntil'],
                               now=lambda: self.wall, sleep=self.advance,
                               run_case=lambda path, dual: self.advance(1),
                               stopped=lambda: (root / 'STOP').exists())
        return dict(name=stage['name'], pid=101 + index, exitCode=0, result=result,
                    startedEpoch=wall, endedEpoch=self.wall, startedMono=mono, endedMono=self.mono,
                    peakRssKiB=(100, 300, 200)[index])

    def campaign(self, launch=None, sleep=None):
        return run_campaign(self.out, launch=launch or self.launch, epoch=lambda: self.wall,
                            monotonic=lambda: self.mono, sleep=sleep or self.poll)

    def test_restart_and_late_revision_preserve_delayed_proof(self):
        summary = self.campaign()
        self.assertEqual(summary['status'], 'complete')
        self.assertEqual(self.out.stat().st_mode & 0o777, 0o700)
        self.assertEqual(json.loads((self.out / 'manifest.json').read_text()), build_spec(START, 'smoke'))
        self.assertEqual(json.loads((self.out / 'result.json').read_text()), summary)
        self.assertEqual(self.calls, ['expiry', 'resume', 'revision'])
        phases = summary['phases']
        self.assertEqual([p['pid'] for p in phases], [101, 102, 103])
        self.assertLess(phases[0]['endedEpoch'], START + 16)
        self.assertEqual([p['result']['status'] for p in phases], ['expired', 'complete', 'complete'])
        self.assertEqual([p['result']['proofs'] for p in phases], [
            {'anchor': 'r1'}, {'anchor': 'r1', 'delayed': 'r1'}, {'anchor': 'r2', 'delayed': 'r1'}])
        self.assertEqual([p['result']['dispatches'] for p in phases], [1, 1, 1])
        self.assertEqual(summary['dispatches'], 3)
        self.assertEqual(summary['peakChildRssKiB'], 300)
        self.assertGreater(summary['waitedSeconds'], 0)
        self.assertTrue(self.waits)
        self.assertTrue(summary['missingCoverage'])
        self.assertEqual(summary['elapsedSeconds'], self.mono - MONO)
        self.assertGreater(summary['elapsedSeconds'], 22)  # Includes the final one-second case.

    def check_clock_jump(self, wall, mono):
        def jump(seconds):
            self.poll(seconds)
            if len(self.waits) == 1:
                self.wall += wall
                self.mono += mono

        result = self.campaign(sleep=jump)
        self.assertEqual(result['status'], 'complete')
        revision = result['phases'][2]
        self.assertGreaterEqual(revision['startedMono'] - MONO, 22)
        self.assertGreaterEqual(revision['startedEpoch'] - START, 22)
        self.assertEqual(result['elapsedSeconds'], self.mono - MONO)

    def test_epoch_alone_cannot_release_revision(self):
        self.check_clock_jump(wall=5, mono=0)

    def test_monotonic_alone_cannot_release_revision(self):
        self.check_clock_jump(wall=0, mono=5)

    def test_stop_during_parent_wait_prevents_revision(self):
        def stop(seconds):
            self.poll(seconds)
            (self.out / 'STOP').touch()

        result = self.campaign(sleep=stop)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(self.calls, ['expiry', 'resume'])
        self.assertEqual(len(self.waits), 1)
        self.assertEqual(result['elapsedSeconds'], self.mono - MONO)

    def test_missing_expiry_fails_without_restart(self):
        def invalid(stage, root, timeout):
            phase = self.launch(stage, root, timeout)
            phase['result']['status'] = 'complete'
            (root / 'job' / 'result.json').write_text(json.dumps(phase['result']))
            return phase

        self.assertEqual(self.campaign(launch=invalid)['status'], 'failed')
        self.assertEqual(self.calls, ['expiry'])

    def test_reused_pid_cannot_prove_restart(self):
        def reused(stage, root, timeout):
            return dict(self.launch(stage, root, timeout), pid=101)

        self.assertEqual(self.campaign(launch=reused)['status'], 'failed')

    def test_existing_output_is_never_reused(self):
        self.out.mkdir(mode=0o700)
        with self.assertRaises((ValueError, FileExistsError)):
            self.campaign()
        self.assertEqual(self.calls, [])
        self.assertEqual(list(self.out.iterdir()), [])


class CampaignCleanupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.stage = build_spec(START, 'smoke')['stages'][0]
        self.events = []
        self.install = self.mock(signal, 'signal')
        self.killpg = self.mock(soak_campaign.os, 'killpg')
        self.killpg.side_effect = lambda pid, sig: self.events.append((pid, sig))
        self.child = self.mock(subprocess, 'Popen').return_value
        self.child.__enter__.return_value = self.child
        self.child.pid = 1234
        self.child.returncode = self.child.poll.return_value = None

    def mock(self, module, name):
        replacement = patch.object(module, name)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def deliver_term(self, *args, **kwargs):
        handlers = [handler for (sig, handler), _ in self.install.call_args_list if sig == signal.SIGTERM]
        self.assertTrue(handlers and callable(handlers[-1]), 'No active SIGTERM handler')
        handlers[-1](signal.SIGTERM, None)
        self.fail('SIGTERM did not unwind the active call')

    def interrupt_worker_wait(self, interrupt, stubborn=False):
        def wait(timeout=None):
            if not self.events:
                interrupt()
                self.fail('Expected interruption')
            if self.events[-1] == (self.child.pid, signal.SIGTERM):
                self.assertTrue(math.isfinite(timeout) and timeout > 0)
                self.events.append('grace')
                if stubborn:
                    raise subprocess.TimeoutExpired('worker', timeout)
            self.events.append('reaped')
            self.child.returncode = self.child.poll.return_value = -1
            return -1

        def communicate(input=None, timeout=None):
            wait(timeout)
            return b'', None

        self.child.wait.side_effect = wait
        self.child.communicate.side_effect = communicate

    def test_timeout_allows_worker_cleanup_before_forced_kill(self):
        def expire():
            raise subprocess.TimeoutExpired('worker', 5)

        for stubborn in (False, True):
            with self.subTest(stubborn=stubborn):
                self.events.clear()
                self.child.returncode = self.child.poll.return_value = None
                self.interrupt_worker_wait(expire, stubborn)
                with self.assertRaises(subprocess.TimeoutExpired):
                    soak_campaign._launch(self.stage, self.root, 5)
                expected = [(1234, signal.SIGTERM), 'grace']
                if stubborn:
                    expected.append((1234, signal.SIGKILL))
                self.assertEqual(self.events, expected + ['reaped'])

    def test_cli_sigterm_unwinds_launch_and_reaps_worker(self):
        self.interrupt_worker_wait(self.deliver_term)
        argv = ['soak_campaign.py', str(self.root / 'out'), '--smoke']
        with patch.object(sys, 'argv', argv), patch.object(soak_campaign.os, 'umask'):
            with self.assertRaises(SystemExit):
                soak_campaign.main()
        self.assertEqual(self.events, [(1234, signal.SIGTERM), 'grace', 'reaped'])

    def test_worker_sigterm_reaches_nested_exam_cleanup(self):
        def run(*args, **kwargs):
            soak_run.endurance.run_case(self.root / 'case', dual=False)

        def wait(timeout=None):
            if not self.events:
                self.deliver_term()
            self.events.append('reaped')
            return -1

        self.child.wait.side_effect = wait
        argv = ['-c', str(self.root), json.dumps(self.stage)]
        with patch.object(sys, 'argv', argv), patch.object(soak_run, 'run', side_effect=run):
            with self.assertRaises(SystemExit):
                soak_campaign._worker()
        self.assertEqual(self.events, [(1234, signal.SIGKILL), 'reaped'])


if __name__ == '__main__':
    unittest.main()
