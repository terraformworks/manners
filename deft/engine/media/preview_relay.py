"""Pure stdlib relay validator between screen_exchange.py and replay/screen-roll.mjs.
No transport, filesystem, subprocess, socket, model or device access; grants no authority.
"""
import base64
import hashlib
import hmac
import json
import math
import re
import struct
import time

MAX_ANNOUNCEMENT_BYTES = 128
MAX_PACKET_BYTES = 2_000_000
MAX_REPLY_BYTES = 2048
ANNOUNCE_RE = re.compile(rb'^CU_SCREEN ([0-9a-f]{64})$')
HEX32_RE = re.compile(r'^[0-9a-f]{32}$')
HEX64_RE = re.compile(r'^[0-9a-f]{64}$')
PNG_B64_RE = re.compile(r'^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$')
REQUEST_KEYS = frozenset(('nonce', 'digest', 'generation', 'before', 'after'))
REPLY_KEYS = REQUEST_KEYS | frozenset(('status', 'revision', 'visible'))


class PreviewRelayError(ValueError):
    """Raised fail-closed on invalid announcement, packet, reply, deadline or cancellation."""


def _require(cond, msg):
    if not cond:
        raise PreviewRelayError(msg)


def _unique_pairs(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise PreviewRelayError(f'Duplicate JSON key: {k}')
        out[k] = v
    return out


def _reject_constant(token):
    raise PreviewRelayError(f'Non-standard JSON constant: {token}')


def _parse_json_strict(raw_bytes):
    try:
        text = raw_bytes.decode('utf-8')
        return json.loads(text, object_pairs_hook=_unique_pairs, parse_constant=_reject_constant)
    except PreviewRelayError:
        raise
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise PreviewRelayError('Malformed JSON') from exc


def _is_cancelled(cancelled):
    if cancelled is None:
        return False
    if type(cancelled) is bool:
        return cancelled
    if hasattr(cancelled, 'is_set') and callable(cancelled.is_set):
        return bool(cancelled.is_set())
    if callable(cancelled):
        return bool(cancelled())
    raise PreviewRelayError('Invalid cancelled predicate')


def _read_clock(now):
    t = now()
    _require(type(t) in (int, float) and math.isfinite(t), 'Invalid clock reading')
    return float(t)


def parse_announcement(line):
    """Parse a single binary `CU_SCREEN <64-lowercase-hex>` line and return the pin."""
    _require(type(line) is bytes and 1 <= len(line) <= MAX_ANNOUNCEMENT_BYTES, 'Invalid announcement line')
    _require(line.count(b'\n') <= 1 and (b'\n' not in line or line.endswith(b'\n')), 'Multi-line announcement')
    body = line[:-1] if line.endswith(b'\n') else line
    match = ANNOUNCE_RE.fullmatch(body)
    _require(match is not None, 'Malformed CU_SCREEN announcement')
    return match.group(1).decode('ascii')


def validate_packet(packet_bytes, pin, *, max_bytes=MAX_PACKET_BYTES, proposal=None):
    """Verify packet size, pinned SHA-256, strict JSON, request bounds and 640x360 PNG frames."""
    _require(type(pin) is str and HEX64_RE.fullmatch(pin) is not None, 'Invalid packet pin')
    _require(type(max_bytes) is int and 1 <= max_bytes <= MAX_PACKET_BYTES, 'Invalid max_bytes')
    _require(type(packet_bytes) is bytes and 1 <= len(packet_bytes) <= max_bytes, 'Packet size out of range')
    actual = hashlib.sha256(packet_bytes).hexdigest()
    _require(hmac.compare_digest(actual, pin), 'Packet hash mismatch')

    packet = _parse_json_strict(packet_bytes)
    fields = {'request', 'frames'} if proposal is None else {'request', 'frames', 'proposal'}
    _require(type(packet) is dict and set(packet) == fields, 'Invalid packet envelope')
    req = packet['request']
    _require(type(req) is dict and set(req) in (REQUEST_KEYS, REQUEST_KEYS | {'original'}),
             'Invalid packet request')
    _require(type(req['nonce']) is str and HEX32_RE.fullmatch(req['nonce']) is not None, 'Invalid nonce')
    _require(type(req['digest']) is str and HEX64_RE.fullmatch(req['digest']) is not None, 'Invalid digest')
    _require(type(req['generation']) is int and req['generation'] >= 1, 'Invalid generation')
    _require(type(req['before']) is int and 120 <= req['before'] <= 240, 'Invalid before split')
    _require(type(req['after']) is int and 120 <= req['after'] <= 240, 'Invalid after split')
    delta = req['after'] - req['before']
    _require(abs(delta) == 6, 'Invalid roll direction or length')
    if proposal is not None:
        # Only the local runner may introduce a proposal. Compare the wire
        # representation too, since Python equates floats and integers.
        _require(type(proposal) is dict and set(proposal) == {'question', 'decision', 'relayMs', 'reusedFrom'}
                 and type(proposal['reusedFrom']) is str and HEX64_RE.fullmatch(proposal['reusedFrom'])
                 and req['generation'] == 1 and 'original' not in req
                 and type(proposal['question']) is dict and proposal['question'].get('cut') == req['before']
                 and proposal['decision'] == dict(action='preview', next=req['after'])
                 and json.dumps(packet['proposal'], sort_keys=True) == json.dumps(proposal, sort_keys=True),
                 'Mismatched repeat proposal')
    if 'original' in req:
        _require(type(req['original']) is int and 120 <= req['original'] <= 240
                 and 120 <= req['original'] + delta <= 240
                 and req['original'] != req['before'] and req['generation'] >= 2, 'Invalid correction history')

    frames = packet['frames']
    _require(type(frames) is list and len(frames) == 2, 'Expected exactly two frames')
    for frame in frames:
        _require(type(frame) is str and PNG_B64_RE.fullmatch(frame) is not None, 'Invalid PNG frame encoding')
        try:
            raw = base64.b64decode(frame, validate=True)
        except ValueError as exc:
            raise PreviewRelayError('Invalid base64 PNG frame') from exc
        _require(len(raw) >= 24 and raw[:8] == b'\x89PNG\r\n\x1a\n' and raw[12:16] == b'IHDR', 'Invalid PNG header')
        _require(struct.unpack('>II', raw[16:24]) == (640, 360), 'Unexpected PNG frame dimensions')
    return packet


def _decode_reply(raw_reply):
    if type(raw_reply) is bytes:
        _require(1 <= len(raw_reply) <= MAX_REPLY_BYTES, 'Reply size out of range')
        _require(raw_reply.count(b'\n') <= 1 and (b'\n' not in raw_reply or raw_reply.endswith(b'\n')), 'Multi-line reply')
        return _parse_json_strict(raw_reply)
    if type(raw_reply) is str:
        raw_bytes = raw_reply.encode('utf-8')
        return _decode_reply(raw_bytes)
    if type(raw_reply) is dict:
        return raw_reply
    raise PreviewRelayError('Unsupported reply type')


def relay_preview(
    announcement_line,
    packet_bytes,
    review,
    *,
    deadline,
    now=time.monotonic,
    cancelled=None,
    max_bytes=MAX_PACKET_BYTES,
    proposal=None,
):
    """Validate announcement & packet, invoke review(packet_bytes, pin) once, return UTF-8 reply line."""
    _require(callable(review), 'review callback must be callable')
    _require(callable(now), 'now clock must be callable')
    _require(type(deadline) in (int, float) and math.isfinite(deadline), 'Invalid deadline')
    _require(not _is_cancelled(cancelled), 'Relay cancelled before review')
    t0 = _read_clock(now)
    _require(t0 < deadline, 'Deadline exceeded before review')

    pin = parse_announcement(announcement_line)
    req = validate_packet(packet_bytes, pin, max_bytes=max_bytes, proposal=proposal)['request']
    _require(not _is_cancelled(cancelled), 'Relay cancelled before review')
    started = _read_clock(now)
    _require(t0 <= started < deadline, 'Invalid review start time')

    raw_reply = review(packet_bytes, pin)

    _require(not _is_cancelled(cancelled), 'Relay cancelled after review')
    t1 = _read_clock(now)
    _require(started <= t1 < deadline, 'Invalid review finish time')

    reply = _decode_reply(raw_reply)
    expected = REPLY_KEYS | {'original'} if 'original' in req else REPLY_KEYS
    _require(type(reply) is dict and set(reply) == expected, 'Invalid reply keys')
    if 'original' in req:
        _require(type(reply['original']) is int and reply['original'] == req['original'],
                 'Reply correction mismatch')
    _require(type(reply['nonce']) is str and reply['nonce'] == req['nonce'], 'Reply nonce mismatch')
    _require(type(reply['digest']) is str and reply['digest'] == req['digest'], 'Reply digest mismatch')
    _require(type(reply['generation']) is int and reply['generation'] == req['generation'], 'Reply generation mismatch')
    _require(type(reply['before']) is int and reply['before'] == req['before'], 'Reply before mismatch')
    _require(type(reply['after']) is int and reply['after'] == req['after'], 'Reply after mismatch')

    status, rev, vis = reply['status'], reply['revision'], reply['visible']
    _require(type(status) is str and status in ('previewed', 'cancelled'), 'Invalid reply status')
    _require(type(rev) is int and rev >= 0, 'Invalid reply revision')
    _require(type(vis) is bool, 'Invalid reply visible flag')
    if status == 'previewed':
        _require(rev == 0 and vis is True, 'Previewed reply requires revision=0 and visible=True')
    else:
        _require(vis is False, 'Cancelled reply requires visible=False')

    canonical = {**req, 'status': status, 'revision': rev, 'visible': vis}
    encoded = (json.dumps(canonical, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')
    _require(len(encoded) <= MAX_REPLY_BYTES and encoded.count(b'\n') == 1, 'Encoded reply out of bounds')
    return encoded
