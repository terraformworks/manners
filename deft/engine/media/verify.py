#!/usr/bin/env python3
"""Verify a synthetic 12s 360f 30fps blue-to-red cut and 48kHz 440Hz export."""
from array import array
from fractions import Fraction
import json, math, os, selectors, stat, subprocess, sys, time

FRAMES, SPLIT, FPS, SR, DUR, GRID, TONE_HZ, MARGIN = 360, 186, 30.0, 48000, 12.0, 8, 440.0, 10.0
FRAME_BYTES = GRID * GRID * 3

def _num(val, fn=float):
    try:
        return fn(val)
    except (TypeError, ValueError, ZeroDivisionError):
        return None

def validate_input(path):
    if not path or "\x00" in path or "://" in path: raise ValueError("input must be a local file path")
    st = os.lstat(path)
    if not stat.S_ISREG(st.st_mode) or st.st_size <= 0 or not os.access(path, os.R_OK):
        raise ValueError("input must be a readable non-empty regular file")
    return os.path.abspath(path)

def run_bounded(cmd, timeout=30.0, max_out=3_000_000, max_err=65536):
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    sel, out, err = selectors.DefaultSelector(), bytearray(), bytearray()
    try:
        sel.register(proc.stdout, selectors.EVENT_READ, (out, max_out, "stdout"))
        sel.register(proc.stderr, selectors.EVENT_READ, (err, max_err, "stderr"))
        deadline = time.monotonic() + timeout
        while sel.get_map():
            rem = deadline - time.monotonic()
            if rem <= 0: raise TimeoutError(f"{cmd[0]} timed out")
            for key, _ in sel.select(rem):
                chunk = os.read(key.fd, 65536)
                if not chunk: sel.unregister(key.fileobj); continue
                buf, limit, name = key.data
                if len(buf) + len(chunk) > limit: raise ValueError(f"{cmd[0]} {name} exceeded {limit} bytes")
                buf.extend(chunk)
        return proc.wait(timeout=max(0.0, deadline - time.monotonic())), bytes(out), bytes(err)
    except BaseException as exc:
        proc.kill(); proc.wait()
        if isinstance(exc, subprocess.TimeoutExpired): raise TimeoutError(f"{cmd[0]} timed out") from exc
        raise
    finally:
        sel.close(); proc.stdout.close(); proc.stderr.close()

def _exec(cmd, timeout, max_out):
    rc, out, err = run_bounded(cmd, timeout=timeout, max_out=max_out)
    if rc != 0: raise ValueError(f"{cmd[0]} exit {rc}: {err.decode('utf-8', 'replace').strip()[:160]}")
    return out

def check_video(raw, expected_split=SPLIT):
    errs = [] if len(raw) % FRAME_BYTES == 0 else ["truncated video frame data"]
    n, pix, split, bad = len(raw) // FRAME_BYTES, GRID * GRID, None, []
    for i in range(n):
        f = raw[i * FRAME_BYTES : (i + 1) * FRAME_BYTES]
        mr, mb = sum(f[0::3]) / pix, sum(f[2::3]) / pix
        is_blue, is_red = mb > mr + MARGIN, mr > mb + MARGIN
        if split is None and is_red: split = i
        if (i < expected_split and not is_blue) or (i >= expected_split and not is_red): bad.append(i)
    if n != FRAMES: errs.append(f"frame count {n} != {FRAMES}")
    if split != expected_split: errs.append(f"transition at {split} != {expected_split}")
    if bad: errs.append(f"{len(bad)} invalid color frame(s) (e.g. {','.join(map(str, bad[:5]))})")
    return {"frames": n, "split": split, "bad_frames": len(bad), "errors": errs}

def _win_stats(samples, start, n, coeff):
    s1 = s2 = energy = 0.0
    for x in samples[start : start + n]:
        energy += x * x
        s2, s1 = s1, x + coeff * s1 - s2
    if energy <= 0.0: return 0.0, 0.0
    power = max(0.0, s1 * s1 + s2 * s2 - coeff * s1 * s2)
    return math.sqrt(energy / n) / 32768.0, (2.0 * power) / (n * energy)

