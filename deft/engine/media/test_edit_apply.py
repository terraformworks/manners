"""Unit tests for media/edit_apply.py (Python 3 stdlib unittest, zero bpy required)."""
from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import edit_apply  # noqa: E402
import edit_plan  # noqa: E402


class FakeSound:
    def __init__(self, filepath: str):
        self.filepath = filepath


class FakeBlenderStrip:
    """Duck-typed Blender 5.2.2 VSE strip matching scene.sequence_editor.strips."""

    def __init__(
        self,
        *,
        name: str,
        strip_type: str,
        channel: int,
        lock: bool,
        filepath: str,
        content_start: int,
        content_duration: int,
        left_handle_offset: int,
        right_handle_offset: int,
        mute: bool = False,
        volume: float = 1,
    ):
        self.name = name
        self.type = strip_type
        self.channel = channel
        self.lock = lock
        self.mute = mute
        self.volume = volume
        if strip_type == 'SOUND':
            self.sound = FakeSound(filepath)
        else:
            self.filepath = filepath
        self._content_start = content_start
        self.content_duration = content_duration
        self._left_handle_offset = left_handle_offset
        self._right_handle_offset = right_handle_offset
        self.mutations = 0

    @property
    def content_start(self) -> int:
        return self._content_start

    @content_start.setter
    def content_start(self, value: int) -> None:
        if self.lock:
            raise AssertionError(f'Attempted to mutate locked strip {self.name}.content_start')
        self.mutations += 1
        self._content_start = value

    @property
    def left_handle_offset(self) -> int:
        return self._left_handle_offset

    @left_handle_offset.setter
    def left_handle_offset(self, value: int) -> None:
        if self.lock:
            raise AssertionError(f'Attempted to mutate locked strip {self.name}.left_handle_offset')
        self.mutations += 1
        self._left_handle_offset = value

    @property
    def right_handle_offset(self) -> int:
        return self._right_handle_offset

    @right_handle_offset.setter
    def right_handle_offset(self, value: int) -> None:
        if self.lock:
            raise AssertionError(f'Attempted to mutate locked strip {self.name}.right_handle_offset')
        self.mutations += 1
        self._right_handle_offset = value

    @property
    def left_handle(self) -> int:
        return self._content_start + self._left_handle_offset

    @property
    def right_handle(self) -> int:
        return self._content_start + self.content_duration - self._right_handle_offset


def build_fake_strips(snapshot: dict) -> list[FakeBlenderStrip]:
    strips: list[FakeBlenderStrip] = []
    for name in (*edit_plan.SHOTS, 'Bed'):
        spec = snapshot[name]
        tl_start, tl_end = spec['span']
        offset = spec['offset']
        length = tl_end - tl_start
        if name == 'Bed':
            strips.append(
                FakeBlenderStrip(
                    name='Bed',
                    strip_type='SOUND',
                    channel=spec['channel'],
                    lock=spec['locked'],
                    filepath='//' + spec['source'],
                    content_start=tl_start - offset,
                    content_duration=length,
                    left_handle_offset=offset,
                    right_handle_offset=0,
                    volume=1,
                )
            )
        else:
            src_end = offset + length
            strips.append(
                FakeBlenderStrip(
                    name=name,
                    strip_type='MOVIE',
                    channel=spec['channel'],
                    lock=spec['locked'],
                    filepath='//' + spec['source'],
                    content_start=tl_start - offset,
                    content_duration=edit_plan.SOURCE_FRAMES,
                    left_handle_offset=offset,
                    right_handle_offset=edit_plan.SOURCE_FRAMES - src_end,
                )
            )
    return strips


class EditApplyTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='edit-apply-')
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.rough = self.root / 'rough.blend'
        self.rough.write_bytes(b'BLENDER-synthetic-placeholder')
        self.plan_path = self.root / 'plan.json'
        self.out_blend = self.root / 'edited.blend'
        self.check_json = self.root / 'check.json'

        self.base = edit_plan.rough_snapshot()
        self.compiled = edit_plan.compile_plan(
            self.base,
            [
                'extend Shot1 by 30 frames',
                'swap Shot2 with Shot4',
                'move Shot5 before Shot3',
            ],
        )
        self.plan_path.write_text(json.dumps(self.compiled, sort_keys=True, indent=2), encoding='utf-8')

    def test_apply_plan_to_strips_updates_shots_and_preserves_locked_bed(self):
        strips = build_fake_strips(self.base)
        bed = next(s for s in strips if s.name == 'Bed')

        result = edit_apply.apply_plan_to_strips(strips, self.compiled)
        self.assertTrue(result['verified'])
        self.assertTrue(edit_plan.verify_snapshot(self.compiled, result['after']))
        self.assertEqual(bed.mutations, 0)
        self.assertTrue(bed.lock)
        self.assertEqual(result['after']['Bed'], edit_plan.BED)
        self.assertEqual(edit_apply.read_strips_snapshot(strips), self.compiled['after'])

    def test_apply_plan_to_strips_accepts_mapping_collection(self):
        strips_map = {s.name: s for s in build_fake_strips(self.base)}
        result = edit_apply.apply_plan_to_strips(strips_map, self.compiled)
        self.assertTrue(result['verified'])
        self.assertTrue(edit_plan.verify_snapshot(self.compiled, result['after']))

    def test_validate_apply_request_accepts_valid_inputs_and_fresh_outputs(self):
        req = edit_apply.validate_apply_request(
            self.rough, self.plan_path, self.out_blend, self.check_json
        )
        self.assertEqual(req['rough_path'], self.rough)
        self.assertEqual(req['out_blend_path'], self.out_blend)
        self.assertEqual(req['check_json_path'], self.check_json)
        self.assertEqual(len(req['plan_sha256']), 64)
        self.assertTrue(edit_plan.verify_snapshot(req['compiled_plan'], self.compiled['after']))

    def test_build_blender_argv_is_shell_free_and_roundtrips_cli_parser(self):
        script = Path(__file__).resolve().parent / 'edit_apply.py'
        argv = edit_apply.build_blender_argv(
            '/usr/bin/blender',
            script,
            self.rough,
            self.plan_path,
            self.out_blend,
            self.check_json,
        )
        self.assertIsInstance(argv, list)
        self.assertEqual(argv[0], '/usr/bin/blender')
        self.assertIn('--background', argv)
        self.assertIn('--factory-startup', argv)
        self.assertIn('--python-exit-code', argv)
        self.assertIn('--apply', argv)
        parsed = edit_apply._parse_cli_args(argv)
        self.assertEqual(parsed['--rough'], str(self.rough))
        self.assertEqual(parsed['--plan'], str(self.plan_path))
        self.assertEqual(parsed['--out-blend'], str(self.out_blend))
        self.assertEqual(parsed['--check-json'], str(self.check_json))

    def test_validate_rejects_missing_inputs(self):
        with self.assertRaises(FileNotFoundError):
            edit_apply.validate_apply_request(
                self.root / 'missing.blend', self.plan_path, self.out_blend, self.check_json
            )
        with self.assertRaises(FileNotFoundError):
            edit_apply.validate_apply_request(
                self.rough, self.root / 'missing.json', self.out_blend, self.check_json
            )

    def test_validate_rejects_existing_outputs(self):
        self.out_blend.write_bytes(b'existing-blend')
        with self.assertRaises(FileExistsError):
            edit_apply.validate_apply_request(
                self.rough, self.plan_path, self.out_blend, self.check_json
            )
        self.out_blend.unlink()

        self.check_json.write_text('{}\n', encoding='utf-8')
        with self.assertRaises(FileExistsError):
            edit_apply.validate_apply_request(
                self.rough, self.plan_path, self.out_blend, self.check_json
            )

    def test_validate_rejects_symlinks(self):
        rough_link = self.root / 'rough_link.blend'
        rough_link.symlink_to(self.rough)
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                rough_link, self.plan_path, self.out_blend, self.check_json
            )

        plan_link = self.root / 'plan_link.json'
        plan_link.symlink_to(self.plan_path)
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                self.rough, plan_link, self.out_blend, self.check_json
            )

        out_link = self.root / 'out_link.blend'
        out_link.symlink_to(self.root / 'nonexistent_target.blend')
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                self.rough, self.plan_path, out_link, self.check_json
            )

        check_link = self.root / 'check_link.json'
        check_link.symlink_to(self.root / 'nonexistent_check.json')
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                self.rough, self.plan_path, self.out_blend, check_link
            )

    def test_validate_rejects_tampered_plan_and_duplicate_json_keys(self):
        tampered = deepcopy(self.compiled)
        tampered['after']['Bed']['locked'] = False
        bad_plan = self.root / 'bad_bed.json'
        bad_plan.write_text(json.dumps(tampered), encoding='utf-8')
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                self.rough, bad_plan, self.out_blend, self.check_json
            )

        dup_plan = self.root / 'dup.json'
        dup_plan.write_text('{"operations": [], "operations": []}', encoding='utf-8')
        with self.assertRaises(ValueError):
            edit_apply.validate_apply_request(
                self.rough, dup_plan, self.out_blend, self.check_json
            )

    def test_apply_rejects_wrong_before_state_without_mutating_strips(self):
        # Build strips already trimmed differently from compiled['before']
        other_plan = edit_plan.compile_plan(self.base, ['extend Shot1 by 15 frames'])
        strips = build_fake_strips(other_plan['after'])
        with self.assertRaises(ValueError):
            edit_apply.apply_plan_to_strips(strips, self.compiled)
        self.assertTrue(all(s.mutations == 0 for s in strips))

    def test_apply_rejects_unlocked_or_drifted_bed(self):
        strips = build_fake_strips(self.base)
        bed = next(s for s in strips if s.name == 'Bed')
        bed.lock = False
        with self.assertRaises(ValueError):
            edit_apply.apply_plan_to_strips(strips, self.compiled)
        self.assertTrue(all(s.mutations == 0 for s in strips))

        # Drifted Bed span
        strips2 = build_fake_strips(self.base)
        bed2 = next(s for s in strips2 if s.name == 'Bed')
        bed2._content_start = 2  # shifts Bed span to [2, 1802)
        with self.assertRaises(ValueError):
            edit_apply.apply_plan_to_strips(strips2, self.compiled)
        self.assertTrue(all(s.mutations == 0 for s in strips2))

    def test_apply_rejects_locked_shot(self):
        strips = build_fake_strips(self.base)
        shot1 = next(s for s in strips if s.name == 'Shot1')
        shot1.lock = True
        with self.assertRaises(ValueError):
            edit_apply.apply_plan_to_strips(strips, self.compiled)


