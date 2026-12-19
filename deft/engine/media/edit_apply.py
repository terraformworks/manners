"""Blender 5.2.2 VSE edit-plan applicator with pure-stdlib validation layer.

Track V (Wave 11), 14 Dec 2026.
Two cleanly separated layers:
  1. Pure Python 3 stdlib helpers (importable without `bpy` on macOS/Linux):
     - validate_apply_request(rough_path, plan_json_path, out_blend_path, check_json_path)
     - build_blender_argv(blender_bin, script_path, rough_path, plan_json_path, out_blend_path, check_json_path)
     - read_strips_snapshot(strips, *, resolve_source=None)
     - apply_plan_to_strips(strips, compiled_plan, *, resolve_source=None)
  2. Blender entry mode (`--apply`), lazily importing `bpy` only when executed inside Blender.

Never overwrites existing `.blend` or `.json` files; refuses symlinks and drifted `Bed` tracks.

Track AU, 14 Dec 2026 hardening:
  - Before saving, every strip's media path is set to its resolved file inside the fixture directory:
    `//name` when the output sits in the fixture directory, otherwise the absolute path. A blend saved
    elsewhere can therefore never resolve `//clipN.mov` against the wrong directory.
  - After publishing, the saved blend is reopened (scripts disabled) and its strips are read back and
    checked against the plan. Only then is check.json written with `reopenedVerified: true`; on any
    readback failure the published blend is removed and no check.json is written.
  - The Blender argv adds --disable-autoexec and --offline-mode before the .blend is loaded, and every
    path argument is absolute and never starts with '-'.
"""
from __future__ import annotations

from collections.abc import Mapping
import hashlib
import json
import math
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

try:
    from . import edit_plan
except ImportError:  # pragma: no cover - direct import / Blender script mode
    import edit_plan  # type: ignore[no-redef]

FPS = edit_plan.FPS
FRAME_START = edit_plan.START
FRAME_END = edit_plan.END - 1
END_EXCL = edit_plan.END
CLIP_FRAMES = edit_plan.SOURCE_FRAMES
PLAN_KEYS = frozenset(('operations', 'before', 'after', 'frame_map'))
EXPECTED_SOURCES = {f'Shot{i}': f'clip{i}.mov' for i in range(1, 7)} | {'Bed': 'bed.wav'}
EXPECTED_CHANNELS = {f'Shot{i}': i for i in range(1, 7)} | {'Bed': 7}
MAX_PLAN_BYTES = 262_144


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _exact_int(value: object, label: str) -> int:
    _require(
        not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value),
        f'Non-numeric {label}: {value!r}',
    )
    n = int(round(value))
    _require(abs(value - n) < 1e-6, f'Non-integer {label}: {value}')
    return n


def _check_path_arg(raw: object, label: str) -> Path:
    if isinstance(raw, Path):
        text = str(raw)
    elif isinstance(raw, str):
        text = raw
    else:
        raise TypeError(f'{label} must be a Path or str')
    _require(len(text.strip()) > 0 and '\x00' not in text, f'{label} must be a non-empty path without NUL bytes')
    return Path(text)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _no_duplicate_keys(pairs: list[tuple[str, object]]) -> dict:
    out: dict = {}
    for key, value in pairs:
        if key in out:
            raise ValueError(f'Duplicate JSON key: {key!r}')
        out[key] = value
    return out


def _load_json_strict(path: Path) -> tuple[dict, str]:
    raw = path.read_bytes()
    _require(0 < len(raw) <= MAX_PLAN_BYTES, f'Plan JSON size out of bounds: {len(raw)} bytes')
    try:
        text = raw.decode('utf-8')
        data = json.loads(text, object_pairs_hook=_no_duplicate_keys)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f'Invalid UTF-8 JSON in {path.name}: {exc}') from exc
    _require(type(data) is dict, 'Compiled plan JSON root must be an object')
    return data, _sha256_bytes(raw)


