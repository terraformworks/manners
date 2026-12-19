"""Parallel collaborative 2-worker runner & fail-closed merge adapter.

Track V (Wave 11), 14 Dec 2026. Pure Python 3 stdlib.
Spawns concurrent subprocess workers (distinct PIDs + monotonic overlap proof),
writes isolated branch snapshots (`branch_a.json`, `branch_b.json`) via
`edit_plan.compile_plan` without mutating the base snapshot, verifies disjoint
ownership/seams/pins/locked Bed via `collab_merge.merge_branches`, and invokes
an optional `executor` callback (defaulting to a dry-run JSON manifest; plugs
directly into `edit_apply.py` for Blender on Air or `ffmpeg_edit.render_plan_ffmpeg`
on Mac mini).

Track AU, 14 Dec 2026 hardening: workers run isolated (`python -I -B -c`, cwd=media dir, minimal env) through
ffmpeg_edit.run_workers with a shared deadline and guaranteed kill/reap; results report syntheticHoldMs next to
barrierOverlapMs and workOverlapMs; JSON is published via random O_EXCL|O_NOFOLLOW temp files; the Blender
executor runs with a timeout and reads back check.json (status, reopenedVerified and pins) before reporting
`executed: True`.
"""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

try:
    from . import collab_merge, edit_apply, edit_plan, ffmpeg_edit
except ImportError:  # pragma: no cover - direct module import from media/
    import collab_merge  # type: ignore[no-redef]
    import edit_apply  # type: ignore[no-redef]
    import edit_plan  # type: ignore[no-redef]
    import ffmpeg_edit  # type: ignore[no-redef]

WORKER_TIMEOUT_SECONDS = 30.0
BLENDER_TIMEOUT_SECONDS = 600.0
SYNTHETIC_HOLD_MS = 50.0
_VALUE_ERROR_PREFIX = 'VALUE_ERROR:'

_WORKER_SCRIPT = r"""
import json, os, secrets, sys, time
from pathlib import Path

media_dir, out_file, ready_file, barrier_dir, total_workers_s, hold_ms_s = sys.argv[1:7]
sys.path.insert(0, media_dir)
import edit_plan  # noqa: E402

payload = json.loads(sys.stdin.read())
base_snapshot = payload["base_snapshot"]
spec = payload["spec"]
total_workers = int(total_workers_s)

Path(ready_file).write_text(str(os.getpid()), encoding="utf-8")
deadline = time.monotonic() + 5.0
while time.monotonic() < deadline:
    if len(list(Path(barrier_dir).glob("ready_*.flag"))) >= total_workers:
        break
    time.sleep(0.005)

started = time.monotonic()
try:
    compiled = edit_plan.compile_plan(base_snapshot, spec["operations"])
except ValueError as exc:
    sys.stderr.write(f"VALUE_ERROR:{exc}\n")
    raise SystemExit(2)
work_ended = time.monotonic()
# Synthetic hold so sibling intervals overlap. Reported as syntheticHoldMs, never as work.
hold_ms = float(hold_ms_s)
time.sleep(hold_ms / 1000.0)
ended = time.monotonic()

branch_record = {
    "branch_id": spec["branch_id"],
    "base_pin": spec["base_pin"],
    "owned_shots": spec["owned_shots"],
    "owned_span": spec["owned_span"],
    "after_snapshot": compiled["after"],
    "operations": compiled["operations"],
    "frame_map": compiled["frame_map"],
    "pid": os.getpid(),
    "startedMono": started,
    "workEndedMono": work_ended,
    "endedMono": ended,
    "syntheticHoldMs": hold_ms,
}

out_path = Path(out_file)
tmp_path = out_path.with_name(f".{out_path.name}.{secrets.token_hex(8)}.tmp")
fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(branch_record, sort_keys=True, indent=2) + "\n")
    os.link(tmp_path, out_path)
finally:
    if os.path.lexists(tmp_path):
        os.unlink(tmp_path)
"""


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _branch_filename(index: int) -> str:
    if index < 26:
        return f"branch_{chr(ord('a') + index)}.json"
    return f'branch_{index}.json'