# Track AU, 14 Dec 2026: regression tests for H1 (reopened readback, fixture-pinned media) and L2 (argv).

def _strip_record(strip: FakeBlenderStrip) -> dict:
    return {
        'name': strip.name, 'type': strip.type, 'channel': strip.channel, 'lock': strip.lock,
        'mute': strip.mute, 'volume': strip.volume,
        'filepath': strip.sound.filepath if strip.type == 'SOUND' else strip.filepath,
        'content_start': strip.content_start, 'content_duration': strip.content_duration,
        'left_handle_offset': strip.left_handle_offset, 'right_handle_offset': strip.right_handle_offset,
    }


def _strip_from_record(r: dict) -> FakeBlenderStrip:
    return FakeBlenderStrip(
        name=r['name'], strip_type=r['type'], channel=r['channel'], lock=r['lock'], filepath=r['filepath'],
        content_start=r['content_start'], content_duration=r['content_duration'],
        left_handle_offset=r['left_handle_offset'], right_handle_offset=r['right_handle_offset'],
        mute=r['mute'], volume=r['volume'],
    )


def _scene(strips: list) -> SimpleNamespace:
    return SimpleNamespace(
        sequence_editor=SimpleNamespace(strips=strips),
        render=SimpleNamespace(fps=30, fps_base=1),
        frame_start=1,
        frame_end=1800,
    )


