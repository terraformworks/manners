"""Pure validation and planning for a 6-frame roll on two selected VSE handles."""
from dataclasses import dataclass

DEFAULT_SPLIT = 180
ROLL_FRAMES = 6
ALLOWED_DELTAS = (-ROLL_FRAMES, ROLL_FRAMES)
TIMELINE_START = 1
TIMELINE_FRAMES = 360
TIMELINE_END = TIMELINE_START + TIMELINE_FRAMES


@dataclass(frozen=True)
class StripInfo:
    name: str
    strip_type: str
    channel: int
    locked: bool
    source: str
    frame_start: int
    frame_duration: int
    frame_final_start: int
    frame_final_end: int
    frame_offset_start: int
    frame_offset_end: int
    select: bool
    select_left: bool
    select_right: bool


@dataclass(frozen=True)
class RollPlan:
    outgoing: str
    incoming: str
    old_cut: int
    new_cut: int
    delta: int = ROLL_FRAMES


def parse_split(raw, delta=ROLL_FRAMES):
    if type(delta) is not int or delta not in ALLOWED_DELTAS:
        raise ValueError('Expected a +/-6 frame roll')
    if type(raw) not in (int, str):
        raise ValueError('Split must be an integer')
    try:
        split = int(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f'Invalid split: {raw}') from exc
    if (str(split) != str(raw).strip() or not 0 < split < TIMELINE_FRAMES or
            not 0 < split + delta < TIMELINE_FRAMES):
        raise ValueError('Both cuts must leave at least one frame on each side')
    return split


def _require(cond, msg):
    if not cond:
        raise ValueError(msg)


def _check_strip_geometry(s):
    _require(s.frame_duration > 0, f'Invalid duration on {s.name}')
    _require(s.frame_final_start < s.frame_final_end, f'Empty span on {s.name}')
    _require(s.frame_offset_start >= 0 and s.frame_offset_end >= 0, f'Negative offset on {s.name}')
    _require(
        s.frame_final_start - s.frame_start == s.frame_offset_start,
        f'Source start drift on {s.name}',
    )
    _require(
        s.frame_start + s.frame_duration - s.frame_final_end == s.frame_offset_end,
        f'Source end drift on {s.name}',
    )


def selected_pair(strips):
    """Read the current cut without assuming there is room for another roll."""
    strips = tuple(strips)
    by_name = {}
    for s in strips:
        _require(isinstance(s, StripInfo), 'Malformed strip')
        _require(all(type(n) is int for n in (
            s.channel, s.frame_start, s.frame_duration, s.frame_final_start, s.frame_final_end,
            s.frame_offset_start, s.frame_offset_end)), 'Invalid strip geometry')
        _require(all(type(flag) is bool for flag in (
            s.select, s.select_left, s.select_right, s.locked)), 'Invalid selection flags')
        _require(all(type(v) is str and v for v in (s.name, s.strip_type, s.source)), 'Invalid strip identity')
        _require(s.name not in by_name, f'Duplicate strip name: {s.name}')
        by_name[s.name] = s
        _check_strip_geometry(s)

    sounds = [s for s in strips if s.strip_type == 'SOUND']
    _require(len(sounds) >= 1 and all(s.locked for s in sounds), 'Audio track must be present and locked')
    for s in sounds:
        _require(
            not (s.select or s.select_left or s.select_right),
            f'Locked audio strip must not be selected: {s.name}',
        )

    outgoing, incoming = [], []
    for s in strips:
        if s.strip_type != 'MOVIE':
            _require(not (s.select or s.select_left or s.select_right), f'Non-movie selected: {s.name}')
            continue
        any_sel = s.select or s.select_left or s.select_right
        if s.locked:
            _require(not any_sel, f'Locked strip selected: {s.name}')
            continue
        _require(not (s.select_left and s.select_right), f'Ambiguous dual handle selection on {s.name}')
        _require(s.select or not any_sel, f'Handle on unselected strip: {s.name}')
        if s.select_right:
            outgoing.append(s)
        elif s.select_left:
            incoming.append(s)
        elif s.select:
            raise ValueError(f'Ambiguous strip selection without handle on {s.name}')

    _require(len(outgoing) == 1 and len(incoming) == 1, 'Need exactly one outgoing right and one incoming left handle')
    out_s, in_s = outgoing[0], incoming[0]
    _require(out_s.name != in_s.name, 'Outgoing and incoming strips must be distinct')
    _require(out_s.channel != in_s.channel, 'Adjacent handles must be on separate channels')
    _require(out_s.frame_final_end == in_s.frame_final_start, 'Selected handles are not adjacent')
    _require(out_s.frame_start == TIMELINE_START and in_s.frame_start == TIMELINE_START, 'Source alignment drift')
    _require(out_s.frame_duration == TIMELINE_FRAMES and in_s.frame_duration == TIMELINE_FRAMES, 'Unexpected clip length')
    return out_s, in_s


