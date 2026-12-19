"""Read-only preview snapshot and strict matching for signed six-frame rolls."""
from dataclasses import asdict

if __package__:
    from .selected_cut import plan_selected_roll
else:
    from selected_cut import plan_selected_roll


def _strict_eq(a, b):
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return len(a) == len(b) and all(type(k) is str and k in b and _strict_eq(v, b[k]) for k, v in a.items())
    if type(a) is list:
        return len(a) == len(b) and all(_strict_eq(x, y) for x, y in zip(a, b))
    return a == b


def make_preview(strips, generation, *, delta=6):
    """Build a JSON-safe read-only preview snapshot; never grants edit authority."""
    if type(generation) is not int or generation < 1:
        raise ValueError('generation must be a positive exact integer')
    items = tuple(strips)
    plan = plan_selected_roll(items, delta=delta)
    return {
        'generation': generation,
        'outgoing': plan.outgoing,
        'incoming': plan.incoming,
        'old_cut': plan.old_cut,
        'new_cut': plan.new_cut,
        'delta': plan.delta,
        'strips': [asdict(s) for s in sorted(items, key=lambda s: s.name)],
    }


def matches_preview(saved, live_strips, generation, *, delta=6):
    """Fail-closed strict check that live_strips and generation exactly match saved preview."""
    try:
        live = make_preview(live_strips, generation, delta=delta)
    except Exception:
        return False
    return _strict_eq(saved, live)