def validate_compiled_plan(compiled_plan: dict) -> dict:
    """Strictly verify compiled_plan against edit_plan.compile_plan and verify_snapshot."""
    _require(type(compiled_plan) is dict, 'compiled_plan must be a dict')
    _require(set(compiled_plan.keys()) == PLAN_KEYS, f'compiled_plan must hold exact keys {sorted(PLAN_KEYS)}')
    _require(
        type(compiled_plan['operations']) is list and len(compiled_plan['operations']) >= 1,
        'compiled_plan.operations must be a non-empty list',
    )
    _require(
        all(type(op) is dict for op in compiled_plan['operations']),
        'compiled_plan.operations must contain normalized operation dicts',
    )
    recompiled = edit_plan.compile_plan(compiled_plan['before'], compiled_plan['operations'])
    _require(
        edit_plan.verify_snapshot(recompiled, compiled_plan['after']),
        'compiled_plan.after does not match deterministic recompilation',
    )
    _require(
        edit_plan.verify_snapshot(compiled_plan, compiled_plan['after']),
        'compiled_plan failed edit_plan.verify_snapshot',
    )
    _require(
        edit_plan._same(recompiled['frame_map'], compiled_plan['frame_map']),
        'compiled_plan.frame_map does not match deterministic recompilation',
    )
    _require(
        edit_plan._same(recompiled['operations'], compiled_plan['operations']),
        'compiled_plan.operations are not canonical',
    )
    return compiled_plan


def validate_apply_request(
    rough_path: Path | str,
    plan_json_path: Path | str,
    out_blend_path: Path | str,
    check_json_path: Path | str,
) -> dict:
    """Validate inputs, outputs, non-symlink rules, non-overwrite rules, and compiled plan."""
    rough = _check_path_arg(rough_path, 'rough_path')
    plan = _check_path_arg(plan_json_path, 'plan_json_path')
    out_blend = _check_path_arg(out_blend_path, 'out_blend_path')
    check_json = _check_path_arg(check_json_path, 'check_json_path')

    _require(rough.suffix == '.blend', f'rough_path must end in .blend: {rough}')
    _require(plan.suffix == '.json', f'plan_json_path must end in .json: {plan}')
    _require(out_blend.suffix == '.blend', f'out_blend_path must end in .blend: {out_blend}')
    _require(check_json.suffix == '.json', f'check_json_path must end in .json: {check_json}')

    for label, path in (('rough_path', rough), ('plan_json_path', plan)):
        if path.is_symlink():
            raise ValueError(f'{label} must not be a symlink: {path}')
        if not path.is_file():
            raise FileNotFoundError(f'{label} does not exist as a regular file: {path}')

    for label, path in (('out_blend_path', out_blend), ('check_json_path', check_json)):
        if path.is_symlink():
            raise ValueError(f'{label} must not be a symlink: {path}')
        if path.exists():
            raise FileExistsError(f'Refusing to overwrite existing {label}: {path}')
        if path.parent.is_symlink():
            raise ValueError(f'{label} parent directory must not be a symlink: {path.parent}')
        if not path.parent.is_dir():
            raise FileNotFoundError(f'{label} parent directory does not exist: {path.parent}')

    rough_resolved = rough.resolve(strict=True)
    plan_resolved = plan.resolve(strict=True)
    out_resolved = out_blend.parent.resolve(strict=True) / out_blend.name
    check_resolved = check_json.parent.resolve(strict=True) / check_json.name

    _require(out_resolved != rough_resolved, 'out_blend_path must not alias rough_path')
    _require(check_resolved != plan_resolved, 'check_json_path must not alias plan_json_path')
    _require(out_resolved != check_resolved, 'out_blend_path and check_json_path must be distinct')

    compiled_plan, plan_sha256 = _load_json_strict(plan)
    validate_compiled_plan(compiled_plan)

    return {
        'rough_path': rough_resolved,
        'plan_json_path': plan_resolved,
        'out_blend_path': out_resolved,
        'check_json_path': check_resolved,
        'compiled_plan': compiled_plan,
        'plan_sha256': plan_sha256,
    }


def _argv_path(raw: object, label: str) -> str:
    """Absolute path argument that Blender can never parse as an option."""
    path = _check_path_arg(raw, label)
    text = str(raw) if isinstance(raw, str) else str(path)
    _require(not text.startswith('-'), f'{label} must not start with "-": {text}')
    absolute = Path(os.path.abspath(path))
    _require(str(absolute).startswith(os.sep), f'{label} must resolve to an absolute path')
    return str(absolute)


def _argv_binary(raw: object) -> str:
    """A bare command name (looked up on PATH) or an absolute path; never an option-like string."""
    path = _check_path_arg(raw, 'blender_bin')
    text = str(raw) if isinstance(raw, str) else str(path)
    _require(not text.startswith('-'), f'blender_bin must not start with "-": {text}')
    if os.sep not in text:
        return text
    return str(Path(os.path.abspath(path)))


