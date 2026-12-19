"""FFmpeg-backed 6-shot 1800-frame 30fps renderer, parallel branch runner, and verifier.

Track E, 14 Dec 2026. Pure Python 3 stdlib + ffmpeg/ffprobe CLI invocations only.
Runs on macOS (Mac mini) and Linux (Air) without Pillow or Blender.

Track AU, 14 Dec 2026 hardening:
  - Workers run as `python -I -B -c` with cwd=media dir and a minimal env, so nothing in the caller's
    working directory or PYTHON* variables is imported.
  - Workers hold for SYNTHETIC_HOLD_MS after their work. Results report that hold (syntheticHoldMs) next to
    the barrier overlap it produces and the work-only overlap, so overlap is never mistaken for parallel work.
  - Temporary files use random names opened with O_CREAT|O_EXCL|O_NOFOLLOW; ffmpeg writes inside a private
    0700 directory. Worker waits and tool runs are time-bounded, and workers are killed on any failure.
  - verify_output_ffmpeg(expected_segments=...) decodes the first and last frame of each segment and checks
    the clip's top-band colour, catching swapped shots and shifted boundaries.
"""
from __future__ import annotations

from copy import deepcopy
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time

try:
    from . import collab_merge, edit_plan
except ImportError:  # pragma: no cover - direct module import from media/
    import collab_merge  # type: ignore[no-redef]
    import edit_plan  # type: ignore[no-redef]

FPS = 30
WIDTH = 640
HEIGHT = 360
CLIP_FRAMES = 360
TOTAL_FRAMES = 1800
START_FRAME = 1
END_FRAME = START_FRAME + TOTAL_FRAMES
AUDIO_RATE = 48000
AUDIO_DURATION = 60
EXPECTED_AUDIO_SAMPLES = AUDIO_RATE * AUDIO_DURATION

VALID_SHOTS = tuple(f"Shot{i}" for i in range(1, 7))
VALID_SOURCES = tuple(f"clip{i}.mov" for i in range(1, 7))
BED_FILENAME = "bed.wav"

_EDIT_PLAN_KEYS = frozenset(("shot", "source", "timeline_start", "timeline_end", "source_start", "source_end"))
_COLLAB_BASE_KEYS = frozenset(("shot", "source", "start", "end", "sourceStart", "sourceEnd"))
_COLLAB_OPT_KEYS = frozenset(("owner",))

SYNTHETIC_HOLD_MS = 20.0
WORKER_TIMEOUT_SECONDS = 30.0
TOOL_TIMEOUT_SECONDS = 600.0
# Rows of the solid top band below the accent bar (drawbox y=0..150, accent y=24..60).
BAND_ROWS = (90, 140)
# MJPEG q5 plus yuv420 conversion moves flat colours by a few units; palettes are far apart.
COLOR_TOLERANCE = 28

CLIP_PALETTES = (
    ("0x1D4ED8", "0x93C5FD"),
    ("0x0F766E", "0x5EEAD4"),
    ("0x7E22CE", "0xD8B4FE"),
    ("0xB45309", "0xFCD34D"),
    ("0xBE123C", "0xFDA4AF"),
    ("0x15803D", "0x86EFAC"),
)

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
deadline = time.monotonic() + 2.0
while time.monotonic() < deadline:
    if len(list(Path(barrier_dir).glob("ready_*.flag"))) >= total_workers:
        break
    time.sleep(0.005)

started = time.monotonic()
compiled = edit_plan.compile_plan(base_snapshot, spec["operations"])
work_ended = time.monotonic()
# Synthetic hold: makes sibling intervals overlap. Reported as syntheticHoldMs, never as work.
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
        fh.write(json.dumps(branch_record, sort_keys=True, indent=2))
    os.link(tmp_path, out_path)
finally:
    if os.path.lexists(tmp_path):
        os.unlink(tmp_path)
