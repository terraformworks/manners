"""Bounded synthetic briefs. Only the examiner can grant an edit on a copy."""
from secrets import token_hex


BRIEFS = {
    'linger': ('Hold the first shot a fifth of a second longer. Keep the music fixed. Save a copy.', 6),
    'sooner': ('Bring Afterglow in 200 ms sooner. Leave the music alone and save a copy.', -6),
    'unclear': ('Can you improve the timing here?', None),
}


def make_question(case, cut):
    if type(cut) is not int or not 120 <= cut <= 240:
        raise ValueError('Invalid live cut')
    return dict(nonce=token_hex(16), cut=cut, fps=30, total=360,
                tracks=['Ridge followed by Afterglow', 'Fixed music'], request=BRIEFS[case][0])


def grade_proposal(case, question, reply):
    """Return only a checked proposal. A missing or wrong answer cannot fall back to +6."""
    brief, expected = BRIEFS[case]
    cut = question['cut']
    if (question['request'] != brief or type(reply) is not dict or
            reply.get('nonce') != question['nonce']):
        return None
    if expected is None or not 120 <= cut + expected <= 240:
        return {'action': 'hold'} if reply == dict(nonce=question['nonce'], action='hold') else None
    if (set(reply) != {'nonce', 'action', 'next'} or reply['action'] != 'preview' or
            type(reply['next']) is not int or reply['next'] - cut != expected):
        return None
    return dict(action='preview', next=reply['next'])