def build_blender_argv(
    blender_bin: Path | str,
    script_path: Path | str,
    rough_path: Path | str,
    plan_json_path: Path | str,
    out_blend_path: Path | str,
    check_json_path: Path | str,
) -> list[str]:
    """Build a shell-free Blender 5.2.2 headless argv list invoking `--apply`.

    --disable-autoexec and --offline-mode come before the .blend so they apply when it loads.
    """
    blender = _argv_binary(blender_bin)
    script = _argv_path(script_path, 'script_path')
    rough = _argv_path(rough_path, 'rough_path')
    plan = _argv_path(plan_json_path, 'plan_json_path')
    out_blend = _argv_path(out_blend_path, 'out_blend_path')
    check_json = _argv_path(check_json_path, 'check_json_path')

    return [
        blender,
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--offline-mode',
        '--python-exit-code',
        '1',
        rough,
        '--python',
        script,
        '--',
        '--apply',
        '--rough',
        rough,
        '--plan',
        plan,
        '--out-blend',
        out_blend,
        '--check-json',
        check_json,
    ]


def _default_source_name(strip: object) -> str:
    if strip.type == 'SOUND':
        raw = getattr(strip.sound, 'filepath', '')
    else:
        raw = getattr(strip, 'filepath', '')
    _require(isinstance(raw, str) and len(raw) > 0, f'Missing source filepath on strip {strip.name!r}')
    cleaned = raw[2:] if raw.startswith('//') else raw
    return Path(cleaned).name


def _strip_span(strip: object) -> list[int]:
    return [_exact_int(strip.left_handle, f'{strip.name}.left_handle'),
            _exact_int(strip.right_handle, f'{strip.name}.right_handle')]


def _strip_offset(strip: object) -> int:
    off = _exact_int(strip.left_handle - strip.content_start, f'{strip.name}.offset')
    raw = _exact_int(strip.left_handle_offset, f'{strip.name}.left_handle_offset')
    _require(off == raw and off >= 0, f'Inconsistent offset on {strip.name}: computed={off}, handle={raw}')
    return off


def _index_strips(strips: object) -> dict[str, object]:
    if isinstance(strips, Mapping):
        items = list(strips.values())
    else:
        items = list(strips)
    _require(len(items) == 7, f'Expected 7 strips (Shot1..Shot6 + Bed), got {len(items)}')
    by_name: dict[str, object] = {}
    for strip in items:
        name = getattr(strip, 'name', None)
        _require(isinstance(name, str) and name in EXPECTED_SOURCES, f'Unexpected strip name: {name!r}')
        _require(name not in by_name, f'Duplicate strip name: {name}')
        by_name[name] = strip
    _require(set(by_name.keys()) == set(EXPECTED_SOURCES.keys()), 'Missing required strips')
    return by_name


def read_strips_snapshot(strips: object, *, resolve_source=None) -> dict:
    """Read a trailer_proof/edit_plan schema snapshot from Blender or duck-typed strips."""
    by_name = _index_strips(strips)
    source_fn = resolve_source or _default_source_name
    out: dict = {}
    for name in (*edit_plan.SHOTS, 'Bed'):
        strip = by_name[name]
        expected_type = 'SOUND' if name == 'Bed' else 'MOVIE'
        _require(strip.type == expected_type, f'Wrong strip type on {name}: expected {expected_type}, got {strip.type!r}')
        _require(not bool(strip.mute), f'Unexpected muted strip: {name}')
        if name == 'Bed':
            _require(getattr(strip, 'volume', None) == 1, f'Unexpected Bed volume: {getattr(strip, "volume", None)!r}')
        out[name] = {
            'source': source_fn(strip),
            'channel': _exact_int(strip.channel, f'{name}.channel'),
            'locked': bool(strip.lock),
            'span': _strip_span(strip),
            'offset': _strip_offset(strip),
        }
    return out


def _place_movie_strip(strip: object, tl_start: int, tl_end: int, src_start: int, src_end: int) -> None:
    _require(not bool(strip.lock), f'{strip.name} must be unlocked before placement')
    _require(
        _exact_int(strip.content_duration, f'{strip.name}.content_duration') == CLIP_FRAMES,
        f'Unexpected source duration on {strip.name}',
    )
    # Exact Blender 5.2.2 handle placement order (matches trailer_sequence.place_movie).
    strip.left_handle_offset = 0
    strip.right_handle_offset = 0
    strip.content_start = tl_start - src_start
    strip.left_handle_offset = src_start
    strip.right_handle_offset = CLIP_FRAMES - src_end
    _require(
        _strip_span(strip) == [tl_start, tl_end] and _strip_offset(strip) == src_start,
        f'Placement readback mismatch on {strip.name}',
    )


