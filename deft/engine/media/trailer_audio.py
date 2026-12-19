"""Deterministic 60s 48kHz mono s16le synthetic cue bed generator and verifier."""
from array import array
import math, os, stat, sys, wave

SR, FPS, DURATION_S = 48000, 30, 60
CHANNELS, SAMPWIDTH = 1, 2
NFRAMES = SR * DURATION_S
PCM_BYTES = NFRAMES * CHANNELS * SAMPWIDTH
MAX_WAV_BYTES = PCM_BYTES + 65_536
TILE_SAMPLES = SR // 10  # 4800 samples = 0.1s = 3 frames @ 30fps
TILES_PER_BAR = 20       # 2.0s per bar -> 30 bars = 60.0s

# 30 two-second two-voice bars (all frequencies multiples of 10Hz for click-free tiling).
PROGRESSION = (
    (220, 330), (220, 440), (200, 300), (200, 400),
    (160, 240), (160, 320), (180, 270), (200, 300),
    (220, 330), (220, 440), (240, 360), (240, 480),
    (260, 390), (260, 520), (240, 360), (220, 440),
    (260, 390), (260, 520), (300, 450), (300, 600),
    (240, 360), (240, 480), (220, 330), (200, 400),
    (180, 270), (180, 360), (200, 300), (200, 400),
    (220, 330), (220, 440),
)


def _render_tile(f1: int, f2: int) -> bytes:
    w1, w2 = 2.0 * math.pi * f1 / SR, 2.0 * math.pi * f2 / SR
    samples = array(
        "h",
        (
            round(9000.0 * math.sin(w1 * i) + 1800.0 * math.sin(2.0 * w1 * i) + 6500.0 * math.sin(w2 * i))
            for i in range(TILE_SAMPLES)
        ),
    )
    if sys.byteorder != "little":
        samples.byteswap()
    return samples.tobytes()


def generate_pcm() -> bytes:
    cache = {}
    parts = []
    for pair in PROGRESSION:
        tile = cache.get(pair)
        if tile is None:
            tile = _render_tile(*pair)
            cache[pair] = tile
        parts.append(tile * TILES_PER_BAR)
    return b"".join(parts)


def make_bed(path):
    pcm = generate_pcm()
    with open(path, "xb") as fh:
        with wave.open(fh, "wb") as wf:
            wf.setnchannels(CHANNELS)
            wf.setsampwidth(SAMPWIDTH)
            wf.setframerate(SR)
            wf.setnframes(NFRAMES)
            wf.writeframes(pcm)
    return path


def verify_bed(path, pcm_bytes) -> bool:
    if type(pcm_bytes) not in (bytes, bytearray) or len(pcm_bytes) != PCM_BYTES:
        return False
    try:
        p = os.fspath(path)
        if not isinstance(p, str) or not p or "\x00" in p:
            return False
        st = os.lstat(p)
        if not stat.S_ISREG(st.st_mode) or st.st_size <= PCM_BYTES or st.st_size > MAX_WAV_BYTES:
            return False
        with wave.open(p, "rb") as wf:
            if (
                wf.getnchannels() != CHANNELS
                or wf.getsampwidth() != SAMPWIDTH
                or wf.getframerate() != SR
                or wf.getcomptype() != "NONE"
                or wf.getnframes() != NFRAMES
            ):
                return False
            ref_pcm = wf.readframes(NFRAMES + 1)
    except (OSError, TypeError, ValueError, wave.Error, EOFError):
        return False
    return len(ref_pcm) == PCM_BYTES and any(ref_pcm) and ref_pcm == pcm_bytes
