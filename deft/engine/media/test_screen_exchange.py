"""Focused unittest checks for media/screen_exchange.py using in-process pipes."""
from contextlib import contextmanager
import base64
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import screen_exchange
from roll_preview import make_preview
from screen_roll import make_request
from selected_cut import StripInfo


@contextmanager
def fd_pipe():
    r_fd, w_fd = os.pipe()
    closed = set()

    def close(fd):
        if fd not in closed:
            closed.add(fd)
            os.close(fd)

    try:
        yield r_fd, w_fd, close
    finally:
        close(w_fd)
        close(r_fd)


class _FdStream:
    def __init__(self, fd):
        self._fd = fd

    def fileno(self):
        return self._fd


class _HookStdout(io.StringIO):
    def __init__(self, on_ready):
        super().__init__()
        self._on_ready = on_ready
        self._fired = False

    def flush(self):
        super().flush()
        if not self._fired and '\n' in self.getvalue():
            self._fired = True
            self._on_ready(self.getvalue())


def make_evidence(split=180, generation=1, delta=6):
    cut = split + 1
    strips = [
        StripInfo('Ridge', 'MOVIE', 1, False, 'ridge.mov', 1, 360, 1, cut, 0, 361 - cut, True, False, True),
        StripInfo('Afterglow', 'MOVIE', 2, False, 'afterglow.mov', 1, 360, cut, 361, cut - 1, 0, True, True, False),
        StripInfo('Bed', 'SOUND', 3, True, 'bed.wav', 1, 360, 1, 361, 0, 0, False, False, False),
    ]
    sources = {
        'original.blend': 'a' * 64,
        'ridge.mov': 'b' * 64,
        'afterglow.mov': 'c' * 64,
        'bed.wav': 'd' * 64,
    }
    return {'roll': make_preview(strips, generation, delta=delta), 'sources': sources}


class ReceiveTests(unittest.TestCase):
    def test_split_delivery_reads_complete_json(self):
        with fd_pipe() as (r_fd, w_fd, close):
            os.write(w_fd, b'{"status":"previewed","n":1}\n')
            close(w_fd)
            read = os.read
            with patch.object(os, 'read', side_effect=lambda fd, n: read(fd, min(n, 7))) as limited:
                got = screen_exchange._receive(r_fd, time.monotonic() + 2.0)
            self.assertGreater(limited.call_count, 1)
            self.assertEqual(got, {'status': 'previewed', 'n': 1})

    def test_deadline_crossed_during_read(self):
        with fd_pipe() as (r_fd, w_fd, close):
            os.write(w_fd, b'{"status":"previewed"}\n')
            close(w_fd)
            with patch.object(screen_exchange, 'monotonic', side_effect=[1.0, 2.0]):
                self.assertIsNone(screen_exchange._receive(r_fd, 2.0))

    def test_premature_eof_returns_none(self):
        for payload in (b'', b'{"status":"previewed"}'):
            with fd_pipe() as (r_fd, w_fd, close):
                if payload:
                    os.write(w_fd, payload)
                close(w_fd)
                self.assertIsNone(screen_exchange._receive(r_fd, time.monotonic() + 1.0))

    def test_timeout_returns_none(self):
        with fd_pipe() as (r_fd, _w_fd, _close):
            self.assertIsNone(screen_exchange._receive(r_fd, time.monotonic() - 0.1))
            self.assertIsNone(screen_exchange._receive(r_fd, time.monotonic() + 0.03))

    def test_oversized_data_rejected_at_2049_bytes(self):
        # Exact 2048-byte valid JSON line succeeds
        prefix = b'{"p":"'
        suffix = b'"}\n'
        exact = prefix + (b'x' * (2048 - len(prefix) - len(suffix))) + suffix
        self.assertEqual(len(exact), 2048)
        with fd_pipe() as (r_fd, w_fd, close):
            os.write(w_fd, exact)
            close(w_fd)
            got = screen_exchange._receive(r_fd, time.monotonic() + 1.0)
            self.assertEqual(got, {'p': 'x' * (2048 - len(prefix) - len(suffix))})

        # 2049-byte line with newline and 2049 bytes without newline both fail closed
        for oversized in (prefix + (b'x' * (2049 - len(prefix) - len(suffix))) + suffix, b'a' * 2049):
            with fd_pipe() as (r_fd, w_fd, close):
                os.write(w_fd, oversized)
                close(w_fd)
                self.assertIsNone(screen_exchange._receive(r_fd, time.monotonic() + 1.0))

    def test_duplicate_keys_and_bad_data_return_none(self):
        bad_payloads = [
            b'{"k":1,"k":2}\n',
            b'{"outer":{"k":1,"k":2}}\n',
            b'{not json}\n',
            b'{"n":1.0}\n',
            b'{"a":[1]}\n',
            b'{"a":{"b":true}}\n',
            b'null\n',
            '{"a":1}'.encode('utf-16-le') + b'\n',
            b'\xff\xfe\n',
            b'{"k":1}\n{"k":2}\n',
            b'{"k":1}\ntrailing',
            (b'[' * 1020) + (b']' * 1020) + b'\n',
        ]
        for payload in bad_payloads:
            with fd_pipe() as (r_fd, w_fd, close):
                os.write(w_fd, payload)
                close(w_fd)
                self.assertIsNone(screen_exchange._receive(r_fd, time.monotonic() + 1.0))