def check_audio(pcm, sr=SR, *, expected_split=SPLIT):
    errs = [] if len(pcm) % 2 == 0 else ["truncated audio sample data"]
    samples = array("h"); samples.frombytes(pcm[: len(pcm) - (len(pcm) % 2)])
    if sys.byteorder != "little": samples.byteswap()
    total, dur = len(samples), len(samples) / sr
    if abs(dur - DUR) > 0.1: errs.append(f"audio duration {dur:.3f}s != {DUR:.1f}s")
    win, sw, coeff = sr // 40, sr // 100, 2.0 * math.cos(2.0 * math.pi * TONE_HZ / sr)
    lo, hi = round(0.05 * sr), min(total - round(0.05 * sr), round((DUR - 0.05) * sr))
    all_st = [_win_stats(samples, p, win, coeff) for p in range(lo, hi - win + 1, win)]
    cut_s = expected_split / FPS
    c_lo, c_hi = max(0, round((cut_s - 0.5) * sr)), min(total, round((cut_s + 0.5) * sr))
    cut_st = [_win_stats(samples, p, win, coeff) for p in range(c_lo, c_hi - win + 1, win // 2)]
    cut_s = [math.sqrt(sum(x * x for x in samples[p : p + sw]) / sw) / 32768.0 for p in range(c_lo, c_hi - sw + 1, sw // 2)]
    if not all_st or not cut_st:
        return {"sample_rate": sr, "duration_s": round(dur, 4), "errors": errs + ["insufficient audio"]}
    all_rms, all_pur = [r for r, _ in all_st], [p for _, p in all_st]
    med_rms, min_rms, min_pur = sorted(all_rms)[len(all_rms) // 2], min(all_rms), min(all_pur)
    c_min_rms, c_min_pur = min([r for r, _ in cut_st] + cut_s), min(p for _, p in cut_st)
    floor = max(0.005, 0.5 * med_rms)
    if med_rms < 0.005 or min_rms < floor: errs.append(f"audio dropout/inaudible (min={min_rms:.4f},med={med_rms:.4f})")
    if c_min_rms < floor: errs.append(f"cut audio dropout (min={c_min_rms:.4f},med={med_rms:.4f})")
    if min_pur < 0.75: errs.append(f"non-440Hz audio (purity={min_pur:.3f})")
    if c_min_pur < 0.75: errs.append(f"cut 440Hz discontinuity (purity={c_min_pur:.3f})")
    return {"sample_rate": sr, "duration_s": round(dur, 4), "min_rms": round(min_rms, 4),
            "cut_min_rms": round(c_min_rms, 4), "min_purity_440": round(min_pur, 4),
            "cut_min_purity_440": round(c_min_pur, 4), "errors": errs}

def verify_file(path, timeout=30.0, *, expected_split=SPLIT):
    res = {"pass": False, "frames": 0, "split": None, "errors": []}; errs = res["errors"]
    if type(expected_split) is not int or not 1 <= expected_split < FRAMES:
        errs.append('Invalid expected split')
        return res
    try:
        abs_path = validate_input(path)
        meta = json.loads(_exec(["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-print_format", "json",
            "-show_streams", "-show_format", "-i", abs_path], min(timeout, 15.0), 512_000).decode("utf-8"))
    except (OSError, TimeoutError, ValueError, UnicodeDecodeError) as exc:
        errs.append(str(exc)); return res
    streams = meta.get("streams", []) if isinstance(meta, dict) else []
    v = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v or not a: errs.append("missing video or audio stream"); return res
    avg_fps, r_fps, tb = _num(v.get("avg_frame_rate"), Fraction), _num(v.get("r_frame_rate"), Fraction), _num(v.get("time_base"), Fraction)
    res["fps"], res["time_base"] = (round(float(avg_fps), 4) if avg_fps and avg_fps > 0 else None), v.get("time_base")
    if not avg_fps or abs(float(avg_fps) - FPS) > 0.005: errs.append(f"avg_frame_rate {v.get('avg_frame_rate')} != {int(FPS)}")
    if not r_fps or abs(float(r_fps) - FPS) > 0.005: errs.append(f"r_frame_rate {v.get('r_frame_rate')} != {int(FPS)}")
    if not tb or tb <= 0 or tb > Fraction(1, int(FPS)): errs.append(f"invalid video time_base {v.get('time_base')}")
    if (_num(v.get("width"), int) or 0) <= 0 or (_num(v.get("height"), int) or 0) <= 0: errs.append("invalid video dimensions")
    v_dur = _num(v.get("duration"))
    v_dur = _num(meta.get("format", {}).get("duration")) if v_dur is None else v_dur
    if v_dur is not None and abs(v_dur - DUR) > 0.1: errs.append(f"video duration {v_dur:.3f}s != {DUR:.1f}s")
    probed_sr = _num(a.get("sample_rate"), int) or 0
    if probed_sr != SR: errs.append(f"audio sample_rate {probed_sr} != {SR}")
    v_map, a_map = (f"0:{v['index']}" if "index" in v else "0:v:0"), (f"0:{a['index']}" if "index" in a else "0:a:0")
    try:
        vr = check_video(_exec(["ffmpeg", "-v", "error", "-protocol_whitelist", "file", "-i", abs_path, "-map", v_map,
            "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-vf", f"format=rgb24,scale={GRID}:{GRID}:flags=area",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], timeout, FRAME_BYTES * 2000), expected_split)
        res["frames"], res["split"] = vr["frames"], vr["split"]; errs.extend(vr["errors"])
    except (OSError, TimeoutError, ValueError) as exc: errs.append(f"ffmpeg video failed: {exc}")
    try:
        ar = check_audio(_exec(["ffmpeg", "-v", "error", "-protocol_whitelist", "file", "-i", abs_path, "-map", a_map,
            "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "pipe:1"], timeout, SR * 2 * 30),
            SR, expected_split=expected_split)
        a_errs = ar.pop("errors"); ar["sample_rate"] = probed_sr; res["audio"] = ar; errs.extend(a_errs)
    except (OSError, TimeoutError, ValueError) as exc: errs.append(f"ffmpeg audio failed: {exc}")
    res["pass"] = not errs; return res

def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    res = verify_file(args[0]) if len(args) == 1 else {"pass": False, "frames": 0, "split": None, "errors": ["usage: verify.py <path.mov>"]}
    print(json.dumps(res, separators=(",", ":")))
    return 0 if res["pass"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