def _write_json_exclusive(dest: Path, payload: dict) -> None:
    """Random temp name opened O_CREAT|O_EXCL|O_NOFOLLOW, written through its descriptor, then hard-linked."""
    ffmpeg_edit.write_bytes_exclusive(
        Path(dest), (json.dumps(payload, sort_keys=True, indent=2) + '\n').encode('utf-8'))


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open('rb') as fh:
        for chunk in iter(lambda: fh.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def run_blender_bounded(argv: list[str], *, timeout: float = BLENDER_TIMEOUT_SECONDS) -> subprocess.CompletedProcess:
    """Run Blender in its own process group with a timeout; kill and reap the group on any failure."""
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, start_new_session=True)
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        ffmpeg_edit.stop_process(proc)
        raise RuntimeError(f'Blender apply timed out after {timeout}s') from exc
    except BaseException:
        ffmpeg_edit.stop_process(proc)
        raise
    return subprocess.CompletedProcess(argv, proc.returncode, stdout, stderr)


def read_verified_check(check_json: Path, out_blend: Path, plan_sha256: str) -> dict:
    """Strictly read check.json written by edit_apply --apply and confirm it describes the published blend."""
    path = Path(check_json)
    _require(path.is_file() and not path.is_symlink(), f'Blender apply wrote no regular check.json: {path}')
    raw = path.read_bytes()
    _require(0 < len(raw) <= 1_048_576, 'check.json size out of bounds')
    check = json.loads(raw.decode('utf-8'))
    _require(type(check) is dict, 'check.json root must be an object')
    _require(check.get('status') == 'verified' and check.get('verified') is True, 'check.json is not verified')
    _require(check.get('reopenedVerified') is True, 'check.json lacks the reopened readback verification')
    _require(check.get('planSha256') == plan_sha256, 'check.json planSha256 does not match the merged plan')
    _require(Path(out_blend).is_file() and not Path(out_blend).is_symlink(), 'Published blend is missing')
    _require(check.get('outBlendSha256') == _sha256_file(Path(out_blend)), 'check.json outBlendSha256 does not match the blend')
    return check


def _dry_run_executor(ctx: dict) -> dict:
    """Default executor: writes a dry-run manifest.json exclusively (zero external tools)."""
    manifest_path = Path(ctx['out_dir']) / 'manifest.json'
    manifest = {
        'version': 1,
        'mode': 'dry-run',
        'base_pin': ctx['base_pin'],
        'merged_pin': ctx['merged_pin'],
        'merged_path': str(ctx['merged_path']),
        'branch_ids': [b['branch_id'] for b in ctx['branches']],
        'branches': ctx['branches'],
        'distinctPids': ctx['distinctPids'],
        'overlapped': ctx['overlapped'],
        **ctx['overlap'],
        'seams': ctx['seams'],
        'segments': ctx['segments'],
    }
    _write_json_exclusive(manifest_path, manifest)
    return {
        'mode': 'dry-run',
        'manifest_path': str(manifest_path),
        'merged_pin': ctx['merged_pin'],
    }


def make_ffmpeg_executor(
    source_dir: Path | str,
    output_mov: Path | str,
    *,
    ffmpeg_bin: str = 'ffmpeg',
):
    """Build an executor callback plugging merged segments into ffmpeg_edit.render_plan_ffmpeg."""
    def _execute(ctx: dict) -> dict:
        render = ffmpeg_edit.render_plan_ffmpeg(
            Path(source_dir),
            ctx['segments'],
            Path(output_mov),
            ffmpeg_bin=ffmpeg_bin,
        )
        return {'mode': 'ffmpeg', **render}

    return _execute


