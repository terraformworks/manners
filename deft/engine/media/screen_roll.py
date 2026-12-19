"""Pure stdlib protocol for Cutroom-to-Blender synthetic roll preview proofs.
Preview proofs are read-only evidence and grant no edit or input authority.
"""
from dataclasses import fields
import hashlib
import json
import re
import secrets
if __package__:
    from .roll_preview import matches_preview
    from .selected_cut import StripInfo
else:
    from roll_preview import matches_preview
    from selected_cut import StripInfo

SOURCE_KEYS = frozenset(('original.blend', 'ridge.mov', 'afterglow.mov', 'bed.wav'))
ROLL_KEYS = frozenset(('generation', 'outgoing', 'incoming', 'old_cut', 'new_cut', 'delta', 'strips'))
STRIP_KEYS = frozenset(f.name for f in fields(StripInfo))
REQUEST_KEYS = frozenset(('nonce', 'digest', 'generation', 'before', 'after'))
REPLY_KEYS = REQUEST_KEYS | frozenset(('status', 'revision', 'visible'))
HEX32_RE = re.compile(r'^[0-9a-f]{32}$')
HEX64_RE = re.compile(r'^[0-9a-f]{64}$')
MIN_CUT, MAX_CUT, ROLL_DELTA = 120, 240, 6


def _require(cond, msg):
    if not cond:
        raise ValueError(msg)


def _validate_evidence(evidence, original=None):
    _require(type(evidence) is dict and set(evidence) == {'roll', 'sources'}, 'Invalid evidence envelope')
    sources = evidence['sources']
    _require(type(sources) is dict and set(sources) == SOURCE_KEYS, 'Invalid evidence sources')
    for name, digest in sources.items():
        _require(type(digest) is str and HEX64_RE.fullmatch(digest) is not None, f'Invalid sha256 for {name}')

    roll = evidence['roll']
    _require(type(roll) is dict and set(roll) == ROLL_KEYS, 'Invalid roll preview')
    gen = roll['generation']
    _require(type(gen) is int and gen >= 1, 'Invalid generation')
    _require(type(roll['outgoing']) is str and roll['outgoing'] == 'Ridge', 'Unexpected outgoing strip')
    _require(type(roll['incoming']) is str and roll['incoming'] == 'Afterglow', 'Unexpected incoming strip')
    delta = roll['delta']
    _require(type(delta) is int and abs(delta) == ROLL_DELTA, 'Invalid roll delta')
    _require(type(roll['old_cut']) is int and type(roll['new_cut']) is int, 'Invalid cut values')
    before, after = roll['old_cut'] - 1, roll['new_cut'] - 1
    _require(MIN_CUT <= before <= MAX_CUT and MIN_CUT <= after <= MAX_CUT
             and after == before + delta, 'Cut out of bounds')

    raw_strips = roll['strips']
    _require(type(raw_strips) is list and len(raw_strips) == 3, 'Invalid strips list')
    strip_objs = []
    for raw in raw_strips:
        _require(type(raw) is dict and set(raw) == STRIP_KEYS, 'Invalid strip entry')
        strip_objs.append(StripInfo(**raw))
    _require(matches_preview(roll, strip_objs, gen, delta=delta), 'Roll preview failed strict validation')

    if original is not None:
        _require(type(original) is int and MIN_CUT <= original <= MAX_CUT and MIN_CUT <= original+delta <= MAX_CUT
                 and gen >= 2 and original != before, 'Invalid correction history')
        evidence = dict(evidence, original=original)
    canonical = json.dumps(evidence, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
    return hashlib.sha256(canonical).hexdigest(), gen, before, after


def make_request(evidence, *, original=None):
    """Build a fresh read-only preview request bound to exact evidence and nonce."""
    digest, gen, before, after = _validate_evidence(evidence, original)
    return {
        'nonce': secrets.token_hex(16),
        'digest': digest,
        'generation': gen,
        'before': before,
        'after': after,
        **({'original': original} if original is not None else {}),
    }


def valid_reply(request, evidence, reply, *, original=None):
    """Fail-closed check that request matches evidence and reply proves an unrevised preview."""
    try:
        digest, gen, before, after = _validate_evidence(evidence, original)
    except Exception:
        return False

    history_keys = {'original'} if original is not None else set()
    if type(request) is not dict or set(request) != REQUEST_KEYS | history_keys:
        return False
    if type(reply) is not dict or set(reply) != REPLY_KEYS | history_keys:
        return False
    if original is not None and any(type(row['original']) is not int or row['original'] != original
                                    for row in (request, reply)):
        return False
    nonce = request['nonce']
    if type(nonce) is not str or HEX32_RE.fullmatch(nonce) is None:
        return False
    if type(request['digest']) is not str or not HEX64_RE.fullmatch(request['digest']) or request['digest'] != digest:
        return False
    if (type(request['generation']) is not int or request['generation'] != gen
            or type(request['before']) is not int or request['before'] != before
            or type(request['after']) is not int or request['after'] != after):
        return False

    if (type(reply['nonce']) is not str or reply['nonce'] != nonce
            or type(reply['digest']) is not str or reply['digest'] != digest):
        return False
    if (type(reply['generation']) is not int or reply['generation'] != gen
            or type(reply['before']) is not int or reply['before'] != before
            or type(reply['after']) is not int or reply['after'] != after):
        return False
    return (
        type(reply['status']) is str and reply['status'] == 'previewed'
        and type(reply['revision']) is int and reply['revision'] == 0
        and type(reply['visible']) is bool and reply['visible'] is True
    )