class RequestReviewTests(unittest.TestCase):
    def test_stream_pins_exact_packet_and_accepts_only_current_visible_review(self):
        evidence = make_evidence()
        request = make_request(evidence)
        image = io.BytesIO()
        screen_exchange.Image.new('RGB', (640,360)).save(image, format='PNG')
        frame = base64.b64encode(image.getvalue()).decode('ascii')
        valid = dict(request, status='previewed', visible=True, revision=0)
        for change in ({}, {'nonce':'0'*32}, {'revision':1}, {'status':'cancelled','visible':False}):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as td, fd_pipe() as (r, w, close):
                os.write(w, json.dumps({**valid, **change}).encode() + b'\n')
                close(w)
                output = io.TextIOWrapper(io.BytesIO(), encoding='utf-8')
                with output, patch.object(sys, 'stdout', output), patch.object(sys, 'stdin', _FdStream(r)), \
                        patch.object(screen_exchange, 'make_request', return_value=request), \
                        patch.object(screen_exchange, '_frame', return_value=frame):
                    report = screen_exchange.request_review(Path(td), evidence, {}, stream=True)
                    header, payload = output.buffer.getvalue().splitlines(keepends=True)
                    self.assertEqual(payload, (Path(td)/'screen.json').read_bytes())
                    self.assertEqual(header, b'CU_SCREEN '+sha256(payload).hexdigest().encode()+b'\n')
                    self.assertIs(report['matched'], not change)

    def _run_exchange(self, evidence, reply_builder):
        with tempfile.TemporaryDirectory(prefix='cu-screen-ex-') as td, fd_pipe() as (r_fd, w_fd, close):
            root = Path(td)
            frame_calls = []

            def fake_frame(r, env, clip, index):
                self.assertEqual(r, root)
                frame_calls.append((clip, index))
                return f'stub-frame-{clip}-{index}'

            def on_stdout(text):
                line = text.strip()
                self.assertTrue(line.startswith('CU_SCREEN '))
                announced = line.split(' ', 1)[1]
                raw = (root / 'screen.json').read_bytes()
                self.assertEqual(sha256(raw).hexdigest(), announced)
                packet = json.loads(raw)
                self.assertEqual(packet['frames'], [f'stub-frame-{clip}-{i}' for clip, i in frame_calls])
                reply = reply_builder(packet['request'])
                if reply is not None:
                    os.write(w_fd, (json.dumps(reply) + '\n').encode('utf-8'))
                close(w_fd)

            stdout = _HookStdout(on_stdout)
            stdin = _FdStream(r_fd)
            with patch.object(screen_exchange, '_frame', side_effect=fake_frame), \
                    patch.object(sys, 'stdout', stdout), \
                    patch.object(sys, 'stdin', stdin):
                result = screen_exchange.request_review(root, evidence, {'SYNTH': '1'})
                first_calls = list(frame_calls)
                # Exclusive screen.json write blocks overwrite on duplicate invocation in same dir
                with self.assertRaises(FileExistsError):
                    screen_exchange.request_review(root, evidence, {'SYNTH': '1'})
            return result, first_calls

    def test_earlier_shows_first_changed_frame_in_current_then_proposed_order(self):
        ev = make_evidence(150, delta=-6)
        result, calls = self._run_exchange(ev, lambda req: dict(req, status='previewed', revision=0, visible=True))
        self.assertEqual(calls, [(1, 144), (2, 144)])
        self.assertEqual((result['currentCut'], result['frame'], result['proposedCut']), (150, 144, 144))
        self.assertTrue(result['matched'])
        wrong, _ = self._run_exchange(ev, lambda req: dict(req, after=156, status='previewed', revision=0, visible=True))
        self.assertFalse(wrong['matched'])

    def test_matched_reply(self):
        ev = make_evidence(180, generation=1)
        result, calls = self._run_exchange(
            ev, lambda req: {**req, 'status': 'previewed', 'revision': 0, 'visible': True},
        )
        self.assertEqual(calls, [(2, 180), (1, 180)])
        self.assertIs(result['matched'], True)
        self.assertEqual((result['frame'], result['proposedCut']), (180, 186))
        self.assertRegex(result['packetSha256'], r'^[0-9a-f]{64}$')
        self.assertIsInstance(result['waitMs'], float)

    def test_cancellation_and_eof_fail_closed(self):
        ev = make_evidence(180, generation=1)
        cancelled, _ = self._run_exchange(
            ev, lambda req: {**req, 'status': 'cancelled', 'revision': 0, 'visible': False},
        )
        self.assertIs(cancelled['matched'], False)

        eof_res, _ = self._run_exchange(ev, lambda _req: None)
        self.assertIs(eof_res['matched'], False)

    def test_stale_replay_rejected(self):
        ev_old = make_evidence(180, generation=1)
        stale_same_ev_req = make_request(ev_old)
        stale_same_ev_reply = {**stale_same_ev_req, 'status': 'previewed', 'revision': 0, 'visible': True}

        # Replay of an earlier valid reply with a stale nonce for the same evidence
        res_nonce, _ = self._run_exchange(ev_old, lambda _req: stale_same_ev_reply)
        self.assertIs(res_nonce['matched'], False)

        # Keep the live nonce to isolate the stale generation check.
        ev_new = make_evidence(180, generation=2)
        res_gen, _ = self._run_exchange(ev_new, lambda req: {
            **req, 'generation': 1, 'status': 'previewed', 'revision': 0, 'visible': True,
        })
        self.assertIs(res_gen['matched'], False)


if __name__ == '__main__':
    unittest.main()