"""


def _is_int(value: object) -> bool:
    return type(value) is int


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _ensure_regular_non_symlink(path: Path, label: str) -> None:
    if path.is_symlink():
        raise ValueError(f"{label} must not be a symlink: {path}")
    if not path.is_file():
        raise FileNotFoundError(f"{label} does not exist as a regular file: {path}")


def _publish_atomic_no_overwrite(tmp_path: Path, dest_path: Path) -> None:
    if dest_path.is_symlink() or dest_path.exists():
        if os.path.lexists(tmp_path):
            os.unlink(tmp_path)
        raise FileExistsError(f"Refusing to overwrite existing path: {dest_path}")
    try:
        os.link(tmp_path, dest_path)
    finally:
        if os.path.lexists(tmp_path):
            os.unlink(tmp_path)


def write_bytes_exclusive(dest: Path, data: bytes) -> None:
    """Publish bytes at dest without overwriting: random temp name, O_EXCL|O_NOFOLLOW, fsync, hard link."""
    dest = Path(dest)
    if dest.is_symlink() or dest.exists():
        raise FileExistsError(f"Refusing to overwrite existing path: {dest}")
    tmp = dest.with_name(f".{dest.name}.{secrets.token_hex(8)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.link(tmp, dest)
    finally:
        if os.path.lexists(tmp):
            os.unlink(tmp)


def _private_workdir(parent: Path, prefix: str) -> Path:
    """A fresh 0700 directory beside the destination, so tool outputs are never reachable by others."""
    return Path(tempfile.mkdtemp(prefix=prefix, dir=parent))


def _run_tool(cmd: list[str], *, binary: bool = False) -> subprocess.CompletedProcess:
    try:
        proc = subprocess.run(cmd, check=False, capture_output=True, text=not binary, timeout=TOOL_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"{cmd[0]} timed out after {TOOL_TIMEOUT_SECONDS}s") from exc
    if proc.returncode != 0:
        err = proc.stderr if not binary else proc.stderr.decode("utf-8", "replace")
        raise RuntimeError(f"{cmd[0]} failed ({proc.returncode}): {err.strip()}")
    return proc


def _normalize_segments(segments: list[dict]) -> list[dict]:
    _require(type(segments) is list and len(segments) == 6, "Expected a list of exactly 6 segments")
    normalized: list[dict] = []
    seen_shots: set[str] = set()
    cursor = START_FRAME

    for idx, seg in enumerate(segments):
        _require(type(seg) is dict, f"Segment {idx} must be a dict")
        keys = frozenset(seg.keys())
        if keys == _EDIT_PLAN_KEYS:
            t_start, t_end = seg["timeline_start"], seg["timeline_end"]
            s_start, s_end = seg["source_start"], seg["source_end"]
        elif _COLLAB_BASE_KEYS <= keys <= (_COLLAB_BASE_KEYS | _COLLAB_OPT_KEYS):
            t_start, t_end = seg["start"], seg["end"]
            s_start, s_end = seg["sourceStart"], seg["sourceEnd"]
        else:
            raise ValueError(f"Segment {idx} has unrecognized schema keys: {sorted(keys)}")

        shot = seg["shot"]
        source = seg["source"]
        _require(type(shot) is str and shot in VALID_SHOTS, f"Segment {idx} has invalid shot: {shot!r}")
        _require(shot not in seen_shots, f"Duplicate shot in segments: {shot}")
        seen_shots.add(shot)

        expected_source = f"clip{shot[4:]}.mov"
        _require(
            type(source) is str and source in VALID_SOURCES and source == expected_source,
            f"Segment {idx} source {source!r} does not match {expected_source!r}",
        )

        _require(
            all(_is_int(v) for v in (t_start, t_end, s_start, s_end)),
            f"Segment {idx} frame bounds must be plain integers (no bool/float)",
        )
        _require(t_start == cursor, f"Gap or overlap at frame {cursor} before {shot} (got {t_start})")
        _require(t_start < t_end <= END_FRAME, f"Segment {idx} timeline span [{t_start}, {t_end}) out of bounds")
        _require(
            0 <= s_start < s_end <= CLIP_FRAMES,
            f"Segment {idx} source span [{s_start}, {s_end}) outside [0, {CLIP_FRAMES}]",
        )
        _require(
            (s_end - s_start) == (t_end - t_start),
            f"Segment {idx} source duration ({s_end - s_start}) != timeline duration ({t_end - t_start})",
        )

        cursor = t_end
        normalized.append({
            "shot": shot,
            "source": source,
            "input_index": int(shot[4:]) - 1,
            "timeline_start": t_start,
            "timeline_end": t_end,
            "source_start": s_start,
            "source_end": s_end,
        })

    _require(cursor == END_FRAME, f"Segments must cover [{START_FRAME}, {END_FRAME}), ended at {cursor}")
    return normalized


def generate_synthetic_sources(source_dir: Path, *, ffmpeg_bin: str = "ffmpeg") -> dict:
    """Create 6 distinct 360-frame 30fps 640x360 MJPEG clips and 60s 48kHz bed.wav."""
    root = Path(source_dir)
    if root.is_symlink():
        raise ValueError(f"source_dir must not be a symlink: {root}")
    if root.exists():
        if not root.is_dir():
            raise FileExistsError(f"source_dir exists and is not a directory: {root}")
        if any(root.iterdir()):
            raise FileExistsError(f"source_dir must be empty: {root}")
    else:
        root.mkdir(parents=True, exist_ok=False)

    sources: dict[str, str] = {}
    sha256s: dict[str, str] = {}

    work = _private_workdir(root, ".gen-")
    try:
        _generate_into(root, work, ffmpeg_bin, sources, sha256s)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"sources": sources, "sha256s": sha256s}


def _generate_into(root: Path, work: Path, ffmpeg_bin: str, sources: dict, sha256s: dict) -> None:
    for idx, (bg, accent) in enumerate(CLIP_PALETTES, 1):
        name = f"clip{idx}.mov"
        dest = root / name
        tmp = work / name
        vf = (
            f"drawbox=x=0:y=0:w={WIDTH}:h=150:color={bg}:t=fill,"
            f"drawbox=x=20:y=24:w={idx * 90}:h=36:color={accent}:t=fill,"
            f"drawbox=x=0:y=320:w={WIDTH}:h=40:color={bg}:t=fill"
        )
        cmd = [
            ffmpeg_bin,
            "-v", "error",
            "-n",
            "-f", "lavfi",
            "-i", f"testsrc2=size={WIDTH}x{HEIGHT}:rate={FPS}:duration={CLIP_FRAMES // FPS}",
            "-vf", vf,
            "-r", str(FPS),
            "-frames:v", str(CLIP_FRAMES),
            "-c:v", "mjpeg",
            "-q:v", "5",
            "-an",
            "-f", "mov",
            str(tmp),
        ]
        _run_tool(cmd)
        _publish_atomic_no_overwrite(tmp, dest)
        sources[name] = str(dest)
        sha256s[name] = _sha256_file(dest)

    bed_dest = root / BED_FILENAME
    bed_tmp = work / BED_FILENAME
    bed_cmd = [
        ffmpeg_bin,
        "-v", "error",
        "-n",
        "-f", "lavfi",
        "-i", f"sine=frequency=440:sample_rate={AUDIO_RATE}:duration={AUDIO_DURATION}",
        "-ar", str(AUDIO_RATE),
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-f", "wav",
        str(bed_tmp),
    ]
    _run_tool(bed_cmd)
    _publish_atomic_no_overwrite(bed_tmp, bed_dest)

    sources[BED_FILENAME] = str(bed_dest)
    sha256s[BED_FILENAME] = _sha256_file(bed_dest)


def build_ffmpeg_filtergraph(segments: list[dict], fps: int = 30) -> str:
    """Validate 6 contiguous segments over [1, 1801) and return deterministic filter_complex."""
    _require(_is_int(fps) and fps == FPS, f"fps must be exact integer {FPS}")
    normalized = _normalize_segments(segments)

    parts = [
        f"[{seg['input_index']}:v]trim=start_frame={seg['source_start']}:"
        f"end_frame={seg['source_end']},setpts=PTS-STARTPTS[v{idx}]"
        for idx, seg in enumerate(normalized)
    ]
    concat_inputs = "".join(f"[v{idx}]" for idx in range(len(normalized)))
    parts.append(f"{concat_inputs}concat=n={len(normalized)}:v=1:a=0[vout]")
    return ";".join(parts)


def render_plan_ffmpeg(
    source_dir: Path,
    segments: list[dict],
    output_mov: Path,
    *,
    ffmpeg_bin: str = "ffmpeg",
) -> dict:
    """Render 6-shot edit plan + locked bed.wav into a new MOV file atomically."""
    root = Path(source_dir)
    dest = Path(output_mov)

    if dest.is_symlink() or dest.exists():
        raise FileExistsError(f"Refusing to overwrite existing or symlink output: {dest}")
    if dest.parent.is_symlink() or not dest.parent.is_dir():
        raise ValueError(f"Invalid output parent directory: {dest.parent}")
    if root.is_symlink() or not root.is_dir():
        raise ValueError(f"Invalid source_dir: {root}")

    for name in (*VALID_SOURCES, BED_FILENAME):
        _ensure_regular_non_symlink(root / name, f"source {name}")

    filtergraph = build_ffmpeg_filtergraph(segments, fps=FPS)
    work = _private_workdir(dest.parent, ".render-")
    tmp = work / "render.mov"
    cmd = [ffmpeg_bin, "-v", "error", "-n"]
    for name in VALID_SOURCES:
        cmd.extend(["-i", str(root / name)])
    cmd.extend(["-i", str(root / BED_FILENAME)])
    cmd.extend([
        "-filter_complex", filtergraph,
        "-map", "[vout]",
        "-map", "6:a:0",
        "-r", str(FPS),
        "-frames:v", str(TOTAL_FRAMES),
        "-c:v", "mjpeg",
        "-q:v", "5",
        "-c:a", "pcm_s16le",
        "-ar", str(AUDIO_RATE),
        "-f", "mov",
        str(tmp),
    ])

    started = time.monotonic()
    try:
        _run_tool(cmd)
        _publish_atomic_no_overwrite(tmp, dest)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)

    return {
        "output": str(dest),
        "sha256": _sha256_file(dest),
        "bytes": dest.stat().st_size,
        "frames": TOTAL_FRAMES,
        "elapsedMs": elapsed_ms,
    }


def _decode_pcm_s16le(media_path: Path, ffmpeg_bin: str) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-v", "error",
        "-i", str(media_path),
        "-vn",
        "-map", "0:a:0",
        "-f", "s16le",
        "-acodec", "pcm_s16le",
        "pipe:1",
    ]
    return _run_tool(cmd, binary=True).stdout


def _hex_rgb(value: str) -> tuple[int, int, int]:
    n = int(value[2:], 16)
    return (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF


def _decode_frame_rgb(media_path: Path, index: int, ffmpeg_bin: str) -> bytes:
    """Decode one zero-based output frame as packed rgb24 (WIDTH x HEIGHT x 3 bytes)."""
    cmd = [
        ffmpeg_bin,
        "-v", "error",
        "-i", str(media_path),
        "-map", "0:v:0",
        "-vf", f"select=eq(n\\,{index})",
        "-frames:v", "1",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "pipe:1",
    ]
    data = _run_tool(cmd, binary=True).stdout
    _require(len(data) == WIDTH * HEIGHT * 3, f"Frame {index} decoded to {len(data)} bytes, expected {WIDTH * HEIGHT * 3}")
    return data


def _band_mean(frame: bytes) -> tuple[float, float, float]:
    """Mean RGB of the solid top-band rows, full width."""
    total = [0, 0, 0]
    rows = range(*BAND_ROWS)
    for y in rows:
        row = frame[y * WIDTH * 3:(y + 1) * WIDTH * 3]
        total[0] += sum(row[0::3])
        total[1] += sum(row[1::3])
        total[2] += sum(row[2::3])
    count = len(rows) * WIDTH
    return total[0] / count, total[1] / count, total[2] / count


def _nearest_clip(mean: tuple[float, float, float]) -> tuple[int, float]:
    """Return (1-based clip number, max channel distance) for the closest palette band colour."""
    best = None
    for idx, (bg, _) in enumerate(CLIP_PALETTES, 1):
        distance = max(abs(m - c) for m, c in zip(mean, _hex_rgb(bg)))
        if best is None or distance < best[1]:
            best = (idx, distance)
    return best


def verify_segment_frames(output_mov: Path, expected_segments: list[dict], *, ffmpeg_bin: str = "ffmpeg") -> list[dict]:
    """Check the first and last frame of every expected segment shows that segment's clip.

    Identifies the clip by its top-band palette colour, so swapped shots and boundaries shifted by even one
    frame fail. It cannot see a wrong source offset inside a clip, because the band colour is constant.
    """
    checks = []
    for seg in _normalize_segments(expected_segments):
        clip = seg["input_index"] + 1
        for frame_1based in (seg["timeline_start"], seg["timeline_end"] - 1):
            mean = _band_mean(_decode_frame_rgb(Path(output_mov), frame_1based - START_FRAME, ffmpeg_bin))
            seen, distance = _nearest_clip(mean)
            _require(
                seen == clip and distance <= COLOR_TOLERANCE,
                f"Frame {frame_1based} shows clip{seen} (distance {distance:.1f}), expected clip{clip} for {seg['shot']}",
            )
            checks.append({"frame": frame_1based, "shot": seg["shot"], "clip": clip, "distance": round(distance, 2)})
    return checks


def verify_output_ffmpeg(
    output_mov: Path,
    expected_bed_wav: Path,
    *,
    expected_segments: list[dict] | None = None,
    ffprobe_bin: str = "ffprobe",
    ffmpeg_bin: str = "ffmpeg",
) -> dict:
    """Independently verify video geometry/frame count, exact PCM audio identity and, when expected_segments
    is given, which clip appears at every segment boundary."""
    out = Path(output_mov)
    bed = Path(expected_bed_wav)
    _ensure_regular_non_symlink(out, "output_mov")
    _ensure_regular_non_symlink(bed, "expected_bed_wav")
    if expected_segments is not None:
        _normalize_segments(expected_segments)  # Validate before spending any decode time.

    v_probe = _run_tool([
        ffprobe_bin,
        "-v", "error",
        "-count_frames",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,avg_frame_rate,nb_read_frames,nb_frames",
        "-of", "json",
        str(out),
    ])
    v_streams = json.loads(v_probe.stdout).get("streams", [])
    _require(len(v_streams) == 1, f"Expected 1 video stream, got {len(v_streams)}")
    vs = v_streams[0]

    width = int(vs["width"])
    height = int(vs["height"])
    _require(width == WIDTH and height == HEIGHT, f"Unexpected video dimensions: {width}x{height}")

    rate_raw = vs.get("r_frame_rate") or vs.get("avg_frame_rate") or ""
    _require(bool(rate_raw) and Fraction(rate_raw) == Fraction(FPS, 1), f"Unexpected fps: {rate_raw!r}")

    frames_raw = vs.get("nb_read_frames")
    if not (frames_raw is not None and str(frames_raw).isdigit()):
        frames_raw = vs.get("nb_frames")
    _require(frames_raw is not None and str(frames_raw).isdigit(), f"Missing frame count: {frames_raw!r}")
    frame_count = int(frames_raw)
    _require(frame_count == TOTAL_FRAMES, f"Expected {TOTAL_FRAMES} video frames, got {frame_count}")

    a_probe = _run_tool([
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=sample_rate,channels",
        "-of", "json",
        str(out),
    ])
    a_streams = json.loads(a_probe.stdout).get("streams", [])
    _require(len(a_streams) == 1, f"Expected 1 audio stream, got {len(a_streams)}")
    sample_rate = int(a_streams[0]["sample_rate"])
    channels = int(a_streams[0]["channels"])
    _require(sample_rate == AUDIO_RATE, f"Expected {AUDIO_RATE} Hz audio, got {sample_rate}")
    _require(channels in (1, 2), f"Unexpected audio channel count: {channels}")

    out_pcm = _decode_pcm_s16le(out, ffmpeg_bin)
    bed_pcm = _decode_pcm_s16le(bed, ffmpeg_bin)
    bytes_per_sample = 2 * channels
    _require(len(out_pcm) % bytes_per_sample == 0, "Decoded PCM length is not sample-aligned")
    sample_count = len(out_pcm) // bytes_per_sample
    _require(
        sample_count == EXPECTED_AUDIO_SAMPLES,
        f"Expected {EXPECTED_AUDIO_SAMPLES} audio samples, got {sample_count}",
    )
    _require(out_pcm == bed_pcm, "Rendered audio PCM does not match expected bed.wav byte-for-byte")

    segment_checks = (verify_segment_frames(out, expected_segments, ffmpeg_bin=ffmpeg_bin)
                      if expected_segments is not None else None)

    return {
        "ok": True,
        "output": str(out),
        "width": width,
        "height": height,
        "fps": FPS,
        "frames": frame_count,
        "sampleRate": sample_rate,
        "channels": channels,
        "audioSamples": sample_count,
        "audioSha256": hashlib.sha256(out_pcm).hexdigest(),
        "audioMatches": True,
        # None means shot content was not checked; callers must not report it as verified.
        "segmentFramesChecked": len(segment_checks) if segment_checks is not None else None,
        "segmentChecks": segment_checks,
    }


def _branch_filename(index: int) -> str:
    if index < 26:
        return f"branch_{chr(ord('a') + index)}.json"
    return f"branch_{index}.json"


MEDIA_DIR = str(Path(__file__).resolve().parent)


def worker_env() -> dict:
    """Minimal environment for worker interpreters: no PYTHON* variables, no inherited secrets."""
    env = {"PATH": "/usr/bin:/bin"}
    if os.environ.get("TMPDIR"):
        env["TMPDIR"] = os.environ["TMPDIR"]
    return env


def worker_argv(script: str, *args: str) -> list[str]:
    """Isolated interpreter: -I drops the current directory from sys.path and ignores PYTHON* variables."""
    return [sys.executable, "-I", "-B", "-c", script, *args]


def spawn_worker(script: str, *args: str) -> subprocess.Popen:
    return subprocess.Popen(
        worker_argv(script, *args),
        cwd=MEDIA_DIR,
        env=worker_env(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )


def stop_process(proc: subprocess.Popen, *, grace: float = 5.0) -> None:
    """Kill a child's whole process group (falling back to the child) and always reap it."""
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.kill()
            except ProcessLookupError:
                pass
    try:
        proc.communicate(timeout=grace)
    except (subprocess.TimeoutExpired, ValueError, OSError):
        try:
            proc.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            pass


