"""Pure stdlib post-edit summary validator for synthetic Blender rolls."""
import re

if __package__:
    from .sequence_proof import FRAMES, check_edit
else:
    from sequence_proof import FRAMES, check_edit

SHA256_RE = re.compile(r'^[0-9a-f]{64}$')
DELTAS = (-6, 6)
MIN_CUT, MAX_CUT = 120, 240
FROZEN_FRAME = 72
TIMELINE_KEYS = {'pass', 'expectedFrames', 'actualFrames', 'mismatches', 'details'}


def _is_int(v):
    return type(v) is int


def _is_sha256(v):
    return type(v) is str and bool(SHA256_RE.fullmatch(v))


def _in_handles(cut, delta):
    return _is_int(cut) and MIN_CUT <= cut <= MAX_CUT and MIN_CUT <= cut + delta <= MAX_CUT


def _valid_export(report, after):
    decode = report.get('decode')
    if (
        type(decode) is not dict
        or decode.get('pass') is not True
        or decode.get('frames') != FRAMES
        or not _is_int(decode.get('frames'))
        or decode.get('split') != after
        or not _is_int(decode.get('split'))
        or decode.get('errors') != []
    ):
        return False

    tl = report.get('timeline')
    if (
        type(tl) is not dict
        or set(tl) != TIMELINE_KEYS
        or tl.get('pass') is not True
        or tl.get('expectedFrames') != FRAMES
        or not _is_int(tl.get('expectedFrames'))
        or tl.get('actualFrames') != FRAMES
        or not _is_int(tl.get('actualFrames'))
        or tl.get('mismatches') != 0
        or not _is_int(tl.get('mismatches'))
        or tl.get('details') != []
    ):
        return False

    frozen = report.get('frozenControl')
    if (
        type(frozen) is not dict
        or set(frozen) != TIMELINE_KEYS
        or frozen.get('pass') is not False
        or frozen.get('expectedFrames') != FRAMES
        or not _is_int(frozen.get('expectedFrames'))
        or frozen.get('actualFrames') != FRAMES
        or not _is_int(frozen.get('actualFrames'))
        or frozen.get('mismatches') != 1
        or not _is_int(frozen.get('mismatches'))
    ):
        return False
    details = frozen.get('details')
    if type(details) is not list or len(details) != 1 or type(details[0]) is not dict:
        return False
    d0 = details[0]
    if set(d0) != {'frame', 'expected', 'observed', 'reason'}:
        return False
    if not _is_int(d0['frame']) or d0['frame'] != FROZEN_FRAME or d0['reason'] != 'wrong source frame':
        return False
    for key, index in [('expected', FROZEN_FRAME), ('observed', FROZEN_FRAME - 1)]:
        pair = d0[key]
        clip = 1 if index < after else 2
        if type(pair) not in (tuple, list) or not all(map(_is_int, pair)) or tuple(pair) != (clip, index):
            return False
    return True


def _valid_screen(screen, before, after):
    return (
        type(screen) is dict
        and screen.get('matched') is True
        and _is_sha256(screen.get('packetSha256'))
        and _is_int(screen.get('currentCut'))
        and screen['currentCut'] == before
        and _is_int(screen.get('proposedCut'))
        and screen['proposedCut'] == after
        and _is_int(screen.get('frame'))
        and screen['frame'] == min(before, after)
    )


def _valid_correction(corr, report, before, after, delta, gen, original_control, active_control):
    if type(corr) is not dict:
        return False
    orig = corr.get('original')
    if (
        report.get('correctedPreserved') is not True
        or corr.get('rearmed') is not True
        or corr.get('source') != 'corrected.blend'
        or not _in_handles(orig, delta)
        or orig == before
        or not _is_int(corr.get('supersededTarget'))
        or corr['supersededTarget'] != orig + delta
        or not _is_int(corr.get('corrected'))
        or corr['corrected'] != before
        or not _is_int(corr.get('proposed'))
        or corr['proposed'] != after
        or not _is_int(corr.get('generation'))
        or corr['generation'] != gen
        or gen < 2
        or not _is_sha256(corr.get('originalSha256'))
        or not _is_sha256(corr.get('correctedSha256'))
        or corr['originalSha256'] == corr['correctedSha256']
    ):
        return False
    return check_edit(original_control, active_control, before, original_split=orig)


def verified_summary(report, original_control, active_control, reviewed):
    """Validate synthetic Blender roll report + live snapshots; return neutral summary or None."""
    if type(report) is not dict or 'status' in report:
        return None
    if (
        report.get('originalPreserved') is not True
        or report.get('sequenceVerified') is not True
        or report.get('wrongCutRejected') is not True
        or report.get('previewReadOnly') is not True
        or report.get('editDispatched') is not True
    ):
        return None
    delta = report.get('delta')
    gen = report.get('generation')
    if not _is_int(delta) or delta not in DELTAS or not _is_int(gen) or gen < 1:
        return None

    ctrl, chk = report.get('control'), report.get('check')
    if type(ctrl) is not dict or type(chk) is not dict:
        return None
    before, after = ctrl.get('split'), chk.get('split')
    if not _in_handles(before, delta) or not _is_int(after) or after != before + delta:
        return None

    if not _valid_screen(report.get('screen'), before, after):
        return None
    if not _valid_export(report, after):
        return None
    if not check_edit(active_control, reviewed, after, original_split=before):
        return None

    corr = report.get('correction')
    if corr is not None:
        if not _valid_correction(corr, report, before, after, delta, gen, original_control, active_control):
            return None
        corrected_preserved = True
    else:
        if report.get('correctedPreserved', False) is not False:
            return None
        if original_control is not None and not check_edit(original_control, reviewed, after, original_split=before):
            return None
        corrected_preserved = False

    return {
        'before': before,
        'after': after,
        'delta': delta,
        'frames': FRAMES,
        'originalPreserved': True,
        'correctedPreserved': corrected_preserved,
    }