def apply_plan_to_strips(strips: object, compiled_plan: dict, *, resolve_source=None) -> dict:
    """Validate before-state, apply compiled_plan to Shot1..Shot6 without touching Bed, verify after-state."""
    validate_compiled_plan(compiled_plan)
    by_name = _index_strips(strips)

    bed_strip = by_name['Bed']
    _require(bool(bed_strip.lock) is True, 'Bed strip must be locked')

    before = read_strips_snapshot(by_name, resolve_source=resolve_source)
    _require(
        edit_plan._same(before, compiled_plan['before']),
        'Observed strips do not match compiled_plan["before"]',
    )
    _require(
        edit_plan._same(before['Bed'], edit_plan.BED),
        'Locked Bed drifted from expected state before apply',
    )

    for name in edit_plan.SHOTS:
        strip = by_name[name]
        target = compiled_plan['after'][name]
        tl_start, tl_end = target['span']
        src_start = target['offset']
        src_end = src_start + (tl_end - tl_start)
        _place_movie_strip(strip, tl_start, tl_end, src_start, src_end)

    after = read_strips_snapshot(by_name, resolve_source=resolve_source)
    _require(
        edit_plan._same(after['Bed'], before['Bed']) and bool(bed_strip.lock) is True,
        'Locked Bed drifted during apply',
    )
    _require(
        edit_plan.verify_snapshot(compiled_plan, after),
        'Post-apply strip snapshot failed edit_plan.verify_snapshot',
    )
    return {'before': before, 'after': after, 'verified': True}


def _write_json_exclusive(path: Path, payload: dict) -> None:
    if path.is_symlink():
        raise ValueError(f'Refusing to write through symlink: {path}')
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
    data = (json.dumps(payload, sort_keys=True, indent=2) + '\n').encode('utf-8')
    fd = os.open(path, flags, 0o600)
    try:
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)


def _parse_cli_args(argv: list[str]) -> dict[str, str]:
    extra = argv[argv.index('--') + 1:] if '--' in argv else argv[1:]
    _require(len(extra) > 0 and extra[0] == '--apply', 'Expected --apply mode')
    parsed: dict[str, str] = {}
    i = 1
    while i < len(extra):
        flag = extra[i]
        _require(flag in ('--rough', '--plan', '--out-blend', '--check-json'), f'Unknown argument: {flag}')
        _require(i + 1 < len(extra), f'Missing value for {flag}')
        _require(flag not in parsed, f'Duplicate argument: {flag}')
        parsed[flag] = extra[i + 1]
        i += 2
    _require(
        set(parsed.keys()) == {'--rough', '--plan', '--out-blend', '--check-json'},
        'Required flags: --apply --rough PATH --plan PATH --out-blend PATH --check-json PATH',
    )
    return parsed


def _check_scene(scene: object) -> None:
    _require(scene is not None and scene.sequence_editor is not None, 'Missing Blender sequence editor')
    _require(scene.render.fps == FPS and scene.render.fps_base == 1, 'Unexpected scene fps')
    _require(scene.frame_start == FRAME_START and scene.frame_end == FRAME_END, 'Unexpected scene frame range')