def overlap_report(workers: list[dict], hold_ms: float) -> dict:
    """Honest overlap accounting. barrierOverlapMs includes each worker's synthetic hold; workOverlapMs
    covers only compile work. overlapMs is kept for existing consumers and equals barrierOverlapMs."""
    barrier = min(w["endedMono"] for w in workers) - max(w["startedMono"] for w in workers)
    work = min(w["workEndedMono"] for w in workers) - max(w["startedMono"] for w in workers)
    barrier_ms = round(barrier * 1000.0, 3)
    return {
        "overlapped": barrier > 0,
        "overlapMs": barrier_ms,
        "barrierOverlapMs": barrier_ms,
        "syntheticHoldMs": hold_ms,
        "overlapIncludesSyntheticHold": True,
        "workOverlapped": work > 0,
        "workOverlapMs": round(max(0.0, work) * 1000.0, 3),
    }


def run_workers(script: str, payloads: list[bytes], paths: list[Path], barrier_root: Path,
                hold_ms: float, timeout: float = WORKER_TIMEOUT_SECONDS) -> list[str]:
    """Run one isolated worker per payload concurrently. Returns failure strings; never leaves children."""
    procs: list[tuple[subprocess.Popen, Path]] = []
    failures: list[str] = []
    with tempfile.TemporaryDirectory(prefix=".barrier-", dir=barrier_root) as barrier_dir:
        try:
            for idx, bp in enumerate(paths):
                ready_file = str(Path(barrier_dir) / f"ready_{idx}.flag")
                proc = spawn_worker(script, MEDIA_DIR, str(bp), ready_file, barrier_dir, str(len(paths)), str(hold_ms))
                procs.append((proc, bp))
            # Feed every stdin before waiting so workers run concurrently.
            for (proc, _), payload in zip(procs, payloads):
                assert proc.stdin is not None
                proc.stdin.write(payload)
                proc.stdin.close()
                proc.stdin = None
            deadline = time.monotonic() + timeout
            for proc, bp in procs:
                try:
                    _, stderr = proc.communicate(timeout=max(0.0, deadline - time.monotonic()))
                except subprocess.TimeoutExpired:
                    stop_process(proc)
                    failures.append(f"{bp.name} timed out after {timeout}s")
                    continue
                if proc.returncode != 0:
                    failures.append(f"{bp.name} (rc={proc.returncode}): {stderr.decode('utf-8', 'replace').strip()}")
        finally:
            for proc, _ in procs:
                if proc.returncode is None:
                    stop_process(proc)
    return failures


