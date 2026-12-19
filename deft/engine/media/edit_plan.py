"""Compile short, constrained edit plans for the six-shot 60 s trailer timeline. Pure stdlib.

CU lead, 14 Dec 2026. Snapshots use the trailer_proof.py schema: Shot1..Shot6 and a locked Bed,
each {source, channel, locked, span, offset}. A shot keeps its source file and channel when it
moves. Text never grants permission to edit; it only proposes a checked plan.

Trim is a roll edit on one boundary. A positive delta lengthens the target and the neighbour gives
up the same frames: the following shot in timeline order (its in-point moves later), or the
preceding shot when the target is last (the target's in-point moves earlier). Total length,
contiguity and the locked Bed never change.
"""
from fractions import Fraction
import json
import re

FPS = 30
START = 1
TOTAL_FRAMES = 1800
END = START + TOTAL_FRAMES
SOURCE_FRAMES = 360
MIN_CLIP_FRAMES = 15
MAX_SINGLE_DELTA = 120
MAX_OPERATIONS = 6

SHOTS = tuple(f'Shot{n}' for n in range(1, 7))
STRIP_NAMES = frozenset(SHOTS + ('Bed',))
STRIP_KEYS = frozenset(('source', 'channel', 'locked', 'span', 'offset'))
BED = {'source': 'bed.wav', 'channel': 7, 'locked': True, 'span': [START, END], 'offset': 0}
OP_KEYS = {'trim': {'op', 'target', 'delta'}, 'move': {'op', 'target', 'where', 'anchor'},
           'swap': {'op', 'target', 'other'}}
TRIM_OPTIONAL_KEYS = frozenset(('mode',))
TRIM_MODES = frozenset(('duration', 'boundary'))
MAP_KEYS = frozenset(('shot', 'source', 'timeline_start', 'timeline_end', 'source_start', 'source_end'))

_SHOT = r'shot ?([1-6])'
_AMOUNT = r'(\d{1,4}(?:\.\d{1,3})?|\.\d{1,3}) ?(frames?|seconds?|secs?|s|ms)'
_LOCKED_WORDS = re.compile(r'\b(?:bed|music|audio|soundtrack|sound|a1)\b')
_TRIMS = (
    (1, 'duration', re.compile(rf'(?:extend|lengthen) {_SHOT} by {_AMOUNT}')),
    (-1, 'duration', re.compile(rf'shorten {_SHOT} by {_AMOUNT}')),
    (None, 'boundary', re.compile(rf'trim {_SHOT} (?:by )?{_AMOUNT} (earlier|later)')),
    (1, 'duration', re.compile(rf'hold {_SHOT} (?:for )?{_AMOUNT} longer')),
    (None, 'duration', re.compile(rf'make {_SHOT} (?:for )?{_AMOUNT} (longer|shorter)')),
)
_MOVE = re.compile(rf'move {_SHOT} (before|after) {_SHOT}')
_SWAP = re.compile(rf'swap {_SHOT} (?:and|with) {_SHOT}')
_SIGN = {'earlier': -1, 'later': 1, 'longer': 1, 'shorter': -1}


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _is_int(value):
    return type(value) is int


def _shot(number):
    return f'Shot{number}'


def _to_frames(number, unit):
    """Convert an exact decimal amount to whole frames at 30 fps, or refuse."""
    value = Fraction(number)
    if unit.startswith('f'):
        frames = value
    elif unit == 'ms':
        frames = value * FPS / 1000
    else:
        frames = value * FPS
    _require(frames.denominator == 1, f'{number} {unit} is not a whole number of frames at {FPS} fps')
    frames = int(frames)
    _require(0 < frames <= MAX_SINGLE_DELTA, f'Trim must be 1..{MAX_SINGLE_DELTA} frames')
    return frames


def parse_clause(text):
    """Parse one constrained edit clause into a structured operation, or raise ValueError."""
    _require(type(text) is str and 0 < len(text) <= 200, 'Expected one short clause')
    _require(text.isascii() and all(ch.isprintable() for ch in text),
             'Control, bidirectional or non-ASCII characters are not allowed')
    clause = ' '.join(text.lower().split()).removesuffix('.')
    _require(_LOCKED_WORDS.search(clause) is None, 'The Bed track is locked and cannot be edited')
    for sign, mode, rule in _TRIMS:
        match = rule.fullmatch(clause)
        if match:
            groups = match.groups()
            direction = sign if sign is not None else _SIGN[groups[3]]
            op = {'op': 'trim', 'target': _shot(groups[0]), 'delta': direction * _to_frames(groups[1], groups[2])}
            if mode == 'boundary':
                op['mode'] = 'boundary'
            return op
    match = _MOVE.fullmatch(clause)
    if match:
        _require(match[1] != match[3], 'A shot cannot move relative to itself')
        return {'op': 'move', 'target': _shot(match[1]), 'where': match[2], 'anchor': _shot(match[3])}
    match = _SWAP.fullmatch(clause)
    if match:
        _require(match[1] != match[2], 'A shot cannot swap with itself')
        return {'op': 'swap', 'target': _shot(match[1]), 'other': _shot(match[2])}
    raise ValueError(f'Unsupported or ambiguous edit clause: {text!r}')


