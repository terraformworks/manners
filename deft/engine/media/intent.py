"""Propose a six-frame roll for the Ridge/Afterglow preview. No edit authority."""
from fractions import Fraction
import re


_FIRST = r'(?:ridge|(?:the )?(?:first|opening) (?:shot|clip))'
_SECOND = r'(?:afterglow|(?:the )?second (?:shot|clip))'
_BOUNDARY = (
    rf'(?:(?:move|shift|roll|nudge) (?:the )?(?:cut|edit point)'
    rf'|(?:start|cut to) {_SECOND}|bring {_SECOND} in|bring in {_SECOND}'
    rf'|end {_FIRST})'
)
_HOLD = rf'(?:(?:hold (?:on )?|stay on ){_FIRST}|let {_FIRST} (?:run|linger))'
_FRAMES = r'(?:6|six)'
_FIFTH = r'(?:(?:a|one)[ -]fifth of a second|two[ -]tenths of a second|1/5 (?:of a )?second)'
_AMOUNT = (
    rf'(?P<amount>{_FRAMES} frames|{_FIFTH}'
    r'|(?:0?\.[0-9]+|[1-9][0-9]*(?:\.[0-9]+)?) *(?:ms|milliseconds|s|secs?|seconds?))'
)


_RULES = (
    (6, rf'{_BOUNDARY} {_AMOUNT} later'),
    (6, rf'{_BOUNDARY} later by {_AMOUNT}'),
    (-6, rf'{_BOUNDARY} {_AMOUNT} (?:earlier|sooner)'),
    (-6, rf'{_BOUNDARY} (?:earlier|sooner) by {_AMOUNT}'),
    (6, rf'(?:{_HOLD}(?: for)?|make {_FIRST}) {_AMOUNT} longer'),
    (6, rf'(?:{_HOLD} (?:for )?|give {_FIRST} ){_FRAMES} (?:more|extra) frames'),
    (6, rf'{_HOLD} (?:for )?another {_AMOUNT}'),
    (6, rf'(?:extend|lengthen) {_FIRST} by {_AMOUNT}'),
    (-6, rf'make {_FIRST} {_AMOUNT} shorter'),
    (-6, rf'shorten {_FIRST} by {_AMOUNT}'),
    (6, rf'delay (?:the cut|{_SECOND}) by {_AMOUNT}'),
)
_MUSIC = r'(?:the )?(?:music|audio|soundtrack)'
_CONSTRAINTS = (
    rf'(?:keep {_MUSIC} (?:fixed|unchanged|locked)|leave {_MUSIC} (?:alone|unchanged|untouched))',
    r'save (?:as )?a copy',
    r'show me the change before saving',
)


def _proposal(clause, fps):
    for direction, rule in _RULES:
        match = re.fullmatch(rule, clause)
        if not match:
            continue
        amount = match.groupdict().get('amount')
        if not amount or amount.endswith(' frames'):
            return direction
        if re.fullmatch(_FIFTH, amount):
            return direction if fps == 30 else None
        value, unit = re.fullmatch(r'([0-9.]+) *([a-z]+)', amount).groups()
        seconds = Fraction(value) / (1000 if unit.startswith('m') else 1)
        return direction if seconds * Fraction(fps) == 6 else None
    return None


def interpret(text, fps=30):
    """Return +6, -6 or None. Require one complete request and exact timing."""
    if (not isinstance(text, str) or len(text) > 240 or not text.isascii()
            or not text.isprintable() or type(fps) not in (int, float)
            or not 0 < fps < float('inf')):
        return None
    request = ' '.join(text.lower().split())
    request = re.sub(r'^please,? ', '', request).removesuffix('.')
    delta = None
    seen = set()
    for clause in re.split(r'[.,;] (?:and )?| and ', request):
        constraint = next((c for c in _CONSTRAINTS if re.fullmatch(c, clause)), None)
        if constraint:
            if constraint in seen:
                return None
            seen.add(constraint)
            continue
        if delta is not None:
            return None
        delta = _proposal(clause, fps)
        if delta is None:
            return None
    return delta