def run_blender_apply(
    rough_path: Path | str,
    plan_json_path: Path | str,
    out_blend_path: Path | str,
    check_json_path: Path | str,
    *,
    bpy_module=None,
) -> dict:
    """Execute inside Blender 5.2.2 (`--apply`): apply plan, save blend exclusively, reopen and read it back,
    then write check.json. `bpy_module` lets tests supply a stand-in for `bpy`."""
    req = validate_apply_request(rough_path, plan_json_path, out_blend_path, check_json_path)

    if bpy_module is None:
        import bpy  # Lazy import: stdlib callers on Mac mini never require bpy.
    else:
        bpy = bpy_module

    rough = req['rough_path']
    out_blend = req['out_blend_path']
    check_json = req['check_json_path']
    compiled_plan = req['compiled_plan']

    current_fp = Path(bpy.data.filepath).resolve(strict=True) if bpy.data.filepath else None
    if current_fp != rough:
        result = bpy.ops.wm.open_mainfile(filepath=str(rough), load_ui=False, use_scripts=False)
        _require(result == {'FINISHED'}, f'Failed to open rough blend: {rough}')

    scene = bpy.context.scene
    _check_scene(scene)

    fixture_root = rough.parent

    def _fixture_media(strip: object) -> Path:
        """The strip's media file, which must be a regular non-symlink file directly in fixture_root."""
        clip = strip.sound if strip.type == 'SOUND' else strip
        raw = Path(bpy.path.abspath(clip.filepath))
        _require(not raw.is_symlink() and raw.is_file(), f'Invalid source media file: {raw}')
        resolved = raw.resolve(strict=True)
        _require(resolved == fixture_root / raw.name, f'Source media outside fixture: {raw}')
        return resolved

    def _resolve_blender_source(strip: object) -> str:
        return _fixture_media(strip).name

    applied = apply_plan_to_strips(
        scene.sequence_editor.strips,
        compiled_plan,
        resolve_source=_resolve_blender_source,
    )
    _require(edit_plan.verify_snapshot(compiled_plan, applied['after']), 'Final verification failed')

    # Save edited blend via staging dir + atomic os.link so existing files are never overwritten.
    if out_blend.exists() or out_blend.is_symlink():
        raise FileExistsError(f'Refusing to overwrite existing output blend: {out_blend}')
    same_dir = out_blend.parent == fixture_root
    # Pin every media path to the fixture before saving. `//name` is only correct when the published blend
    # sits in the fixture directory; anywhere else the absolute fixture path is used, so a relative path can
    # never resolve against the output directory. The staged file is saved one directory below its final
    # location, so relative_remap stays False: remapping would rewrite `//name` to `//../name`, and the
    # absolute paths need no remapping.
    for s in scene.sequence_editor.strips:
        clip = s.sound if s.type == 'SOUND' else s
        media = _fixture_media(s)
        clip.filepath = ('//' + media.name) if same_dir else str(media)

    with TemporaryDirectory(prefix='.blend-stage-', dir=out_blend.parent) as stage_dir:
        staged = Path(stage_dir) / out_blend.name
        save_res = bpy.ops.wm.save_as_mainfile(filepath=str(staged), relative_remap=False, copy=True)
        _require(
            save_res == {'FINISHED'} and staged.is_file() and not staged.is_symlink(),
            f'Failed to stage output blend: {out_blend.name}',
        )
        os.link(staged, out_blend)

    out_sha = _sha256_file(out_blend)
    try:
        # Independent readback: reopen the published copy with scripts disabled and check it from scratch.
        result = bpy.ops.wm.open_mainfile(filepath=str(out_blend), load_ui=False, use_scripts=False)
        _require(result == {'FINISHED'}, f'Failed to reopen published blend: {out_blend}')
        _require(Path(bpy.data.filepath).resolve(strict=True) == out_blend, 'Reopened a different blend file')
        reopened_scene = bpy.context.scene
        _check_scene(reopened_scene)
        reopened = read_strips_snapshot(reopened_scene.sequence_editor.strips, resolve_source=_resolve_blender_source)
        _require(edit_plan.verify_snapshot(compiled_plan, reopened), 'Reopened blend does not match the compiled plan')
        _require(edit_plan._same(reopened['Bed'], edit_plan.BED), 'Reopened blend has a drifted Bed')
        _require(_sha256_file(out_blend) == out_sha, 'Published blend changed during readback')
    except BaseException:
        # Never leave a published blend that failed its readback.
        if out_blend.is_file() and not out_blend.is_symlink() and _sha256_file(out_blend) == out_sha:
            out_blend.unlink()
        raise

    check_payload = {
        'version': 1,
        'status': 'verified',
        'roughBlend': str(rough),
        'outBlend': str(out_blend),
        'outBlendSha256': out_sha,
        'planJson': str(req['plan_json_path']),
        'planSha256': req['plan_sha256'],
        'operations': compiled_plan['operations'],
        'before': applied['before'],
        'after': reopened,
        'mediaPaths': 'relative-fixture' if same_dir else 'absolute-fixture',
        'reopenedVerified': True,
        'verified': True,
    }
    _write_json_exclusive(check_json, check_payload)
    return check_payload


def main(argv: list[str] | None = None) -> int:
    args = _parse_cli_args(sys.argv if argv is None else argv)
    run_blender_apply(
        args['--rough'],
        args['--plan'],
        args['--out-blend'],
        args['--check-json'],
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
