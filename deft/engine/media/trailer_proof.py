"""Independent verifier for 60s Blender VSE trailer edit JSON snapshots."""

START, FRAMES = 1, 1800
END = START + FRAMES
STRIP_NAMES = frozenset(("Shot1", "Shot2", "Shot3", "Shot4", "Shot5", "Shot6", "Bed"))
STRIP_KEYS = frozenset(("source", "channel", "locked", "span", "offset"))
ROUGH = ((1, 0, 300), (2, 0, 300), (3, 0, 300), (4, 0, 300), (5, 0, 300), (6, 0, 300))
REVIEW = ((1, 0, 150), (4, 30, 330), (3, 60, 330), (2, 0, 360), (5, 0, 360), (6, 0, 360))


def _build_expected(plan):
    expected, cursor = {}, START
    for clip, src_start, src_end in plan:
        end = cursor + (src_end - src_start)
        expected[f"Shot{clip}"] = (f"clip{clip}.mov", clip, False, [cursor, end], src_start)
        cursor = end
    if cursor != END or set(expected) | {"Bed"} != STRIP_NAMES:
        raise ValueError("Invalid trailer plan")
    expected["Bed"] = ("bed.wav", 7, True, [START, END], 0)
    return expected


_BEFORE_EXPECTED = _build_expected(ROUGH)
_AFTER_EXPECTED = _build_expected(REVIEW)


def _match_strip(entry, exp_src, exp_ch, exp_lock, exp_span, exp_off):
    if type(entry) is not dict or set(entry) != STRIP_KEYS:
        return False
    src, ch, lk, sp, off = (
        entry["source"], entry["channel"], entry["locked"], entry["span"], entry["offset"],
    )
    return (
        type(src) is str
        and src == exp_src
        and type(ch) is int
        and ch == exp_ch
        and type(lk) is bool
        and lk is exp_lock
        and type(sp) is list
        and len(sp) == 2
        and type(sp[0]) is int
        and type(sp[1]) is int
        and sp == exp_span
        and type(off) is int
        and off == exp_off
    )


def _check_snapshot(snap, expected):
    if type(snap) is not dict or set(snap) != STRIP_NAMES:
        return False
    return all(_match_strip(snap[name], *spec) for name, spec in expected.items())


def check_trailer(before, after):
    return _check_snapshot(before, _BEFORE_EXPECTED) and _check_snapshot(after, _AFTER_EXPECTED)
