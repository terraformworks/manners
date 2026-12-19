"""Unit tests for pure stdlib media/preview_relay.py."""
import base64
import hashlib
import json
from pathlib import Path
import struct
import sys
import threading
import unittest
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
from preview_relay import PreviewRelayError, parse_announcement, relay_preview, validate_packet


def make_png_b64(width=640, height=360):
    ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    crc = struct.pack('>I', zlib.crc32(b'IHDR' + ihdr) & 0xFFFFFFFF)
    raw = b'\x89PNG\r\n\x1a\n' + struct.pack('>I', len(ihdr)) + b'IHDR' + ihdr + crc
    return base64.b64encode(raw).decode('ascii')


def make_packet(before=180, generation=1, nonce='a' * 32, digest='b' * 64, width=640, height=360):
    req = {'nonce': nonce, 'digest': digest, 'generation': generation, 'before': before, 'after': before + 6}
    png = make_png_b64(width, height)
    packet_bytes = json.dumps({'request': req, 'frames': [png, png]}, separators=(',', ':')).encode('utf-8')
    pin = hashlib.sha256(packet_bytes).hexdigest()
    return b'CU_SCREEN ' + pin.encode('ascii') + b'\n', packet_bytes, pin, req


class PreviewRelayTests(unittest.TestCase):
    def test_repeat_requires_the_locally_checked_proposal(self):
        _, raw, _, req = make_packet()
        proposal = dict(question=dict(cut=180), decision=dict(action='preview', next=186),
                        reusedFrom='a'*64, relayMs=20)
        def check(wire, trusted):
            payload = json.dumps(dict(json.loads(raw), proposal=wire)).encode()
            return validate_packet(payload, hashlib.sha256(payload).hexdigest(), proposal=trusted)
        self.assertEqual(check(proposal, proposal)['request'], req)
        for change in [dict(question=dict(cut=179)), dict(reusedFrom='invalid'),
                       dict(decision=dict(action='preview', next=174)), dict(authorize=True)]:
            changed = {**proposal, **change}
            with self.assertRaises(PreviewRelayError):
                check(changed, changed)
        for other in [None, dict(proposal, reusedFrom='b'*64), dict(proposal, relayMs=20.0)]:
            with self.assertRaises(PreviewRelayError):
                check(proposal, other)

    def test_earlier_roll_and_wrong_direction_reply(self):
        _, raw, _, _ = make_packet(before=150, generation=2)
        packet = json.loads(raw)
        req = packet['request']
        req.update(after=144, original=180)
        payload = json.dumps(packet).encode()
        announcement = b'CU_SCREEN ' + hashlib.sha256(payload).hexdigest().encode()
        def relay(after):
            reply = dict(req, after=after, status='previewed', revision=0, visible=True)
            return relay_preview(announcement, payload, lambda *_: reply, deadline=5, now=lambda:1)
        self.assertEqual(json.loads(relay(144))['after'],144)
        with self.assertRaises(PreviewRelayError):
            relay(156)

    def test_history_must_survive_the_round_trip_exactly(self):
        _, raw, _, _ = make_packet(before=150, generation=2)
        packet = json.loads(raw)
        request = packet['request']
        request['original'] = 180
        def relay(original, change):
            request['original'] = original
            payload = json.dumps(packet).encode()
            announcement = b'CU_SCREEN ' + hashlib.sha256(payload).hexdigest().encode()
            reply = dict(request, status='previewed', revision=0, visible=True)
            change(reply)
            return relay_preview(announcement,payload,lambda *_: reply,deadline=5,now=lambda:1)
        self.assertEqual(json.loads(relay(180,lambda r: None))['original'],180)
        for mutate in [lambda r: r.pop('original'), lambda r: r.update(original=150),
                       lambda r: r.update(original=180.0)]:
            with self.assertRaises(PreviewRelayError):
                relay(180,mutate)
        for old in [119,150,235,True,180.0,None]:
            with self.assertRaises(PreviewRelayError):
                relay(old,lambda r: None)

    def test_valid_previewed_and_explicit_cancelled_reply(self):
        line, pkt, pin, req = make_packet(180, generation=2)
        seen = []

        def review_ok(raw, got_pin):
            seen.append((raw, got_pin))
            return json.dumps({**req, 'status': 'previewed', 'revision': 0, 'visible': True}) + '\n'

        out = relay_preview(line, pkt, review_ok, deadline=10.0, now=lambda: 1.0)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0], (pkt, pin))
        self.assertTrue(out.endswith(b'\n') and out.count(b'\n') == 1)
        self.assertEqual(json.loads(out), {**req, 'status': 'previewed', 'revision': 0, 'visible': True})

        def review_cancel(_raw, _pin):
            return {**req, 'status': 'cancelled', 'revision': 1, 'visible': False}

        out_cancel = relay_preview(line, pkt, review_cancel, deadline=10.0, now=lambda: 1.0)
        self.assertEqual(json.loads(out_cancel), {**req, 'status': 'cancelled', 'revision': 1, 'visible': False})

    def test_rejects_bad_announcements_and_packets(self):
        line, pkt, pin, req = make_packet()
        for bad_line in (
            'CU_SCREEN ' + pin + '\n',
            b'CU_SCREEN ' + pin.upper().encode() + b'\n',
            b'CU_SCREEN ' + pin[:-1].encode() + b'\n',
            b'OTHER ' + pin.encode() + b'\n',
            line + b'extra\n',
        ):
            with self.assertRaises(PreviewRelayError):
                parse_announcement(bad_line)

        # Pin mismatch, size bound, bad PNG dimensions, duplicate keys, bool/float traps
        with self.assertRaises(PreviewRelayError):
            validate_packet(pkt, '0' * 64)
        with self.assertRaises(PreviewRelayError):
            validate_packet(pkt, pin, max_bytes=len(pkt) - 1)

        _, bad_dim_pkt, bad_dim_pin, _ = make_packet(width=320, height=180)
        with self.assertRaises(PreviewRelayError):
            validate_packet(bad_dim_pkt, bad_dim_pin)

        dup_pkt = pkt.replace(b'"before":180', b'"before":180,"before":180')
        with self.assertRaises(PreviewRelayError):
            validate_packet(dup_pkt, hashlib.sha256(dup_pkt).hexdigest())

        bool_pkt = pkt.replace(b'"generation":1', b'"generation":true')
        with self.assertRaises(PreviewRelayError):
            validate_packet(bool_pkt, hashlib.sha256(bool_pkt).hexdigest())

    def test_rejects_reply_mismatch_duplicates_type_traps_and_inconsistent_cancel(self):
        line, pkt, _pin, req = make_packet()
        valid = {**req, 'status': 'previewed', 'revision': 0, 'visible': True}

        bad_replies = [
            {**valid, 'nonce': '0' * 32},
            {**valid, 'nonce': 'ø' * 32},
            {**valid, 'digest': 'ø' * 64},
            {**valid, 'digest': '0' * 64},
            {**valid, 'generation': 2},
            {**valid, 'generation': True},
            {**valid, 'before': 181},
            {**valid, 'before': 180.0},
            {**valid, 'after': 187},
            {**valid, 'revision': 1},
            {**valid, 'revision': False},
            {**valid, 'visible': False},
            {**valid, 'visible': 1},
            {**valid, 'status': 'cancelled', 'visible': True},
            {**valid, 'status': 'other'},
            {**valid, 'extra': 1},
            b'{"revision":0,' + json.dumps(valid).encode('utf-8')[1:] + b'\n',
            (json.dumps(valid) + '\nextra\n').encode('utf-8'),
            b'not-json\n',
        ]
        for bad in bad_replies:
            with self.assertRaises(PreviewRelayError):
                relay_preview(line, pkt, lambda _p, _h, r=bad: r, deadline=10.0, now=lambda: 1.0)

    def test_enforces_deadline_and_cancellation_before_and_after_callback(self):
        line, pkt, _pin, req = make_packet()
        ok_reply = {**req, 'status': 'previewed', 'revision': 0, 'visible': True}

        # Expired before callback -> review never invoked
        calls = 0
        def bump(_p, _h):
            nonlocal calls
            calls += 1
            return ok_reply

        with self.assertRaises(PreviewRelayError):
            relay_preview(line, pkt, bump, deadline=5.0, now=lambda: 5.0)
        self.assertEqual(calls, 0)

        # Cancelled before callback -> review never invoked
        ev = threading.Event()
        ev.set()
        with self.assertRaises(PreviewRelayError):
            relay_preview(line, pkt, bump, deadline=10.0, now=lambda: 1.0, cancelled=ev)
        self.assertEqual(calls, 0)

        # Expired during callback -> fails closed even if review returned valid reply
        clock = iter([1.0, 2.0, 11.0])
        with self.assertRaises(PreviewRelayError):
            relay_preview(line, pkt, bump, deadline=10.0, now=lambda: next(clock))
        self.assertEqual(calls, 1)

        for samples in ([1, 2, 10], [1, 3, 2], [3, 2, 4]):
            clock = iter(samples)
            with self.assertRaises(PreviewRelayError):
                relay_preview(line, pkt, bump, deadline=10.0, now=lambda: next(clock))

        # Cancelled during callback -> fails closed (no stale success)
        mid_cancel = threading.Event()
        def review_then_cancel(_p, _h):
            mid_cancel.set()
            return ok_reply

        with self.assertRaises(PreviewRelayError):
            relay_preview(line, pkt, review_then_cancel, deadline=10.0, now=lambda: 1.0, cancelled=mid_cancel)


if __name__ == '__main__':
    unittest.main()