class FakeBpy:
    """Stand-in for bpy: saves strips as JSON, keeps `//` paths verbatim when relative_remap is False
    (as Blender does), resolves `//` against the currently open file, and reopens saved files."""

    def __init__(self, rough: Path, strips: list, corrupt=None):
        self.data = SimpleNamespace(filepath=str(rough))
        self.context = SimpleNamespace(scene=_scene(strips))
        self.path = SimpleNamespace(abspath=self._abspath)
        self.ops = SimpleNamespace(wm=SimpleNamespace(save_as_mainfile=self._save, open_mainfile=self._open))
        self.corrupt = corrupt
        self.calls = []

    def _abspath(self, raw: str) -> str:
        if raw.startswith('//'):
            return os.path.join(os.path.dirname(self.data.filepath), raw[2:])
        return raw

    def _save(self, filepath, relative_remap=True, copy=False):
        self.calls.append(('save', filepath, relative_remap, copy))
        records = [_strip_record(s) for s in self.context.scene.sequence_editor.strips]
        if self.corrupt:
            self.corrupt(records)
        Path(filepath).write_text(json.dumps({'strips': records}), encoding='utf-8')
        return {'FINISHED'}

    def _open(self, filepath, load_ui=True, use_scripts=True):
        self.calls.append(('open', filepath, load_ui, use_scripts))
        data = json.loads(Path(filepath).read_text(encoding='utf-8'))
        self.data.filepath = str(filepath)
        self.context.scene = _scene([_strip_from_record(r) for r in data['strips']])
        return {'FINISHED'}


class BlenderApplyReadbackTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='edit-apply-h1-')
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.fixture = self.root / 'fixture'
        self.fixture.mkdir()
        for name in [f'clip{i}.mov' for i in range(1, 7)] + ['bed.wav']:
            (self.fixture / name).write_bytes(name.encode())
        self.rough = self.fixture / 'rough.blend'
        self.rough.write_bytes(b'BLENDER-synthetic-placeholder')
        self.base = edit_plan.rough_snapshot()
        self.compiled = edit_plan.compile_plan(self.base, ['extend Shot1 by 30 frames', 'swap Shot2 with Shot4'])
        self.plan = self.root / 'plan.json'
        self.plan.write_text(json.dumps(self.compiled, sort_keys=True), encoding='utf-8')

    def _run(self, out_dir: Path, corrupt=None):
        out_dir.mkdir(exist_ok=True)
        bpy = FakeBpy(self.rough, build_fake_strips(self.base), corrupt=corrupt)
        out_blend, check = out_dir / 'edited.blend', out_dir / 'check.json'
        result = edit_apply.run_blender_apply(self.rough, self.plan, out_blend, check, bpy_module=bpy)
        return bpy, out_blend, check, result

    def test_separate_output_dir_pins_absolute_fixture_media_and_reopens(self):
        out_dir = self.root / 'out'
        out_dir.mkdir()
        # Decoys beside the output must never be picked up by a relative path.
        for i in range(1, 7):
            (out_dir / f'clip{i}.mov').write_bytes(b'DECOY')
        bpy, out_blend, check, result = self._run(out_dir)
        saved = json.loads(out_blend.read_text(encoding='utf-8'))['strips']
        for record in saved:
            self.assertTrue(os.path.isabs(record['filepath']), record)
            self.assertEqual(Path(record['filepath']).parent, self.fixture)
        written = json.loads(check.read_text(encoding='utf-8'))
        self.assertEqual(written, result)
        self.assertIs(written['reopenedVerified'], True)
        self.assertEqual(written['status'], 'verified')
        self.assertEqual(written['mediaPaths'], 'absolute-fixture')
        self.assertEqual(written['after'], self.compiled['after'])
        self.assertEqual(written['outBlendSha256'], edit_apply._sha256_file(out_blend))
        opens = [c for c in bpy.calls if c[0] == 'open']
        self.assertEqual(len(opens), 1)
        self.assertEqual(Path(opens[0][1]), out_blend)
        self.assertIs(opens[0][3], False, 'reopen must disable scripts')
        self.assertEqual(list(out_dir.glob('.blend-stage-*')), [])

    def test_fixture_dir_output_keeps_relative_paths(self):
        bpy, out_blend, check, result = self._run(self.fixture)
        saved = json.loads(out_blend.read_text(encoding='utf-8'))['strips']
        self.assertTrue(all(r['filepath'].startswith('//') for r in saved))
        self.assertEqual(result['mediaPaths'], 'relative-fixture')
        self.assertIs(result['reopenedVerified'], True)

    def test_old_relative_save_outside_fixture_would_fail_readback(self):
        # Simulate the pre-fix behaviour: keep `//clipN.mov` while saving to another directory.
        def keep_relative(records):
            for r in records:
                r['filepath'] = '//' + Path(r['filepath']).name
        out_dir = self.root / 'out_relative'
        out_dir.mkdir()
        with self.assertRaises((ValueError, FileNotFoundError)):
            self._run(out_dir, corrupt=keep_relative)
        self.assertFalse((out_dir / 'edited.blend').exists())
        self.assertFalse((out_dir / 'check.json').exists())

    def test_readback_mismatch_removes_blend_and_writes_no_check(self):
        def shift_shot1(records):
            for r in records:
                if r['name'] == 'Shot1':
                    r['left_handle_offset'] += 1
        out_dir = self.root / 'out_corrupt'
        with self.assertRaises(ValueError):
            self._run(out_dir, corrupt=shift_shot1)
        self.assertFalse((out_dir / 'edited.blend').exists())
        self.assertFalse((out_dir / 'check.json').exists())


class HardenedArgvTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='edit-apply-argv-')
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.script = Path(__file__).resolve().parent / 'edit_apply.py'

    def _argv(self, **overrides):
        args = dict(blender_bin='/usr/bin/blender', script_path=self.script, rough_path=self.root / 'rough.blend',
                    plan_json_path=self.root / 'plan.json', out_blend_path=self.root / 'out.blend',
                    check_json_path=self.root / 'check.json')
        args.update(overrides)
        return edit_apply.build_blender_argv(**args)

    def test_autoexec_and_network_are_disabled_before_the_blend_loads(self):
        argv = self._argv()
        rough_index = argv.index(str(self.root / 'rough.blend'))
        for flag in ('--factory-startup', '--disable-autoexec', '--offline-mode'):
            self.assertIn(flag, argv)
            self.assertLess(argv.index(flag), rough_index, flag)

    def test_paths_are_absolute_and_never_option_like(self):
        cwd = os.getcwd()
        os.chdir(self.root)
        try:
            argv = self._argv(rough_path='rough.blend', plan_json_path='plan.json')
        finally:
            os.chdir(cwd)
        parsed = edit_apply._parse_cli_args(argv)
        self.assertEqual(parsed['--rough'], str(self.root / 'rough.blend'))
        self.assertEqual(parsed['--plan'], str(self.root / 'plan.json'))
        for value in parsed.values():
            self.assertTrue(os.path.isabs(value))
        for key in ('script_path', 'rough_path', 'plan_json_path', 'out_blend_path', 'check_json_path'):
            with self.subTest(key=key):
                with self.assertRaises(ValueError):
                    self._argv(**{key: '-x.blend' if 'json' not in key else '-x.json'})
        with self.assertRaises(ValueError):
            self._argv(blender_bin='--python-expr')
        self.assertEqual(self._argv(blender_bin='blender')[0], 'blender')


if __name__ == '__main__':
    unittest.main()
