"""Synthetic unit tests for linux/soak_run.py using fake clock, sleep and run_case."""
import json
import os
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from soak_run import run
from soak_store import SoakStore

METRICS_KEYS = {
    'verified', 'failed', 'unfinished',
    'activeSeconds', 'idleSeconds', 'elapsedSeconds', 'peakRssKiB',
}
T0 = 1_700_000_000


class SimulatedCrash(BaseException):
    """Uncaught crash simulating abrupt worker death between begin() and finish()."""


class FakeClock:
    def __init__(self, start=T0, *, on_sleep=None):
        self.t = start
        self.sleeps = []
        self._on_sleep = on_sleep

    def now(self):
        return self.t

    def advance(self, seconds):
        self.t += seconds

    def sleep(self, seconds):
        if seconds < 0:
            raise AssertionError(f'Negative sleep requested: {seconds}')
        self.sleeps.append(seconds)
        self.t += seconds
        if self._on_sleep is not None:
            self._on_sleep(self, seconds)


def _row(slot_id, revision, released, deadline):
    return {'id': slot_id, 'revision': revision, 'released': released, 'deadline': deadline}


class SoakRunTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _assert_artifacts(self, output, result):
        self.assertTrue((output / 'state.sqlite').is_file())
        self.assertTrue((output / 'result.json').is_file())
        self.assertTrue((output / 'audit.jsonl').is_file())
        self.assertEqual(os.stat(output).st_mode & 0o077, 0)

        saved = json.loads((output / 'result.json').read_text(encoding='utf-8'))
        self.assertEqual(saved['status'], result['status'])
        self.assertEqual(saved['proofs'], result['proofs'])
        self.assertEqual(saved['metrics'], result['metrics'])

        metrics = result['metrics']
        self.assertEqual(set(metrics), METRICS_KEYS)
        self.assertEqual(metrics['elapsedSeconds'], metrics['activeSeconds'] + metrics['idleSeconds'])
        peak = metrics['peakRssKiB']
        self.assertTrue(peak is None or (type(peak) is int and peak >= 0))

        lines = (output / 'audit.jsonl').read_text(encoding='utf-8').splitlines()
        self.assertGreater(len(lines), 0)
        for line in lines:
            self.assertIsInstance(json.loads(line), dict)
        return len(lines)

    def _make_runner(self, output, clock, *, duration=3, fail_on=None, crash_on=None):
        calls = []
        seen_dirs = set()

        def fake_run_case(out, dual=False):
            self.assertIs(dual, False)
            out_path = pathlib.Path(out).resolve()
            self.assertTrue(out_path.is_relative_to(output.resolve()))
            self.assertNotEqual(out_path, output.resolve())
            self.assertNotIn(out_path, seen_dirs)
            seen_dirs.add(out_path)
            idx = len(calls)
            calls.append({'index': idx, 'out': out_path, 'started': int(clock.now())})
            if crash_on is not None and idx in crash_on:
                clock.advance(duration)
                raise SimulatedCrash('simulated hard crash')
            clock.advance(duration)
            if fail_on is not None and idx in fail_on:
                raise RuntimeError('simulated native verification failure')
            return [12.5]

        return calls, fake_run_case

    def test_delayed_release_measures_idle_wait_and_restart_runs_zero_new_cases(self):
        output = self.base / 'delayed'
        clock = FakeClock(T0)
        schedule = [
            _row('slot-a', 'r1', T0, T0 + 60),
            _row('slot-b', 'r1', T0 + 15, T0 + 60),
        ]
        calls, run_case = self._make_runner(output, clock, duration=3)

        res1 = run(
            output, schedule, lease_until=T0 + 60,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res1['status'], 'complete')
        self.assertEqual(res1['proofs'], {'slot-a': 'r1', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]['started'], T0)
        self.assertGreaterEqual(calls[1]['started'], T0 + 15)
        self.assertGreaterEqual(sum(clock.sleeps), 12)
        self.assertEqual(res1['metrics']['verified'], 2)
        self.assertEqual(res1['metrics']['failed'], 0)
        self.assertEqual(res1['metrics']['unfinished'], 0)
        self.assertEqual(res1['metrics']['activeSeconds'], 6)
        self.assertEqual(res1['metrics']['idleSeconds'], 12)
        self.assertEqual(res1['metrics']['elapsedSeconds'], 18)
        audit_lines_1 = self._assert_artifacts(output, res1)

        # Restart on completed state must not execute any native case again.
        clock.advance(5)
        res2 = run(
            output, schedule, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res2['status'], 'complete')
        self.assertEqual(res2['proofs'], {'slot-a': 'r1', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 2)
        self.assertEqual(res2['metrics']['verified'], 2)
        self.assertEqual(res2['metrics']['failed'], 0)
        self.assertEqual(res2['metrics']['unfinished'], 0)
        self.assertEqual(res2['metrics']['elapsedSeconds'], 23)
        self.assertEqual(res2['metrics']['activeSeconds'], 6)
        self.assertEqual(res2['metrics']['idleSeconds'], 17)
        audit_lines_2 = self._assert_artifacts(output, res2)
        self.assertGreaterEqual(audit_lines_2, audit_lines_1)

    def test_durable_interrupted_claim_and_failed_attempt_never_retry(self):
        # Case A: pre-existing durable interrupted attempt (begin without finish).
        out_seeded = self.base / 'interrupted-seeded'
        out_seeded.mkdir(mode=0o700)
        schedule = [_row('slot-a', 'r1', T0, T0 + 60)]
        store = SoakStore(out_seeded / 'state.sqlite', schedule)
        try:
            self.assertIs(store.begin('slot-a', 'r1', now=T0), True)
        finally:
            store.close()

        clock = FakeClock(T0 + 5)
        calls, run_case = self._make_runner(out_seeded, clock)
        res = run(
            out_seeded, schedule, lease_until=T0 + 60,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res['status'], 'blocked')
        self.assertEqual(res['proofs'], {})
        self.assertEqual(len(calls), 0)
        self.assertEqual(res['metrics']['unfinished'], 1)
        self.assertEqual(res['metrics']['verified'], 0)
        self.assertEqual(res['metrics']['failed'], 0)
        self.assertEqual(res['metrics']['elapsedSeconds'], 5)
        self.assertEqual(res['metrics']['activeSeconds'], 5)
        self.assertEqual(res['metrics']['idleSeconds'], 0)
        self._assert_artifacts(out_seeded, res)

        # Case B: hard crash inside run_case leaves durable claim; restart is blocked.
        out_crash = self.base / 'interrupted-crash'
        clock_b = FakeClock(T0)
        calls_b, crash_case = self._make_runner(out_crash, clock_b, duration=2, crash_on={0})
        with self.assertRaises(SimulatedCrash):
            run(
                out_crash, schedule, lease_until=T0 + 60,
                now=clock_b.now, sleep=clock_b.sleep, run_case=crash_case,
            )
        self.assertEqual(len(calls_b), 1)
        store_b = SoakStore(out_crash / 'state.sqlite', schedule)
        try:
            attempts_b = store_b.attempts()
            self.assertEqual(len(attempts_b), 1)
            self.assertIsNone(attempts_b[0]['finished'])
            self.assertIsNone(attempts_b[0]['verified'])
        finally:
            store_b.close()

        res_b = run(
            out_crash, schedule, lease_until=T0 + 60,
            now=clock_b.now, sleep=clock_b.sleep, run_case=crash_case,
        )
        self.assertEqual(res_b['status'], 'blocked')
        self.assertEqual(res_b['proofs'], {})
        self.assertEqual(len(calls_b), 1)
        self.assertEqual(res_b['metrics']['unfinished'], 1)
        self.assertEqual(res_b['metrics']['elapsedSeconds'], 2)
        self.assertEqual(res_b['metrics']['activeSeconds'], 2)
        self.assertEqual(res_b['metrics']['idleSeconds'], 0)
        self._assert_artifacts(out_crash, res_b)

        # Case C: failed run_case records failed attempt; restart is blocked with no retry.
        out_fail = self.base / 'failed-no-retry'
        clock_c = FakeClock(T0)
        calls_c, fail_case = self._make_runner(out_fail, clock_c, duration=2, fail_on={0})
        res_c1 = run(
            out_fail, schedule, lease_until=T0 + 60,
            now=clock_c.now, sleep=clock_c.sleep, run_case=fail_case,
        )
        self.assertNotEqual(res_c1['status'], 'complete')
        self.assertEqual(res_c1['proofs'], {})
        self.assertEqual(len(calls_c), 1)
        self.assertEqual(res_c1['metrics']['failed'], 1)
        self.assertEqual(res_c1['metrics']['verified'], 0)
        self.assertEqual(res_c1['metrics']['unfinished'], 0)
        self.assertEqual(res_c1['metrics']['elapsedSeconds'], 2)
        self.assertEqual(res_c1['metrics']['activeSeconds'], 2)
        self.assertEqual(res_c1['metrics']['idleSeconds'], 0)
        self._assert_artifacts(out_fail, res_c1)

        clock_c.advance(4)
        res_c2 = run(
            out_fail, schedule, lease_until=T0 + 60,
            now=clock_c.now, sleep=clock_c.sleep, run_case=fail_case,
        )
        self.assertEqual(res_c2['status'], 'blocked')
        self.assertEqual(res_c2['proofs'], {})
        self.assertEqual(len(calls_c), 1)
        self.assertEqual(res_c2['metrics']['failed'], 1)
        self.assertEqual(res_c2['metrics']['verified'], 0)
        self.assertEqual(res_c2['metrics']['unfinished'], 0)
        self.assertEqual(res_c2['metrics']['elapsedSeconds'], 6)
        self.assertEqual(res_c2['metrics']['activeSeconds'], 2)
        self.assertEqual(res_c2['metrics']['idleSeconds'], 4)
        self._assert_artifacts(out_fail, res_c2)

    def test_stop_file_during_wait_and_stopped_callable_halt_before_dispatch(self):
        output = self.base / 'stop-wait'
        schedule = [
            _row('slot-a', 'r1', T0, T0 + 60),
            _row('slot-b', 'r1', T0 + 15, T0 + 60),
        ]

        def drop_stop(_clk, _secs):
            (output / 'STOP').write_text('stop\n', encoding='utf-8')

        clock = FakeClock(T0, on_sleep=drop_stop)
        calls, run_case = self._make_runner(output, clock, duration=3)
        res1 = run(
            output, schedule, lease_until=T0 + 60,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res1['status'], 'stopped')
        self.assertEqual(res1['proofs'], {'slot-a': 'r1'})
        self.assertEqual(len(calls), 1)
        self._assert_artifacts(output, res1)

        # Removing STOP and restarting completes only the remaining unproved slot.
        (output / 'STOP').unlink()
        clock._on_sleep = None
        res2 = run(
            output, schedule, lease_until=T0 + 60,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res2['status'], 'complete')
        self.assertEqual(res2['proofs'], {'slot-a': 'r1', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 2)
        self.assertEqual(res2['metrics']['verified'], 2)
        self.assertEqual(res2['metrics']['failed'], 0)
        self.assertEqual(res2['metrics']['unfinished'], 0)
        self.assertEqual(res2['metrics']['elapsedSeconds'], 18)
        self.assertEqual(res2['metrics']['activeSeconds'], 6)
        self.assertEqual(res2['metrics']['idleSeconds'], 12)
        self._assert_artifacts(output, res2)

        # stopped() callable returning True immediately prevents any dispatch.
        out_cb = self.base / 'stop-callable'
        clock_cb = FakeClock(T0)
        calls_cb, run_case_cb = self._make_runner(out_cb, clock_cb)
        res_cb = run(
            out_cb, schedule, lease_until=T0 + 60,
            now=clock_cb.now, sleep=clock_cb.sleep, run_case=run_case_cb,
            stopped=lambda: True,
        )
        self.assertEqual(res_cb['status'], 'stopped')
        self.assertEqual(res_cb['proofs'], {})
        self.assertEqual(len(calls_cb), 0)
        self._assert_artifacts(out_cb, res_cb)

    def test_lease_expires_while_waiting_never_dispatches_later_slot(self):
        output = self.base / 'lease-expire'
        clock = FakeClock(T0)
        schedule = [
            _row('slot-a', 'r1', T0, T0 + 100),
            _row('slot-b', 'r1', T0 + 25, T0 + 100),
        ]
        calls, run_case = self._make_runner(output, clock, duration=3)

        res = run(
            output, schedule, lease_until=T0 + 15,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res['status'], 'expired')
        self.assertEqual(res['proofs'], {'slot-a': 'r1'})
        self.assertEqual(len(calls), 1)
        self.assertEqual(int(clock.now()), T0 + 15)
        self.assertGreaterEqual(sum(clock.sleeps), 12)
        self.assertEqual(res['metrics']['verified'], 1)
        self.assertEqual(res['metrics']['activeSeconds'], 3)
        self.assertEqual(res['metrics']['idleSeconds'], 12)
        self._assert_artifacts(output, res)

    def test_stale_revision_preserves_unrelated_proof_and_audit_history(self):
        output = self.base / 'stale-rev'
        # Use a fractional float clock to verify int(now()) truncation across runs.
        clock = FakeClock(T0 + 0.25)
        sched_v1 = [
            _row('slot-a', 'r1', T0, T0 + 120),
            _row('slot-b', 'r1', T0, T0 + 120),
        ]
        calls, run_case = self._make_runner(output, clock, duration=2)

        res1 = run(
            output, sched_v1, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res1['status'], 'complete')
        self.assertEqual(res1['proofs'], {'slot-a': 'r1', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 2)
        self.assertEqual(res1['metrics']['elapsedSeconds'], 4)
        self.assertEqual(res1['metrics']['activeSeconds'], 4)
        self.assertEqual(res1['metrics']['idleSeconds'], 0)

        # Bump only slot-b to r2; slot-a:r1 stays proved and must not re-run.
        clock.advance(5)
        sched_v2 = [
            _row('slot-a', 'r1', T0, T0 + 120),
            _row('slot-b', 'r2', T0, T0 + 120),
        ]
        res2 = run(
            output, sched_v2, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res2['status'], 'complete')
        self.assertEqual(res2['proofs'], {'slot-a': 'r1', 'slot-b': 'r2'})
        self.assertEqual(len(calls), 3)
        self.assertEqual(res2['metrics']['verified'], 3)
        self.assertEqual(res2['metrics']['failed'], 0)
        self.assertEqual(res2['metrics']['unfinished'], 0)
        self.assertEqual(res2['metrics']['elapsedSeconds'], 11)
        self.assertEqual(res2['metrics']['activeSeconds'], 6)
        self.assertEqual(res2['metrics']['idleSeconds'], 5)
        self._assert_artifacts(output, res2)

        store = SoakStore(output / 'state.sqlite', sched_v2)
        try:
            self.assertEqual(store.proofs(), {'slot-a': 'r1', 'slot-b': 'r2'})
            keys = {(a['id'], a['revision']) for a in store.attempts()}
            self.assertEqual(keys, {('slot-a', 'r1'), ('slot-b', 'r1'), ('slot-b', 'r2')})
        finally:
            store.close()

    def test_long_wait_polls_stop_with_bounded_sleep(self):
        output = self.base / 'bounded-stop-poll'
        schedule = [_row('slot-a', 'r1', T0 + 100, T0 + 200)]

        def drop_stop(_clk, _secs):
            (output / 'STOP').write_text('stop\n', encoding='utf-8')

        clock = FakeClock(T0, on_sleep=drop_stop)
        calls, run_case = self._make_runner(output, clock)
        res = run(
            output, schedule, lease_until=T0 + 200,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res['status'], 'stopped')
        self.assertEqual(res['proofs'], {})
        self.assertEqual(len(calls), 0)
        self.assertGreater(len(clock.sleeps), 0)
        self.assertLessEqual(max(clock.sleeps), 1)
        self.assertLessEqual(clock.now(), T0 + 1)
        self._assert_artifacts(output, res)

    def test_restart_rejects_lost_state_before_new_dispatch(self):
        for name in ('state.sqlite', 'audit.jsonl', 'started.json'):
            with self.subTest(name=name):
                output = self.base / ('lost-' + name)
                schedule = [_row('a', 'r1', T0, T0 + 60)]
                clock = FakeClock(T0)
                calls, worker = self._make_runner(output, clock)
                opts = dict(now=clock.now, sleep=clock.sleep, run_case=worker, lease_until=T0 + 60)
                self.assertEqual(run(output, schedule, **opts)['status'], 'complete')
                if name == 'state.sqlite':
                    (output / name).write_bytes(b'')
                else:
                    (output / name).unlink()
                previous = (output / 'result.json').read_bytes()
                with self.assertRaises(ValueError):
                    run(output, [*schedule, _row('b', 'r1', T0, T0 + 60)], **opts)
                self.assertEqual(len(calls), 1)
                self.assertEqual((output / 'result.json').read_bytes(), previous)

    def test_truncated_audit_jsonl_fails_closed_before_execute_and_preserves_state(self):
        output = self.base / 'truncated-audit'
        clock = FakeClock(T0)
        sched_1 = [_row('slot-a', 'r1', T0, T0 + 120)]
        calls, run_case = self._make_runner(output, clock, duration=2)

        res1 = run(
            output, sched_1, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res1['status'], 'complete')
        self.assertEqual(len(calls), 1)

        result_before = (output / 'result.json').read_bytes()
        audit_path = output / 'audit.jsonl'
        with audit_path.open('ab') as handle:
            handle.write(b'{"event":"partial"')
        corrupt_audit = audit_path.read_bytes()

        clock.advance(2)
        sched_2 = [
            _row('slot-a', 'r1', T0, T0 + 120),
            _row('slot-b', 'r1', T0, T0 + 120),
        ]
        with self.assertRaises((ValueError, RuntimeError)):
            run(
                output, sched_2, lease_until=T0 + 120,
                now=clock.now, sleep=clock.sleep, run_case=run_case,
            )
        self.assertEqual(len(calls), 1)
        self.assertEqual(audit_path.read_bytes(), corrupt_audit)
        self.assertEqual((output / 'result.json').read_bytes(), result_before)

        store = SoakStore(output / 'state.sqlite', sched_1)
        try:
            self.assertEqual(store.proofs(), {'slot-a': 'r1'})
            keys = {(a['id'], a['revision']) for a in store.attempts()}
            self.assertEqual(keys, {('slot-a', 'r1')})
        finally:
            store.close()

    def test_superseded_unfinished_claim_blocks_new_revision_and_complete(self):
        output = self.base / 'superseded-unfinished'
        output.mkdir(mode=0o700)
        sched_v1 = [
            _row('slot-a', 'r1', T0, T0 + 120),
            _row('slot-b', 'r1', T0, T0 + 120),
        ]
        sched_v2 = [
            _row('slot-a', 'r2', T0, T0 + 120),
            _row('slot-b', 'r1', T0, T0 + 120),
        ]
        store = SoakStore(output / 'state.sqlite', sched_v1)
        try:
            self.assertIs(store.begin('slot-b', 'r1', now=T0), True)
            store.finish('slot-b', 'r1', now=T0 + 2, verified=True)
            self.assertIs(store.begin('slot-a', 'r1', now=T0 + 2), True)
        finally:
            store.close()

        clock = FakeClock(T0 + 5)
        calls, run_case = self._make_runner(output, clock, duration=2)
        res1 = run(
            output, sched_v2, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res1['status'], 'blocked')
        self.assertEqual(res1['proofs'], {'slot-b': 'r1'})
        self.assertEqual(len(calls), 0)
        self.assertEqual(res1['metrics']['unfinished'], 1)
        self.assertEqual(res1['metrics']['verified'], 1)
        self.assertEqual(res1['metrics']['failed'], 0)
        self._assert_artifacts(output, res1)

        # Even if current r2 is already verified, leftover unfinished r1 precludes complete.
        store2 = SoakStore(output / 'state.sqlite', sched_v2)
        try:
            self.assertIs(store2.begin('slot-a', 'r2', now=T0 + 6), True)
            store2.finish('slot-a', 'r2', now=T0 + 8, verified=True)
        finally:
            store2.close()

        clock.advance(5)
        res2 = run(
            output, sched_v2, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
        )
        self.assertEqual(res2['status'], 'blocked')
        self.assertEqual(res2['proofs'], {'slot-a': 'r2', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 0)
        self.assertEqual(res2['metrics']['unfinished'], 1)
        self.assertEqual(res2['metrics']['verified'], 2)
        self._assert_artifacts(output, res2)

        # Explicit stop still takes precedence over blocked.
        res_stop = run(
            output, sched_v2, lease_until=T0 + 120,
            now=clock.now, sleep=clock.sleep, run_case=run_case,
            stopped=lambda: True,
        )
        self.assertEqual(res_stop['status'], 'stopped')
        self.assertEqual(res_stop['proofs'], {'slot-a': 'r2', 'slot-b': 'r1'})
        self.assertEqual(len(calls), 0)
        self.assertEqual(res_stop['metrics']['unfinished'], 1)
        self._assert_artifacts(output, res_stop)


if __name__ == '__main__':
    unittest.main()
