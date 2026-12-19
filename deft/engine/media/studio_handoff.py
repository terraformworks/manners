"""Read one synthetic Cutroom handoff for a Blender copy. CU lead, 13 Dec 2026.

The browser packet grants nothing. The examiner supplies the SHA-256 pin of the exact
bytes and the named case separately. ValueError means invalid; OSError means I/O failed.
"""
import hmac
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat

from intent import interpret
from roll_brief import BRIEFS

LIMIT = 2048
FIELDS = ('version', 'generation', 'revision', 'before', 'after', 'fps', 'total', 'request', 'waveformSha256')
UUID4 = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
HEX64 = re.compile(r'[0-9a-f]{64}')


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _read_bounded(path):
    # O_NONBLOCK keeps a FIFO from hanging; fstat then rejects it as non-regular.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0))
    try:
        info = os.fstat(fd)
        _require(stat.S_ISREG(info.st_mode), 'Handoff is not a regular file')
        _require(info.st_size <= LIMIT, 'Handoff is too large')
        chunks, total = [], 0
        while chunk := os.read(fd, LIMIT + 1 - total):
            chunks.append(chunk)
            total += len(chunk)
            _require(total <= LIMIT, 'Handoff is too large')
        return b''.join(chunks)
    finally:
        os.close(fd)


def _unique(pairs):
    names = [name for name, _ in pairs]
    _require(len(set(names)) == len(names), 'Duplicate handoff field')
    return dict(pairs)


def _reject_constant(token):
    raise ValueError(f'Non-finite number {token}')


def read_handoff(path: Path, pin: str, case: str) -> dict:
    """Return the verified packet for a trusted pin and case, or raise ValueError."""
    _require(type(pin) is str and HEX64.fullmatch(pin) is not None, 'Pin must be 64 lowercase hex')
    _require(type(case) is str and case in BRIEFS and BRIEFS[case][1] is not None, 'Unknown edit case')
    brief, delta = BRIEFS[case]
    raw = _read_bounded(path)
    _require(hmac.compare_digest(sha256(raw).hexdigest(), pin), 'Handoff does not match the pin')
    try:
        packet = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_reject_constant)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError('Handoff is not strict UTF-8 JSON') from error
    _require(type(packet) is dict and set(packet) == set(FIELDS) and len(packet) == len(FIELDS),
             'Handoff must have exactly the nine contract fields')
    for field, value in (('version', 1), ('revision', 1), ('before', 180), ('fps', 30), ('total', 360),
                         ('after', 180 + delta)):
        _require(type(packet[field]) is int and packet[field] == value, f'Unexpected {field}')
    _require(type(packet['generation']) is str and UUID4.fullmatch(packet['generation']) is not None,
             'Generation must be a lowercase UUID v4')
    _require(type(packet['waveformSha256']) is str and HEX64.fullmatch(packet['waveformSha256']) is not None,
             'Waveform digest must be 64 lowercase hex')
    _require(type(packet['request']) is str and packet['request'] == brief, 'Request differs from the case brief')
    _require(interpret(packet['request']) == delta, 'Brief does not resolve to the case direction')
    return {field: packet[field] for field in FIELDS}
