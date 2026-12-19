"""Stdlib timeline grader comparing decoded (clip_id, source_frame) tuples to an edit list."""

MAX_DETAILS = 10


def _is_nonneg_int(val):
    return isinstance(val, int) and not isinstance(val, bool) and val >= 0


def _expected_length(edits):
    if not isinstance(edits, list) or not edits:
        return None, "edits must be a non-empty list"
    count = 0
    for idx, edit in enumerate(edits):
        if not isinstance(edit, dict):
            return None, f"edits[{idx}] must be a dict"
        for key in ("clip", "start", "end"):
            if key not in edit or not _is_nonneg_int(edit[key]):
                return None, f"edits[{idx}].{key} must be a non-negative int"
        clip, start, end = edit["clip"], edit["start"], edit["end"]
        if end <= start:
            return None, f"edits[{idx}] end ({end}) must exceed start ({start})"
        count += end - start
    return count, None


def _is_valid_frame(obs):
    return (
        isinstance(obs, tuple)
        and len(obs) == 2
        and _is_nonneg_int(obs[0])
        and _is_nonneg_int(obs[1])
    )


def grade_timeline(edits, observed):
    """Compare decoded [(clip_id, source_frame) | None] against [{clip, start, end}]."""
    exp_len, err = _expected_length(edits)
    actual_len = len(observed) if isinstance(observed, list) else 0
    if err is not None:
        return {
            "pass": False,
            "expectedFrames": 0,
            "actualFrames": actual_len,
            "mismatches": 1,
            "details": [{"reason": err}],
        }
    if not isinstance(observed, list):
        return {
            "pass": False,
            "expectedFrames": exp_len,
            "actualFrames": 0,
            "mismatches": 1,
            "details": [{"reason": "observed must be a list"}],
        }

    act_len = len(observed)
    expected = ((edit["clip"], frame) for edit in edits
                for frame in range(edit["start"], edit["end"]))
    mismatches = 0
    details = []

    for i, obs in enumerate(observed):
        if i >= exp_len:
            valid = obs is None or _is_valid_frame(obs)
            reason = "extra tail" if valid else "malformed extra tail"
            exp_val, obs_val = None, obs if valid else repr(obs)
        else:
            exp_val = next(expected)
            if obs is None:
                reason, obs_val = "missing frame", None
            elif not _is_valid_frame(obs):
                reason, obs_val = "malformed frame", repr(obs)
            elif obs == exp_val:
                continue
            elif obs[0] != exp_val[0]:
                reason, obs_val = "wrong clip", obs
            else:
                reason, obs_val = "wrong source frame", obs

        mismatches += 1
        if len(details) < MAX_DETAILS:
            details.append({"frame": i, "expected": exp_val, "observed": obs_val, "reason": reason})

    # Count a missing suffix arithmetically. Only materialize its diagnostic prefix.
    mismatches += max(0, exp_len - act_len)
    for i in range(act_len, min(exp_len, act_len + MAX_DETAILS - len(details))):
        details.append({"frame": i, "expected": next(expected), "observed": None, "reason": "truncated"})

    return {
        "pass": mismatches == 0,
        "expectedFrames": exp_len,
        "actualFrames": act_len,
        "mismatches": mismatches,
        "details": details,
    }