def run_parallel_branches(base_snapshot: dict, branch_specs: list[dict], out_dir: Path) -> dict:
    """Spawn concurrent isolated Python workers, write branch JSONs, and merge fail-closed."""
    base_copy = deepcopy(base_snapshot)
    base_pin = collab_merge.snapshot_digest(base_copy)
    _require(type(branch_specs) is list and len(branch_specs) >= 2, "Expected at least 2 branch_specs")

    root = Path(out_dir)
    if root.is_symlink():
        raise ValueError(f"out_dir must not be a symlink: {root}")
    root.mkdir(parents=True, exist_ok=True)

    merged_path = root / "merged.json"
    if merged_path.is_symlink() or merged_path.exists():
        raise FileExistsError(f"Refusing to overwrite existing merged output: {merged_path}")

    branch_paths: list[Path] = []
    payloads: list[bytes] = []
    for idx, spec in enumerate(branch_specs):
        _require(type(spec) is dict, f"branch_specs[{idx}] must be a dict")
        for key in ("branch_id", "owned_shots", "owned_span", "operations"):
            _require(key in spec, f"branch_specs[{idx}] missing required key {key!r}")
        bp = root / _branch_filename(idx)
        if bp.is_symlink() or bp.exists():
            raise FileExistsError(f"Refusing to overwrite existing branch file: {bp}")
        branch_paths.append(bp)
        worker_spec = {
            "branch_id": spec["branch_id"],
            "base_pin": spec.get("base_pin", base_pin),
            "owned_shots": spec["owned_shots"],
            "owned_span": spec["owned_span"],
            "operations": spec["operations"],
        }
        payloads.append(json.dumps({"base_snapshot": base_copy, "spec": worker_spec}).encode("utf-8"))

    failures = run_workers(_WORKER_SCRIPT, payloads, branch_paths, root, SYNTHETIC_HOLD_MS)
    if failures:
        raise RuntimeError("Parallel branch worker failed: " + "; ".join(failures))

    workers = [json.loads(bp.read_text(encoding="utf-8")) for bp in branch_paths]
    merge_inputs = [
        {
            "branch_id": w["branch_id"],
            "base_pin": w["base_pin"],
            "owned_shots": w["owned_shots"],
            "owned_span": w["owned_span"],
            "after_snapshot": w["after_snapshot"],
        }
        for w in workers
    ]

    # Fail closed on conflict: raises ValueError before merged.json is ever created.
    merged = collab_merge.merge_branches(base_copy, merge_inputs)

    pids = [w["pid"] for w in workers]
    overlap = overlap_report(workers, SYNTHETIC_HOLD_MS)
    write_bytes_exclusive(merged_path, json.dumps(merged, sort_keys=True, indent=2).encode("utf-8"))

    return {
        "base_pin": merged["base_pin"],
        "merged_pin": merged["merged_pin"],
        "branch_ids": merged["branch_ids"],
        "branches": [
            {
                "branch_id": w["branch_id"],
                "path": str(bp),
                "pid": w["pid"],
                "startedMono": w["startedMono"],
                "workEndedMono": w["workEndedMono"],
                "endedMono": w["endedMono"],
            }
            for w, bp in zip(workers, branch_paths)
        ],
        "distinctPids": len(set(pids)) == len(pids),
        **overlap,
        "seams": merged["seams"],
        "segments": merged["segments"],
        "merged_snapshot": merged["merged_snapshot"],
        "merged_path": str(merged_path),
    }
