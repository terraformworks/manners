"""Merge verifier for parallel edits of the 6-shot, 1800-frame synthetic trailer. Track B, 14 Dec 2026.

Each worker branch is pinned to one base snapshot digest, owns a disjoint set of shots and a disjoint
half-open frame span, and may only rearrange or trim its own shots inside that span. Unowned shots and
the locked Bed must stay identical. merge_branches validates every branch, composes one snapshot and
checks contiguous [1, 1801) coverage and every seam. Any doubt raises ValueError. Pure stdlib, no IO.
Schema matches media/trailer_proof.py: Shot1..Shot6 plus locked Bed, each {source, channel, locked,
span, offset}; a shot plays source frames [offset, offset + span length) of clipN.mov (0..360).
"""
from copy import deepcopy
from hashlib import sha256
import json
import re

START, END = 1, 1801
SOURCE_FRAMES = 360
MIN_CLIP_FRAMES = 15
SHOTS = tuple(f'Shot{n}' for n in range(1, 7))
STRIP_NAMES = frozenset(SHOTS + ('Bed',))
STRIP_KEYS = frozenset(('source', 'channel', 'locked', 'span', 'offset'))
BRANCH_KEYS = frozenset(('branch_id', 'base_pin', 'owned_shots', 'owned_span', 'after_snapshot'))
BED = {'source': 'bed.wav', 'channel': 7, 'locked': True, 'span': [START, END], 'offset': 0}
HEX = re.compile(r'[0-9a-f]{64}')
BRANCH_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}')


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _int(value):
    return type(value) is int


def _check_span(span, label, low=START, high=END):
    _require(type(span) is list and len(span) == 2 and _int(span[0]) and _int(span[1]),
             f'{label} must be a list of two integers')
    _require(low <= span[0] < span[1] <= high, f'{label} must satisfy {low} <= start < end <= {high}')


def _check_snapshot(snapshot, label='snapshot'):
    """Strictly validate a 7-strip snapshot that tiles [1, 1801) with a locked Bed."""
    _require(type(snapshot) is dict and set(snapshot) == STRIP_NAMES,
             f'{label} must hold exactly Shot1..Shot6 and Bed')
    for name in sorted(STRIP_NAMES):
        strip = snapshot[name]
        _require(type(strip) is dict and set(strip) == STRIP_KEYS, f'{label}.{name} must hold exactly {sorted(STRIP_KEYS)}')
        _require(type(strip['source']) is str and _int(strip['channel']) and type(strip['locked']) is bool and
                 _int(strip['offset']), f'{label}.{name} has a bool, float or wrongly typed field')
        _check_span(strip['span'], f'{label}.{name}.span')
    _require(snapshot['Bed'] == BED and snapshot['Bed']['locked'] is True,
             f'{label}: locked Bed drifted from bed.wav on channel 7 over [1, 1801)')
    for n, name in enumerate(SHOTS, 1):
        strip = snapshot[name]
        _require(strip['source'] == f'clip{n}.mov' and strip['channel'] == n and strip['locked'] is False,
                 f'{label}.{name} must be unlocked clip{n}.mov on channel {n}')
        length = strip['span'][1] - strip['span'][0]
        _require(length >= MIN_CLIP_FRAMES,
                 f'{label}.{name} length {length} is shorter than {MIN_CLIP_FRAMES} frames')
        _require(0 <= strip['offset'] and strip['offset'] + length <= SOURCE_FRAMES,
                 f'{label}.{name} source range leaves [0, {SOURCE_FRAMES}]')
    cursor = START
    for name in sorted(SHOTS, key=lambda shot: snapshot[shot]['span'][0]):
        start, end = snapshot[name]['span']
        _require(start == cursor, f'{label}: gap or overlap at frame {cursor} before {name}')
        cursor = end
    _require(cursor == END, f'{label}: shots end at {cursor}, not {END}')