def make_blender_executor(
    blender_bin: Path | str,
    rough_path: Path | str,
    out_blend_path: Path | str,
    check_json_path: Path | str,
    *,
    script_path: Path | str | None = None,
    run: bool = False,
):
    """Build an executor callback plugging the merged plan into media/edit_apply.py."""
    script = Path(script_path) if script_path is not None else Path(__file__).resolve().parent / 'edit_apply.py'

    def _execute(ctx: dict) -> dict:
        compiled_plan = ctx.get('compiled_plan')
        _require(
            compiled_plan is not None,
            'Merged operation count exceeds edit_plan.MAX_OPERATIONS; cannot emit single edit_plan JSON',
        )
        plan_path = Path(ctx['out_dir']) / 'merged_plan.json'
        _write_json_exclusive(plan_path, compiled_plan)
        req = edit_apply.validate_apply_request(
            rough_path,
            plan_path,
            out_blend_path,
            check_json_path,
        )
        argv = edit_apply.build_blender_argv(
            blender_bin,
            script,
            req['rough_path'],
            req['plan_json_path'],
            req['out_blend_path'],
            req['check_json_path'],
        )
        result = {
            'mode': 'blender-apply',
            'plan_path': str(plan_path),
            'plan_sha256': req['plan_sha256'],
            'argv': argv,
            'executed': False,
        }
        if run:
            proc = run_blender_bounded(argv)
            if proc.returncode != 0:
                raise RuntimeError(f'Blender apply failed ({proc.returncode}): {proc.stderr.strip()}')
            # Exit 0 is not proof: require the reopened readback recorded in check.json and matching pins.
            check = read_verified_check(req['check_json_path'], req['out_blend_path'], req['plan_sha256'])
            result.update(executed=True, outBlendSha256=check['outBlendSha256'], reopenedVerified=True)
        return result

    return _execute


def _unpack_args(base_snapshot, branch_specs, out_dir, executor):
    """Accept either (base_snapshot, branch_specs, out_dir, executor=None) or a single config dict."""
    if (
        type(base_snapshot) is dict
        and branch_specs is None
        and out_dir is None
        and {'base_snapshot', 'branch_specs', 'out_dir'} <= set(base_snapshot.keys())
    ):
        cfg = base_snapshot
        allowed = {'base_snapshot', 'branch_specs', 'out_dir', 'executor'}
        extra = set(cfg.keys()) - allowed
        _require(not extra, f'Unexpected config keys: {sorted(extra)}')
        return cfg['base_snapshot'], cfg['branch_specs'], cfg['out_dir'], cfg.get('executor', executor)
    return base_snapshot, branch_specs, out_dir, executor


