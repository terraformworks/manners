"""Independent verifier for Blender VSE sequence edit JSON snapshots."""

ORIG_SPLIT, START, FRAMES = 180, 1, 360
END = START + FRAMES
STRIP_NAMES = frozenset(("Ridge", "Afterglow", "Bed"))
STRIP_KEYS = frozenset(("span", "channel", "locked", "source"))


def _match_strip(entry, exp_span, exp_ch, exp_lock, exp_src):
    if type(entry) is not dict or set(entry) != STRIP_KEYS:
        return False
    sp, ch, lk, src = entry["span"], entry["channel"], entry["locked"], entry["source"]
    return (
        type(sp) is list
        and len(sp) == 2
        and type(sp[0]) is int
        and type(sp[1]) is int
        and sp == exp_span
        and type(ch) is int
        and ch == exp_ch
        and type(lk) is bool
        and lk is exp_lock
        and type(src) is str
        and src == exp_src
    )


def _check_snapshot(snap, split):
    if type(snap) is not dict or set(snap) != STRIP_NAMES:
        return False
    cut = split + 1
    return (
        _match_strip(snap["Ridge"], [START, cut], 1, False, "ridge.mov")
        and _match_strip(snap["Afterglow"], [cut, END], 2, False, "afterglow.mov")
        and _match_strip(snap["Bed"], [START, END], 3, True, "bed.wav")
    )


def check_edit(before, after, expected_split, *, original_split=ORIG_SPLIT):
    if any(type(n) is not int or not 1 <= n < FRAMES for n in (original_split, expected_split)):
        return False
    return _check_snapshot(before, original_split) and _check_snapshot(after, expected_split)