def _check_operation(operation):
    """Validate a structured operation and return a normalized copy."""
    _require(type(operation) is dict and type(operation.get('op')) is str and operation['op'] in OP_KEYS,
             'Unknown operation')
    required = OP_KEYS[operation['op']]
    allowed = required | TRIM_OPTIONAL_KEYS if operation['op'] == 'trim' else required
    _require(required <= set(operation) <= allowed, f"Operation {operation['op']} has unexpected fields")
    names = [operation[k] for k in ('target', 'anchor', 'other') if k in operation]
    _require(all(type(n) is str for n in names), 'Shot names must be strings')
    _require('Bed' not in names, 'The Bed track is locked and cannot be edited')
    _require(all(n in SHOTS for n in names), 'Unknown shot')
    _require(len(set(names)) == len(names), 'An operation must name distinct shots')
    if operation['op'] == 'trim':
        delta = operation['delta']
        _require(_is_int(delta) and delta != 0 and abs(delta) <= MAX_SINGLE_DELTA,
                 f'Trim delta must be a nonzero int within +/-{MAX_SINGLE_DELTA}')
        if 'mode' in operation:
            _require(type(operation['mode']) is str and operation['mode'] in TRIM_MODES,
                     'Trim mode must be duration or boundary')
    if operation['op'] == 'move':
        _require(type(operation['where']) is str and operation['where'] in ('before', 'after'), 'Invalid move')
    return dict(operation)


def rough_snapshot():
    """Return the canonical rough cut: six 300-frame shots in order and the locked Bed."""
    snapshot = {}
    for index, name in enumerate(SHOTS):
        begin = START + 300 * index
        snapshot[name] = {'source': f'clip{index + 1}.mov', 'channel': index + 1, 'locked': False,
                          'span': [begin, begin + 300], 'offset': 0}
    snapshot['Bed'] = dict(BED, span=list(BED['span']))
    return snapshot


def _state(snapshot):
    """Validate a snapshot strictly; return (order, {shot: [source_start, source_end]})."""
    _require(type(snapshot) is dict and set(snapshot) == STRIP_NAMES, 'Snapshot needs exactly Shot1..Shot6 and Bed')
    for name in STRIP_NAMES:
        strip = snapshot[name]
        _require(type(strip) is dict and set(strip) == STRIP_KEYS, f'{name} has unexpected fields')
        span = strip['span']
        _require(type(strip['source']) is str and _is_int(strip['channel']) and type(strip['locked']) is bool
                 and type(span) is list and len(span) == 2 and all(map(_is_int, span))
                 and _is_int(strip['offset']), f'{name} has wrong field types')
    bed = snapshot['Bed']
    _require(bed['source'] == BED['source'] and bed['channel'] == BED['channel'] and bed['locked'] is True
             and bed['span'] == BED['span'] and bed['offset'] == 0, 'The Bed track drifted from its locked state')
    sources = {}
    for number, name in enumerate(SHOTS, 1):
        strip = snapshot[name]
        _require(strip['source'] == f'clip{number}.mov' and strip['channel'] == number and strip['locked'] is False,
                 f'{name} source, channel or lock differs')
        begin, end = strip['span']
        length = end - begin
        _require(MIN_CLIP_FRAMES <= length and 0 <= strip['offset'] and strip['offset'] + length <= SOURCE_FRAMES,
                 f'{name} is outside its source or shorter than {MIN_CLIP_FRAMES} frames')
        sources[name] = [strip['offset'], strip['offset'] + length]
    order = sorted(SHOTS, key=lambda n: snapshot[n]['span'][0])
    cursor = START
    for name in order:
        _require(snapshot[name]['span'][0] == cursor, 'Shots must be contiguous without gaps or overlaps')
        cursor = snapshot[name]['span'][1]
    _require(cursor == END, f'Shots must cover [{START}, {END})')
    return order, sources


def _trim(order, sources, target, delta, mode='duration'):
    position = order.index(target)
    if position < len(order) - 1:
        neighbour = order[position + 1]
        sources[target][1] += delta       # Target out-point (later == +delta == longer).
        sources[neighbour][0] += delta    # Following in-point; the boundary rolls.
    else:
        neighbour = order[position - 1]
        # Last shot's active cut is its in-point:
        # - duration mode: +delta lengthens target (in-point moves earlier by -delta).
        # - boundary mode: +delta ('later') moves cut later (+delta); -delta ('earlier') moves cut earlier (-delta).
        shift = delta if mode == 'boundary' else -delta
        sources[target][0] += shift
        sources[neighbour][1] += shift
    for name in (target, neighbour):
        begin, end = sources[name]
        _require(0 <= begin and end <= SOURCE_FRAMES, f'{name} would leave its 0..{SOURCE_FRAMES} source')
        _require(end - begin >= MIN_CLIP_FRAMES, f'{name} would be shorter than {MIN_CLIP_FRAMES} frames')