def run_collaborative_merge(
    base_snapshot=None,
    branch_specs=None,
    out_dir=None,
    executor=None,
) -> dict:
    """Run concurrent branch workers, verify fail-closed merge, and invoke optional executor."""
    base_snapshot, branch_specs, out_dir, executor = _unpack_args(
        base_snapshot, branch_specs, out_dir, executor
    )

    if executor is not None and not callable(executor):
        raise TypeError('executor must be callable or None')

    # Snapshot base strictly before touching the filesystem or spawning workers.
    base_copy = deepcopy(base_snapshot)
    base_pin = collab_merge.snapshot_digest(base_copy)

    _require(
        type(branch_specs) is list and len(branch_specs) >= 2,
        'branch_specs must be a list of at least 2 branch specifications',
    )
    _require(out_dir is not None and isinstance(out_dir, (str, Path)), 'out_dir must be a Path or str')
    out_str = str(out_dir)
    _require(len(out_str.strip()) > 0 and '\x00' not in out_str, 'out_dir must be a non-empty valid path')

    root = Path(out_dir)
    if root.is_symlink():
        raise ValueError(f'out_dir must not be a symlink: {root}')
    if root.exists() and not root.is_dir():
        raise FileExistsError(f'out_dir exists and is not a directory: {root}')
    root.mkdir(parents=True, exist_ok=True)

    merged_path = root / 'merged.json'
    merged_blend_path = root / 'merged.blend'
    manifest_path = root / 'manifest.json'
    for reserved in (merged_path, merged_blend_path):
        if reserved.is_symlink() or reserved.exists():
            raise FileExistsError(f'Refusing to overwrite existing output: {reserved}')
    if executor is None and (manifest_path.is_symlink() or manifest_path.exists()):
        raise FileExistsError(f'Refusing to overwrite existing manifest: {manifest_path}')

    branch_paths: list[Path] = []
    for idx, spec in enumerate(branch_specs):
        _require(type(spec) is dict, f'branch_specs[{idx}] must be a dict')
        for key in ('branch_id', 'owned_shots', 'owned_span', 'operations'):
            _require(key in spec, f'branch_specs[{idx}] missing required key {key!r}')
        bp = root / _branch_filename(idx)
        if bp.is_symlink() or bp.exists():
            raise FileExistsError(f'Refusing to overwrite existing branch file: {bp}')
        branch_paths.append(bp)

    payloads = []
    for spec in branch_specs:
        worker_spec = {
            'branch_id': spec['branch_id'],
            'base_pin': spec.get('base_pin', base_pin),
            'owned_shots': spec['owned_shots'],
            'owned_span': spec['owned_span'],
            'operations': spec['operations'],
        }
        payloads.append(json.dumps({'base_snapshot': base_copy, 'spec': worker_spec}).encode('utf-8'))
    failures = ffmpeg_edit.run_workers(_WORKER_SCRIPT, payloads, branch_paths, root, SYNTHETIC_HOLD_MS,
                                       timeout=WORKER_TIMEOUT_SECONDS)
    value_errors = []
    runtime_errors = []
    for failure in failures:
        name, _, detail = failure.partition(': ')
        if detail.startswith(_VALUE_ERROR_PREFIX):
            value_errors.append(f"{name.split(' (rc=')[0]}: {detail[len(_VALUE_ERROR_PREFIX):].strip()}")
        else:
            runtime_errors.append(failure)
    if value_errors:
        raise ValueError('Branch worker rejected invalid plan: ' + '; '.join(value_errors))
    if runtime_errors:
        raise RuntimeError('Parallel branch worker failed: ' + '; '.join(runtime_errors))

    workers = [json.loads(bp.read_text(encoding='utf-8')) for bp in branch_paths]
    merge_inputs = [
        {
            'branch_id': w['branch_id'],
            'base_pin': w['base_pin'],
            'owned_shots': w['owned_shots'],
            'owned_span': w['owned_span'],
            'after_snapshot': w['after_snapshot'],
        }
        for w in workers
    ]

    # Fail closed: raises ValueError on conflict, seam collision, stale base_pin, or Bed drift
    # BEFORE merged.json, merged.blend, manifest.json, or executor is ever touched.
    merged = collab_merge.merge_branches(base_copy, merge_inputs)

    # Confirm base_snapshot stayed untouched in memory as well.
    _require(collab_merge.snapshot_digest(base_snapshot) == base_pin, 'base_snapshot mutated during run')

    pids = [w['pid'] for w in workers]
    distinct_pids = len(set(pids)) == len(pids) and all(type(p) is int and p > 0 for p in pids)
    overlap = ffmpeg_edit.overlap_report(workers, SYNTHETIC_HOLD_MS)
    overlapped = overlap['overlapped']
    overlap_seconds = round(overlap['barrierOverlapMs'] / 1000.0, 6)

    branch_summaries = [
        {
            'branch_id': w['branch_id'],
            'path': str(bp),
            'pid': w['pid'],
            'startedMono': w['startedMono'],
            'workEndedMono': w['workEndedMono'],
            'endedMono': w['endedMono'],
            'owned_shots': w['owned_shots'],
            'owned_span': w['owned_span'],
        }
        for w, bp in zip(workers, branch_paths)
    ]

    combined_ops = [op for w in workers for op in w['operations']]
    compiled_plan = None
    if 1 <= len(combined_ops) <= edit_plan.MAX_OPERATIONS:
        candidate = edit_plan.compile_plan(base_copy, combined_ops)
        if edit_plan.verify_snapshot(candidate, merged['merged_snapshot']):
            compiled_plan = candidate

    _write_json_exclusive(merged_path, merged)

    exec_ctx = {
        'out_dir': root,
        'merged_path': merged_path,
        'base_snapshot': deepcopy(base_copy),
        'merged_snapshot': deepcopy(merged['merged_snapshot']),
        'base_pin': merged['base_pin'],
        'merged_pin': merged['merged_pin'],
        'segments': deepcopy(merged['segments']),
        'seams': deepcopy(merged['seams']),
        'operations': deepcopy(combined_ops),
        'compiled_plan': compiled_plan,
        'branches': deepcopy(branch_summaries),
        'distinctPids': distinct_pids,
        'overlapped': overlapped,
        'overlap': overlap,
    }
    exec_fn = _dry_run_executor if executor is None else executor
    exec_result = exec_fn(exec_ctx)

    return {
        'base_pin': merged['base_pin'],
        'merged_pin': merged['merged_pin'],
        'branch_ids': merged['branch_ids'],
        'branches': branch_summaries,
        'distinctPids': distinct_pids,
        **overlap,
        'overlapSeconds': overlap_seconds,
        'seams': merged['seams'],
        'segments': merged['segments'],
        'merged_snapshot': merged['merged_snapshot'],
        'merged_path': str(merged_path),
        'execution': exec_result,
    }
