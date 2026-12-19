"""Per-frame binary stripe marker (bottom 20px of 640x360) with CRC-8."""
from PIL import Image

W, H, BAND, CELL, MARGIN = 640, 360, 20, 20, 4
CORE = BAND - 2 * MARGIN
SYNC_HI, SYNC_LO = 0xA, 0x5
HI_IDX, LO_IDX = (0, 2, 29, 31), (1, 3, 28, 30)


def _crc8(payload: int) -> int:
    crc = 0xA5
    for byte in ((payload >> 8) & 0xFF, payload & 0xFF):
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if (crc & 0x80) else (crc << 1) & 0xFF
    return crc


def stamp(image: Image.Image, clip: int, frame: int) -> Image.Image:
    if not isinstance(image, Image.Image) or image.size != (W, H):
        raise ValueError("image must be a 640x360 PIL Image")
    if type(clip) is not int or not (1 <= clip <= 15):
        raise ValueError("clip must be int 1..15")
    if type(frame) is not int or not (0 <= frame <= 4095):
        raise ValueError("frame must be int 0..4095")
    out = image.copy() if image.mode == "RGB" else image.convert("RGB")
    payload = (clip << 12) | frame
    word = (SYNC_HI << 28) | (payload << 12) | (_crc8(payload) << 4) | SYNC_LO
    y0 = H - BAND
    for i in range(32):
        color = (255, 255, 255) if ((word >> (31 - i)) & 1) else (0, 0, 0)
        out.paste(color, (i * CELL, y0, (i + 1) * CELL, H))
    return out


def read_marker(image: Image.Image):
    if not isinstance(image, Image.Image) or image.size != (W, H):
        return None
    buf = image.crop((0, H - BAND, W, H)).convert("L").tobytes()
    area = CORE * CORE
    means = [
        sum(sum(buf[y * W + i * CELL + MARGIN : y * W + i * CELL + MARGIN + CORE])
            for y in range(MARGIN, BAND - MARGIN)) / area
        for i in range(32)
    ]
    hi, lo = min(means[i] for i in HI_IDX), max(means[i] for i in LO_IDX)
    if hi - lo < 80.0:
        return None
    mid, guard, word = (hi + lo) * 0.5, (hi - lo) * 0.15, 0
    for m in means:
        if abs(m - mid) < guard:
            return None
        word = (word << 1) | (1 if m > mid else 0)
    if (word >> 28) != SYNC_HI or (word & 0xF) != SYNC_LO:
        return None
    payload = (word >> 12) & 0xFFFF
    if ((word >> 4) & 0xFF) != _crc8(payload):
        return None
    clip, frame = payload >> 12, payload & 0xFFF
    return (clip, frame) if 1 <= clip <= 15 else None