def plan_selected_roll(strips, delta=ROLL_FRAMES):
    _require(type(delta) is int and delta in ALLOWED_DELTAS, 'Expected a +/-6 frame roll')
    out_s, in_s = selected_pair(strips)
    old_cut = out_s.frame_final_end
    new_cut = old_cut + delta
    if delta > 0:
        _require(
            out_s.frame_offset_end >= delta
            and new_cut <= out_s.frame_start + out_s.frame_duration
            and new_cut <= TIMELINE_END,
            'Insufficient outgoing tail handle',
        )
        _require(new_cut < in_s.frame_final_end, 'Insufficient incoming duration for roll')
    else:
        _require(
            in_s.frame_offset_start >= -delta
            and new_cut >= in_s.frame_start
            and new_cut >= TIMELINE_START,
            'Insufficient incoming head handle',
        )
        _require(new_cut > out_s.frame_final_start, 'Insufficient outgoing duration for roll')
    return RollPlan(outgoing=out_s.name, incoming=in_s.name, old_cut=old_cut, new_cut=new_cut, delta=delta)


def validate_rolled(before_strips, after_strips, plan):
    _require(
        type(plan) is RollPlan
        and type(plan.outgoing) is str and type(plan.incoming) is str
        and type(plan.old_cut) is int and type(plan.new_cut) is int and type(plan.delta) is int,
        'Malformed roll plan',
    )
    _require(plan_selected_roll(before_strips, delta=plan.delta) == plan, 'Stale or forged roll plan')
    selected_pair(after_strips)
    before = {s.name: s for s in before_strips}
    after = {s.name: s for s in after_strips}
    _require(len(before) == len(before_strips) and len(after) == len(after_strips), 'Duplicate strip name')
    _require(set(before) == set(after), 'Strip set changed during roll')

    for name, b in before.items():
        a = after[name]
        _check_strip_geometry(a)
        _require(
            (a.strip_type, a.channel, a.locked, a.source, a.frame_start, a.frame_duration,
             a.select, a.select_left, a.select_right)
            == (b.strip_type, b.channel, b.locked, b.source, b.frame_start, b.frame_duration,
                b.select, b.select_left, b.select_right),
            f'Unexpected metadata or source drift on {name}',
        )
        if name == plan.outgoing:
            _require(
                a.frame_final_start == b.frame_final_start and a.frame_final_end == plan.new_cut
                and a.frame_offset_start == b.frame_offset_start
                and a.frame_offset_end == b.frame_offset_end - plan.delta,
                f'Outgoing roll mismatch on {name}',
            )
        elif name == plan.incoming:
            _require(
                a.frame_final_start == plan.new_cut and a.frame_final_end == b.frame_final_end
                and a.frame_offset_start == b.frame_offset_start + plan.delta
                and a.frame_offset_end == b.frame_offset_end,
                f'Incoming roll mismatch on {name}',
            )
        else:
            _require(a == b, f'Protected strip changed: {name}')
