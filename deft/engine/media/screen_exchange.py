"""A one-shot, read-only Cutroom preview on a trusted synthetic test link."""
import base64
from hashlib import sha256
from io import BytesIO
import json
import os
import select
import subprocess as sp
import sys
from time import monotonic

from PIL import Image
from frame_identity import read_marker
from preview_relay import PreviewRelayError, relay_preview
from screen_roll import make_request, valid_reply
from snapshot_json import parse_snapshot


def _frame(root, env, clip, index):
    name = {1: 'ridge.mov', 2: 'afterglow.mov'}[clip]
    raw = sp.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1',
        '-i', name, '-vf', f'select=eq(n\\,{index})', '-frames:v', '1',
        '-threads', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
        cwd=root, env=env, timeout=12)
    with Image.open(BytesIO(raw)) as image:
        if read_marker(image) != (clip, index):
            raise ValueError('Preview source frame mismatch')
    return base64.b64encode(raw).decode('ascii')


def _receive(fd, deadline):
    data = b''
    while len(data) <= 2048:
        remaining = deadline - monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            return None
        chunk = os.read(fd, 2049-len(data))
        if not chunk or monotonic() >= deadline:
            return None
        data += chunk
        if b'\n' in data:
            if len(data) > 2048 or data.count(b'\n') != 1 or not data.endswith(b'\n'):
                return None
            try:
                reply = parse_snapshot(data.decode('utf-8'))
            except (ValueError, RecursionError):
                return None
            # The wire format is one flat object. Do not depend on the
            # interpreter's nesting limit to reject structured payloads.
            if type(reply) is not dict or any(type(v) not in (str, int, bool) for v in reply.values()):
                return None
            return reply
    return None


def read_decision(deadline):
    return _receive(sys.stdin.fileno(), deadline)


def request_review(root, evidence, env, *, stream=False, original=None, proposal=None):
    request = make_request(evidence, original=original)
    # At the earliest affected frame the two versions must show opposite shots.
    cuts = (request['before'], request['after'])
    frame = min(cuts)
    frames = [_frame(root, env, 1 if frame < cut else 2, frame) for cut in cuts]
    fields = dict(request=request, frames=frames)
    if proposal is not None:
        if original is not None or proposal['question']['cut'] != cuts[0] or (
                proposal['decision'] != dict(action='preview', next=cuts[1])):
            raise ValueError('Proposal does not match the active cut')
        fields['proposal'] = proposal
    packet = json.dumps(fields, separators=(',', ':')).encode()
    if stream:
        # The transport forwards two lines and then closes the reviewer's stdin.
        # Pin the exact bytes it will read, including the line terminator.
        packet += b'\n'
    digest = sha256(packet).hexdigest()
    with (root/'screen.json').open('xb') as out:
        out.write(packet)
    start = monotonic()
    deadline = start + 120
    announcement = 'CU_SCREEN ' + digest
    if stream:
        def review(raw, pin):
            print('CU_SCREEN ' + pin, flush=True)
            sys.stdout.buffer.write(raw)
            sys.stdout.buffer.flush()
            return _receive(sys.stdin.fileno(), deadline)

        try:
            line = relay_preview(announcement.encode('ascii'), packet, review, deadline=deadline,
                                 proposal=proposal)
            reply = parse_snapshot(line)
        except PreviewRelayError:
            reply = None
    else:
        print(announcement, flush=True)
        reply = _receive(sys.stdin.fileno(), deadline)
    matched = valid_reply(request, evidence, reply, original=original)
    return dict(matched=matched, packetSha256=digest, frame=frame, currentCut=request['before'],
                proposedCut=request['after'], waitMs=round(1000*(monotonic()-start),2))
