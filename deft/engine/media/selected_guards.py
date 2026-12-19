"""Optional negative-case guards for the synthetic Blender selected-handle roll exam."""
import json

REJECTIONS = (
    ('missing-handle', "edits['Afterglow'].select_left_handle = False; edits['Afterglow'].select = False",
     'Need exactly one outgoing right and one incoming left handle'),
    ('ambiguous-both', "edits['Ridge'].select_left_handle = True",
     'Ambiguous dual handle selection on Ridge'),
    ('locked-movie', "edits['Ridge'].lock = True",
     'Locked strip selected: Ridge'),
    ('unlocked-bed', "edits['Bed'].lock = False",
     'Audio track must be present and locked'),
    ('selected-bed', "edits['Bed'].select = True",
     'Locked audio strip must not be selected: Bed'),
    ('gap', "edits['Ridge'].right_handle -= 1 if edits['Ridge'].right_handle > 2 else -1",
     'Selected handles are not adjacent'),
    ('source-swap', "edits['Ridge'].filepath = '//afterglow.mov'",
     'Unexpected movie sources or spans'),
    ('audio-trim', "edits['Bed'].right_handle -= 1", 'Unexpected audio source or span'),
    ('muted-bed', "edits['Bed'].mute = True", 'Unexpected track state'),
    ('moved-cut', "step = 1 if edits['Ridge'].right_handle <= 8 else -1; edits['Ridge'].right_handle += step; edits['Afterglow'].left_handle += step",
     'Stale roll preview'),
)


def check_rejections(blender, evidence):
    passed = []
    for label, mutation, refusal in REJECTIONS:
        blender('edit', 'original.blend', mutation=mutation, refusal=refusal)
        passed.append(label)
    altered = {**evidence, 'roll': {**evidence['roll'], 'new_cut': 0}}
    roll = evidence['roll']
    opposite = {**evidence, 'roll': {**roll, 'delta': -roll['delta'], 'new_cut': roll['old_cut']-roll['delta']}}
    swapped = {**evidence, 'sources': {**evidence['sources'], 'ridge.mov': '0' * 64}}
    duplicate = b'{"roll":null,' + json.dumps(evidence).encode()[1:]
    for label, payload, refusal in [
        ('missing-preview', b'', 'Missing or oversized roll preview'),
        ('duplicate-preview-key', duplicate, 'Duplicate key in Blender snapshot'),
        ('tampered-cut', json.dumps(altered).encode(), 'Stale roll preview'),
        ('opposite-direction', json.dumps(opposite).encode(), 'Stale roll preview'),
        ('wrong-media-hash', json.dumps(swapped).encode(), 'Preview source mismatch'),
    ]:
        blender('edit', 'original.blend', fault_payload=payload, refusal=refusal)
        passed.append(label)
    return passed