def _apply(order, sources, operation):
    op, target = operation['op'], operation['target']
    if op == 'trim':
        _trim(order, sources, target, operation['delta'], operation.get('mode', 'duration'))
        return order
    if op == 'swap':
        changed = list(order)
        i, j = changed.index(target), changed.index(operation['other'])
        changed[i], changed[j] = changed[j], changed[i]
        return changed
    changed = [name for name in order if name != target]
    anchor = changed.index(operation['anchor'])
    changed.insert(anchor if operation['where'] == 'before' else anchor + 1, target)
    _require(changed != order, 'Move does not change the timeline')
    return changed


def _snapshot(order, sources):
    after, frame_map, cursor = {}, [], START
    for name in order:
        begin, end = sources[name]
        number = int(name[4:])
        after[name] = {'source': f'clip{number}.mov', 'channel': number, 'locked': False,
                       'span': [cursor, cursor + end - begin], 'offset': begin}
        frame_map.append({'shot': name, 'source': f'clip{number}.mov', 'timeline_start': cursor,
                          'timeline_end': cursor + end - begin, 'source_start': begin, 'source_end': end})
        cursor += end - begin
    _require(cursor == END, 'Compiled plan does not cover the timeline')
    after = {name: after[name] for name in SHOTS}
    after['Bed'] = dict(BED, span=list(BED['span']))
    return after, frame_map


def compile_plan(base_snapshot, operations):
    """Apply 1..6 operations (dicts or clauses) in order to a validated snapshot."""
    order, sources = _state(base_snapshot)
    _require(type(operations) is list and 1 <= len(operations) <= MAX_OPERATIONS,
             f'Expected 1..{MAX_OPERATIONS} operations')
    normalized = [_check_operation(parse_clause(op) if type(op) is str else op) for op in operations]
    for operation in normalized:
        order = _apply(order, sources, operation)
    after, frame_map = _snapshot(order, sources)
    _state(after)  # The result must satisfy the same strict rules as any input.
    return json.loads(json.dumps({'operations': normalized, 'before': base_snapshot,
                                  'after': after, 'frame_map': frame_map}))


def _check_frame_map(frame_map):
    """Strictly validate every segment of a compiled frame_map before lookup."""
    _require(type(frame_map) is list and len(frame_map) == len(SHOTS), 'Malformed frame map')
    seen = set()
    cursor = START
    for segment in frame_map:
        _require(type(segment) is dict and set(segment) == MAP_KEYS, 'Malformed frame map')
        shot = segment['shot']
        _require(type(shot) is str and shot in SHOTS, 'Malformed frame map shot')
        _require(shot not in seen, 'Duplicate shot in frame map')
        seen.add(shot)
        number = int(shot[4:])
        _require(type(segment['source']) is str and segment['source'] == f'clip{number}.mov',
                 'Malformed frame map source')
        tl_start, tl_end = segment['timeline_start'], segment['timeline_end']
        src_start, src_end = segment['source_start'], segment['source_end']
        _require(all(map(_is_int, (tl_start, tl_end, src_start, src_end))),
                 'Frame map bounds must be integers')
        _require(tl_start == cursor, 'Frame map must be contiguous without gaps or overlaps')
        length = tl_end - tl_start
        _require(length >= MIN_CLIP_FRAMES and src_end - src_start == length,
                 'Malformed frame map segment duration')
        _require(0 <= src_start < src_end <= SOURCE_FRAMES, 'Frame map source range out of bounds')
        cursor = tl_end
    _require(cursor == END, f'Frame map must cover [{START}, {END})')


def expected_source_frame(compiled, frame):
    """Return (clip number, zero-based source frame) shown at a one-based timeline frame."""
    _require(_is_int(frame) and START <= frame < END, f'Frame must be an int in [{START}, {END})')
    _require(type(compiled) is dict and type(compiled.get('frame_map')) is list, 'Missing frame map')
    frame_map = compiled['frame_map']
    _check_frame_map(frame_map)
    for segment in frame_map:
        if segment['timeline_start'] <= frame < segment['timeline_end']:
            return int(segment['shot'][4:]), segment['source_start'] + frame - segment['timeline_start']
    raise ValueError('Frame map does not cover the requested frame')


def _same(a, b):
    """Typed equality: True never equals 1 and 1.0 never equals 1."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return a == b


def verify_snapshot(compiled, observed_after):
    """Return True only if the observed strips equal the compiled result exactly, type for type."""
    if type(compiled) is not dict or type(compiled.get('after')) is not dict:
        return False
    try:
        _state(compiled['after'])
    except ValueError:
        return False
    return _same(observed_after, compiled['after'])