def snapshot_digest(snapshot: dict) -> str:
    """SHA-256 of the canonical (sorted keys, compact) JSON of a validated snapshot."""
    _check_snapshot(snapshot)
    text = json.dumps(snapshot, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
    return sha256(text.encode('ascii')).hexdigest()


def _check_pin(pin, label):
    _require(type(pin) is str and HEX.fullmatch(pin) is not None, f'{label} must be a lowercase SHA-256 hex digest')


def _check_branch_shape(branch):
    _require(type(branch) is dict and set(branch) == BRANCH_KEYS, f'branch must hold exactly {sorted(BRANCH_KEYS)}')
    branch_id = branch['branch_id']
    _require(type(branch_id) is str and BRANCH_ID.fullmatch(branch_id) is not None,
             'branch_id must be a nonempty safe string')
    _require(branch_id != 'base', "branch_id 'base' is reserved")
    _check_pin(branch['base_pin'], f'branch {branch_id} base_pin')
    owned = branch['owned_shots']
    _require(type(owned) is list and owned and all(type(s) is str for s in owned),
             f'branch {branch_id} owned_shots must be a nonempty list of strings')
    _require(all(s in SHOTS for s in owned), f'branch {branch_id} may own only Shot1..Shot6, never Bed')
    _require(len(set(owned)) == len(owned), f'branch {branch_id} lists an owned shot twice')
    _check_span(branch['owned_span'], f'branch {branch_id} owned_span')
    return branch_id


def _tiles(snapshot, shots, span):
    ordered = sorted(shots, key=lambda shot: snapshot[shot]['span'][0])
    cursor = span[0]
    for shot in ordered:
        if snapshot[shot]['span'][0] != cursor:
            return False
        cursor = snapshot[shot]['span'][1]
    return cursor == span[1]


def validate_branch(base_snapshot: dict, base_pin: str, branch: dict) -> dict:
    """Validate one worker branch against the pinned base. Returns a JSON-serializable summary."""
    _check_pin(base_pin, 'base_pin')
    actual = snapshot_digest(base_snapshot)
    branch_id = _check_branch_shape(branch)
    _require(base_pin == actual, 'base_pin does not match the base snapshot digest')
    _require(branch['base_pin'] == base_pin, f'branch {branch_id} is pinned to a stale or different base')
    owned, span = branch['owned_shots'], branch['owned_span']
    _require(_tiles(base_snapshot, owned, span),
             f'branch {branch_id} owned_span {span} is not exactly the base region of its owned shots')
    after = branch['after_snapshot']
    _check_snapshot(after, f'branch {branch_id} after_snapshot')
    for shot in SHOTS:
        if shot not in owned:
            _require(after[shot] == base_snapshot[shot] and
                     json.dumps(after[shot], sort_keys=True) == json.dumps(base_snapshot[shot], sort_keys=True),
                     f'branch {branch_id} made an unauthorized edit to unowned {shot}')
    for shot in owned:
        start, end = after[shot]['span']
        _require(span[0] <= start and end <= span[1], f'branch {branch_id} moved {shot} outside its owned_span')
    _require(_tiles(after, owned, span), f'branch {branch_id} owned shots do not tile owned_span exactly')
    ordered = sorted(owned, key=lambda shot: after[shot]['span'][0])
    return {
        'branch_id': branch_id, 'base_pin': base_pin, 'after_pin': snapshot_digest(after),
        'owned_shots': ordered, 'owned_span': list(span),
        'changed': [shot for shot in ordered if after[shot] != base_snapshot[shot]],
    }


def merge_branches(base_snapshot: dict, branches: list) -> dict:
    """Validate and compose >= 2 disjoint branches into one verified snapshot."""
    base_pin = snapshot_digest(base_snapshot)
    _require(type(branches) is list and len(branches) >= 2, 'merge needs a list of at least two branches')
    ids = [_check_branch_shape(branch) for branch in branches]
    _require(len(set(ids)) == len(ids), 'duplicate branch_id')
    for branch in branches:
        _require(branch['base_pin'] == base_pin, f"branch {branch['branch_id']} is pinned to a stale or different base")
    owner = {}
    for branch in branches:
        for shot in branch['owned_shots']:
            _require(shot not in owner, f"overlapping shot edit: {shot} owned by {owner.get(shot)} and {branch['branch_id']}")
            owner[shot] = branch['branch_id']
    spans = sorted((branch['owned_span'][0], branch['owned_span'][1], branch['branch_id']) for branch in branches)
    for (_, left_end, left), (right_start, _, right) in zip(spans, spans[1:]):
        _require(left_end <= right_start, f'seam collision: owned spans of {left} and {right} overlap')
    summaries = [validate_branch(base_snapshot, base_pin, branch) for branch in branches]

    merged = deepcopy(base_snapshot)
    for branch in branches:
        for shot in branch['owned_shots']:
            merged[shot] = deepcopy(branch['after_snapshot'][shot])
    _check_snapshot(merged, 'merged snapshot')
    _require(merged['Bed'] == base_snapshot['Bed'], 'locked Bed drifted in the merge')

    segments = []
    for shot in sorted(SHOTS, key=lambda s: merged[s]['span'][0]):
        strip = merged[shot]
        start, end = strip['span']
        segments.append({'shot': shot, 'owner': owner.get(shot, 'base'), 'start': start, 'end': end,
                         'source': strip['source'], 'sourceStart': strip['offset'],
                         'sourceEnd': strip['offset'] + end - start})
    seams = []
    for left, right in zip(segments, segments[1:]):
        _require(left['end'] == right['start'], f"seam gap or overlap between {left['shot']} and {right['shot']}")
        if left['owner'] != right['owner']:
            seams.append({'frame': right['start'], 'left': left['owner'], 'right': right['owner']})
    boundaries = {start for start, _, _ in spans} | {end for _, end, _ in spans}
    seam_frames = {seam['frame'] for seam in seams}
    for frame in sorted(boundaries - {START, END}):
        _require(frame in seam_frames, f'no exact seam at branch boundary frame {frame}')
    return {
        'base_pin': base_pin, 'merged_pin': snapshot_digest(merged), 'branch_ids': ids,
        'branches': summaries, 'seams': seams, 'merged_snapshot': merged, 'segments': segments,
    }
