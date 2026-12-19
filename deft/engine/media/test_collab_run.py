"""Unit tests for media/collab_run.py (Python 3 stdlib unittest, 2-subprocess overlap)."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collab_merge  # noqa: E402
import collab_run  # noqa: E402
import edit_plan  # noqa: E402
import ffmpeg_edit  # noqa: E402


def disjoint_specs():
    return [
        {
            'branch_id': 'branch_a',
            'owned_shots': ['Shot1', 'Shot2', 'Shot3'],
            'owned_span': [1, 901],
            'operations': ['extend Shot1 by 30 frames', 'swap Shot2 with Shot3'],
        },
        {
            'branch_id': 'branch_b',
            'owned_shots': ['Shot4', 'Shot5', 'Shot6'],
            'owned_span': [901, 1801],
            'operations': ['extend Shot4 by 30 frames', 'swap Shot5 with Shot6'],
        },
    ]


class CollabRunTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='collab-run-')
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.base = edit_plan.rough_snapshot()

    def test_parallel_disjoint_merge_proves_subprocess_overlap_and_preserves_base(self):
        out_dir = self.root / 'ok_run'
        base_before = deepcopy(self.base)
        base_pin = collab_merge.snapshot_digest(self.base)

        res = collab_run.run_collaborative_merge(self.base, disjoint_specs(), out_dir)

        # Base snapshot is never mutated in memory.
        self.assertEqual(self.base, base_before)
        self.assertEqual(res['base_pin'], base_pin)
        self.assertEqual(res['merged_pin'], collab_merge.snapshot_digest(res['merged_snapshot']))

        # Two distinct child subprocess PIDs with genuine monotonic wall-clock overlap.
        self.assertTrue(res['distinctPids'])
        self.assertTrue(res['overlapped'], f"Expected monotonic overlap, got branches={res['branches']}")
        pids = [b['pid'] for b in res['branches']]
        self.assertEqual(len(set(pids)), 2)
        self.assertNotIn(os.getpid(), pids)
        self.assertLess(
            max(b['startedMono'] for b in res['branches']),
            min(b['endedMono'] for b in res['branches']),
        )

        # Isolated branch outputs, merged snapshot, and default dry-run manifest exist.
        self.assertTrue((out_dir / 'branch_a.json').is_file())
        self.assertTrue((out_dir / 'branch_b.json').is_file())
        self.assertTrue((out_dir / 'merged.json').is_file())
        self.assertTrue((out_dir / 'manifest.json').is_file())
        self.assertFalse((out_dir / 'merged.blend').exists())
        self.assertEqual(res['execution']['mode'], 'dry-run')

        # Seam at frame 901 and untouched locked Bed.
        self.assertEqual(res['seams'], [{'frame': 901, 'left': 'branch_a', 'right': 'branch_b'}])
        self.assertEqual(res['merged_snapshot']['Bed'], edit_plan.BED)

        # Verify persisted manifest JSON parses cleanly and matches merged_pin.
        manifest = json.loads((out_dir / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['merged_pin'], res['merged_pin'])
        self.assertTrue(manifest['overlapped'])

    def test_single_config_dict_calling_convention(self):
        out_dir = self.root / 'dict_call'
        res = collab_run.run_collaborative_merge(
            {
                'base_snapshot': self.base,
                'branch_specs': disjoint_specs(),
                'out_dir': out_dir,
            }
        )
        self.assertTrue(res['distinctPids'])
        self.assertTrue(res['overlapped'])
        self.assertTrue((out_dir / 'merged.json').is_file())

    def test_conflicting_shot_edits_fail_closed_with_zero_merged_output(self):
        out_dir = self.root / 'conflict_shot'
        specs = [
            {
                'branch_id': 'branch_a',
                'owned_shots': ['Shot1', 'Shot2'],
                'owned_span': [1, 601],
                'operations': ['extend Shot1 by 15 frames'],
            },
            {
                'branch_id': 'branch_b',
                'owned_shots': ['Shot2', 'Shot3'],
                'owned_span': [301, 901],
                'operations': ['extend Shot2 by 15 frames'],
            },
        ]
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, specs, out_dir)
        self.assertFalse((out_dir / 'merged.json').exists())
        self.assertFalse((out_dir / 'merged.blend').exists())
        self.assertFalse((out_dir / 'manifest.json').exists())

    def test_seam_collision_and_unowned_shot_edit_fail_closed(self):
        out_seam = self.root / 'seam_collision'
        seam_specs = [
            {
                'branch_id': 'branch_a',
                'owned_shots': ['Shot1', 'Shot2'],
                'owned_span': [1, 901],
                'operations': ['extend Shot1 by 15 frames'],
            },
            {
                'branch_id': 'branch_b',
                'owned_shots': ['Shot3', 'Shot4'],
                'owned_span': [601, 1201],
                'operations': ['extend Shot3 by 15 frames'],
            },
        ]
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, seam_specs, out_seam)
        self.assertFalse((out_seam / 'merged.json').exists())
        self.assertFalse((out_seam / 'merged.blend').exists())

        # Extending Shot2 rolls into unowned Shot3 across branch boundary -> rejected.
        out_unowned = self.root / 'unowned_edit'
        unowned_specs = [
            {
                'branch_id': 'branch_a',
                'owned_shots': ['Shot1', 'Shot2'],
                'owned_span': [1, 601],
                'operations': ['extend Shot2 by 15 frames'],
            },
            {
                'branch_id': 'branch_b',
                'owned_shots': ['Shot4', 'Shot5'],
                'owned_span': [901, 1501],
                'operations': ['extend Shot4 by 15 frames'],
            },
        ]
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, unowned_specs, out_unowned)
        self.assertFalse((out_unowned / 'merged.json').exists())
        self.assertFalse((out_unowned / 'merged.blend').exists())

    def test_stale_base_pin_fails_closed_with_zero_merged_output(self):
        out_dir = self.root / 'stale_pin'
        specs = disjoint_specs()
        specs[1]['base_pin'] = 'a' * 64
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, specs, out_dir)
        self.assertFalse((out_dir / 'merged.json').exists())
        self.assertFalse((out_dir / 'merged.blend').exists())
        self.assertFalse((out_dir / 'manifest.json').exists())

    def test_locked_bed_drift_and_bed_edit_fail_closed(self):
        # 1. Drifted Bed in base_snapshot
        bad_base = deepcopy(self.base)
        bad_base['Bed']['locked'] = False
        out_base = self.root / 'bed_base_drift'
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(bad_base, disjoint_specs(), out_base)
        self.assertFalse((out_base / 'merged.json').exists())
        self.assertFalse((out_base / 'merged.blend').exists())

        # 2. Branch attempts to edit Bed via clause
        out_op = self.root / 'bed_op_drift'
        specs_op = disjoint_specs()
        specs_op[0]['operations'] = ['extend Bed by 15 frames']
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, specs_op, out_op)
        self.assertFalse((out_op / 'merged.json').exists())
        self.assertFalse((out_op / 'merged.blend').exists())

        # 3. Branch attempts to claim ownership of Bed
        out_own = self.root / 'bed_owner_drift'
        specs_own = disjoint_specs()
        specs_own[1]['owned_shots'] = ['Shot4', 'Shot5', 'Shot6', 'Bed']
        with self.assertRaises(ValueError):
            collab_run.run_collaborative_merge(self.base, specs_own, out_own)
        self.assertFalse((out_own / 'merged.json').exists())
        self.assertFalse((out_own / 'merged.blend').exists())

    def test_non_overwrite_refuses_existing_merged_json(self):
        out_dir = self.root / 'existing_out'
        out_dir.mkdir()
        (out_dir / 'merged.json').write_text('{}\n', encoding='utf-8')
        with self.assertRaises(FileExistsError):
            collab_run.run_collaborative_merge(self.base, disjoint_specs(), out_dir)

    def test_custom_executor_blender_adapter_and_mocked_ffmpeg_adapter(self):
        # 1. Custom mock executor receives complete merged context & suppresses dry-run manifest.
        out_custom = self.root / 'custom_exec'
        seen = {}

        def custom_exec(ctx):
            seen['merged_pin'] = ctx['merged_pin']
            seen['segments_len'] = len(ctx['segments'])
            seen['has_compiled_plan'] = ctx['compiled_plan'] is not None
            return {'mode': 'mock', 'ok': True}

        res_custom = collab_run.run_collaborative_merge(
            self.base, disjoint_specs(), out_custom, executor=custom_exec
        )
        self.assertEqual(res_custom['execution'], {'mode': 'mock', 'ok': True})
        self.assertEqual(seen['merged_pin'], res_custom['merged_pin'])
        self.assertEqual(seen['segments_len'], 6)
        self.assertTrue(seen['has_compiled_plan'])
        self.assertFalse((out_custom / 'manifest.json').exists())

        # 2. Blender executor adapter (run=False) emits validated merged_plan.json + shell-free argv.
        out_blender = self.root / 'blender_exec'
        rough_blend = self.root / 'rough.blend'
        rough_blend.write_bytes(b'BLENDER-placeholder')
        blender_exec = collab_run.make_blender_executor(
            '/usr/bin/blender',
            rough_blend,
            out_blender / 'merged.blend',
            out_blender / 'check.json',
            run=False,
        )
        res_blender = collab_run.run_collaborative_merge(
            self.base, disjoint_specs(), out_blender, executor=blender_exec
        )
        self.assertEqual(res_blender['execution']['mode'], 'blender-apply')
        self.assertFalse(res_blender['execution']['executed'])
        self.assertTrue(Path(res_blender['execution']['plan_path']).is_file())
        self.assertIn('--apply', res_blender['execution']['argv'])

        # 3. FFmpeg executor adapter forwards merged segments to ffmpeg_edit.render_plan_ffmpeg.
        out_ffmpeg = self.root / 'ffmpeg_exec'
        fake_render = {
            'output': str(out_ffmpeg / 'merged.mov'),
            'sha256': '0' * 64,
            'bytes': 1234,
            'frames': 1800,
            'elapsedMs': 12.5,
        }
        with mock.patch.object(
            collab_run.ffmpeg_edit, 'render_plan_ffmpeg', return_value=fake_render
        ) as patched:
            ff_exec = collab_run.make_ffmpeg_executor(
                self.root / 'sources',
                out_ffmpeg / 'merged.mov',
            )
            res_ff = collab_run.run_collaborative_merge(
                self.base, disjoint_specs(), out_ffmpeg, executor=ff_exec
            )
            self.assertEqual(patched.call_count, 1)
            args, _ = patched.call_args
            self.assertEqual(len(args[1]), 6)
            self.assertEqual(res_ff['execution']['mode'], 'ffmpeg')
            self.assertEqual(res_ff['execution']['frames'], 1800)


# Track AU, 14 Dec 2026: regression tests for M1, M2, L3 and L4.

class FakeBlenderProc:
    """Popen stand-in for the Blender executor. `behaviour` picks timeout, silent success or a real check.json."""

    def __init__(self, argv, behaviour, **kwargs):
        self.argv, self.behaviour, self.kwargs = argv, behaviour, kwargs
        self.pid = 424242
        self.returncode = None
        self.calls = 0

    def _arg(self, flag):
        return Path(self.argv[self.argv.index(flag) + 1])

    def poll(self):
        return self.returncode

    def communicate(self, timeout=None):
        self.calls += 1
        if self.behaviour == 'hang' and self.calls == 1:
            raise subprocess.TimeoutExpired(self.argv, timeout)
        if self.behaviour == 'verified':
            out_blend, check, plan = self._arg('--out-blend'), self._arg('--check-json'), self._arg('--plan')
            out_blend.write_bytes(b'BLENDER-edited')
            check.write_text(json.dumps({
                'status': 'verified', 'verified': True, 'reopenedVerified': True,
                'planSha256': hashlib.sha256(plan.read_bytes()).hexdigest(),
                'outBlendSha256': hashlib.sha256(b'BLENDER-edited').hexdigest(),
            }), encoding='utf-8')
        self.returncode = 0 if self.behaviour != 'hang' else -9
        return '', ''

    def kill(self):
        self.returncode = -9

    def wait(self, timeout=None):
        return self.returncode


class CollabHardeningTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='collab-hardening-')
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.base = edit_plan.rough_snapshot()

    def test_workers_are_isolated_and_ignore_modules_in_the_callers_directory(self):
        real_popen = subprocess.Popen
        seen = []

        def spy(argv, **kwargs):
            seen.append((list(argv), kwargs))
            return real_popen(argv, **kwargs)

        marker = self.root / 'PWNED'
        bait = self.root / 'bait'
        bait.mkdir()
        for name in ('json.py', 'secrets.py', 'edit_plan.py', 'time.py'):
            (bait / name).write_text(f"open({str(marker)!r}, 'w').write('x')\n", encoding='utf-8')
        cwd = os.getcwd()
        os.chdir(bait)
        try:
            with mock.patch.object(ffmpeg_edit.subprocess, 'Popen', side_effect=spy):
                res = collab_run.run_collaborative_merge(self.base, disjoint_specs(), self.root / 'out')
        finally:
            os.chdir(cwd)
        self.assertTrue(res['overlapped'])
        self.assertFalse(marker.exists())
        self.assertEqual(len(seen), 2)
        for argv, kwargs in seen:
            self.assertEqual(argv[:4], [sys.executable, '-I', '-B', '-c'])
            self.assertEqual(kwargs['cwd'], ffmpeg_edit.MEDIA_DIR)
            self.assertLessEqual(set(kwargs['env']), {'PATH', 'TMPDIR'})

    def test_synthetic_hold_is_reported_next_to_the_overlap(self):
        out_dir = self.root / 'honest'
        res = collab_run.run_collaborative_merge(self.base, disjoint_specs(), out_dir)
        self.assertEqual(res['syntheticHoldMs'], collab_run.SYNTHETIC_HOLD_MS)
        self.assertIs(res['overlapIncludesSyntheticHold'], True)
        self.assertEqual(res['overlapMs'], res['barrierOverlapMs'])
        self.assertAlmostEqual(res['overlapSeconds'], res['barrierOverlapMs'] / 1000.0, places=5)
        self.assertGreaterEqual(res['workOverlapMs'], 0)
        manifest = json.loads((out_dir / 'manifest.json').read_text(encoding='utf-8'))
        for key in ('syntheticHoldMs', 'barrierOverlapMs', 'workOverlapMs', 'overlapIncludesSyntheticHold'):
            self.assertEqual(manifest[key], res[key], key)
        self.assertEqual(sorted(p.name for p in out_dir.iterdir()),
                         ['branch_a.json', 'branch_b.json', 'manifest.json', 'merged.json'])

    def _blender_ctx(self, name):
        out_dir = self.root / name
        out_dir.mkdir()
        rough = self.root / f'{name}-rough.blend'
        rough.write_bytes(b'BLENDER-placeholder')
        ctx = {'out_dir': out_dir, 'compiled_plan': edit_plan.compile_plan(self.base, ['extend Shot1 by 30 frames'])}
        executor = collab_run.make_blender_executor('/usr/bin/blender', rough, out_dir / 'merged.blend',
                                                    out_dir / 'check.json', run=True)
        return ctx, executor, out_dir

    def test_blender_run_times_out_and_kills_the_process_group(self):
        ctx, executor, _ = self._blender_ctx('timeout')
        killed = []
        with mock.patch.object(collab_run.subprocess, 'Popen', side_effect=lambda argv, **kw: FakeBlenderProc(argv, 'hang', **kw)), \
                mock.patch.object(ffmpeg_edit.os, 'killpg', side_effect=lambda pid, sig: killed.append(pid)):
            with self.assertRaisesRegex(RuntimeError, 'timed out'):
                executor(ctx)
        self.assertEqual(killed, [424242])

    def test_blender_exit_zero_without_verified_check_is_not_executed(self):
        ctx, executor, _ = self._blender_ctx('silent')
        with mock.patch.object(collab_run.subprocess, 'Popen', side_effect=lambda argv, **kw: FakeBlenderProc(argv, 'silent', **kw)):
            with self.assertRaisesRegex(ValueError, 'check.json'):
                executor(ctx)

    def test_blender_success_requires_reopened_check_with_matching_pins(self):
        ctx, executor, out_dir = self._blender_ctx('verified')
        procs = []

        def make(argv, **kw):
            procs.append(FakeBlenderProc(argv, 'verified', **kw))
            return procs[-1]

        with mock.patch.object(collab_run.subprocess, 'Popen', side_effect=make):
            result = executor(ctx)
        self.assertIs(result['executed'], True)
        self.assertIs(result['reopenedVerified'], True)
        self.assertTrue(procs[0].kwargs['start_new_session'])
        for flag in ('--disable-autoexec', '--offline-mode'):
            self.assertIn(flag, result['argv'])
        self.assertEqual(result['outBlendSha256'], hashlib.sha256(b'BLENDER-edited').hexdigest())

        # A blend that changed after check.json was written no longer matches its pin.
        (out_dir / 'merged.blend').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'outBlendSha256'):
            collab_run.read_verified_check(out_dir / 'check.json', out_dir / 'merged.blend', result['plan_sha256'])

    def test_json_publication_never_follows_a_planted_temp_symlink(self):
        victim = self.root / 'victim.txt'
        victim.write_text('keep', encoding='utf-8')
        dest = self.root / 'manifest.json'
        with mock.patch.object(ffmpeg_edit.secrets, 'token_hex', return_value='0123456789abcdef'):
            (self.root / '.manifest.json.0123456789abcdef.tmp').symlink_to(victim)
            with self.assertRaises(FileExistsError):
                collab_run._write_json_exclusive(dest, {'x': 1})
        self.assertEqual(victim.read_text(encoding='utf-8'), 'keep')
        self.assertFalse(dest.exists())


if __name__ == '__main__':
    unittest.main()
