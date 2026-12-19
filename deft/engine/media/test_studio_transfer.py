"""Synthetic unit tests for media/studio_transfer.py (stdlib only, no live Blender)."""
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import studio_transfer
from roll_brief import BRIEFS
from studio_transfer import transfer


def _handoff(case='linger', *, generation=None, **overrides):
    brief, delta = BRIEFS[case]
    doc = {
        'version': 1,
        'generation': generation or str(uuid.uuid4()),
        'revision': 1,
        'before': 180,
        'after': 180 + (delta if delta is not None else 6),
        'fps': 30,
        'total': 360,
        'request': brief,
        'waveformSha256': '0123456789abcdef' * 4,
    }
    doc.update(overrides)
    return doc


class StudioTransferTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)
        self.root = self.base / 'root'
        self.root.mkdir(mode=0o700)
        self.inputs = self.base / 'inputs'
        self.inputs.mkdir(mode=0o700)
        self._seq = 0

    def _write_bytes(self, raw):
        self._seq += 1
        path = self.inputs / f'handoff-{self._seq}.json'
        path.write_bytes(raw)
        return path, hashlib.sha256(raw).hexdigest()

    def _write_doc(self, doc, *, indent=None, sort_keys=False):
        raw = json.dumps(doc, indent=indent, sort_keys=sort_keys).encode('utf-8')
        return self._write_bytes(raw)

    def _assert_rejected(self, fn):
        try:
            res = fn()
        except (ValueError, RuntimeError, OSError):
            return
        self.assertIsInstance(res, dict)
        self.assertEqual(res.get('status'), 'held')

    def _ok_render(self, expected_packet):
        def fake_render(job, packet):
            job_path = pathlib.Path(job).resolve()
            self.assertTrue(job_path.is_relative_to(self.root))
            self.assertNotEqual(job_path, self.root)
            self.assertTrue(any(self.root.iterdir()))
            self.assertEqual(packet, expected_packet)
            return {
                'status': 'verified',
                'before': packet['before'],
                'after': packet['after'],
                'originalPreserved': True,
                'sequenceVerified': True,
            }
        return fake_render

    def test_valid_linger_and_sooner_transfers_and_2048_byte_boundary(self):
        for case, expected_after in (('linger', 186), ('sooner', 174)):
            doc = _handoff(case)
            self.assertEqual(doc['after'], expected_after)
            raw = json.dumps(doc, separators=(',', ':')).encode('utf-8')
            if case == 'sooner':
                raw += b' ' * (2048 - len(raw))
                self.assertEqual(len(raw), 2048)
            path, pin = self._write_bytes(raw)
            with mock.patch.object(studio_transfer, 'render', side_effect=self._ok_render(doc)) as render:
                res = transfer(self.root, path, pin, case)
                self.assertIsInstance(res, dict)
                self.assertEqual(res.get('status'), 'verified')
                self.assertEqual(render.call_count, 1)

                # Replaying an already-completed identity must be blocked before render.
                self._assert_rejected(lambda: transfer(self.root, path, pin, case))
                self.assertEqual(render.call_count, 1)

    def test_interrupted_render_blocks_reserialized_and_mutated_retries_on_same_identity(self):
        gen = str(uuid.uuid4())
        doc1 = _handoff('linger', generation=gen)
        path1, pin1 = self._write_doc(doc1, sort_keys=True)

        # Attempt 1: render raises RuntimeError to simulate an interrupted execution.
        with mock.patch.object(studio_transfer, 'render', side_effect=RuntimeError('interrupted')) as render:
            self._assert_rejected(lambda: transfer(self.root, path1, pin1, 'linger'))
            self.assertEqual(render.call_count, 1)

        # Attempt 2: same (generation, revision) reserialized with different bytes and fresh pin.
        raw2 = (json.dumps(doc1, indent=2, sort_keys=False) + '\n').encode('utf-8')
        path2, pin2 = self._write_bytes(raw2)
        self.assertNotEqual(pin1, pin2)

        # Attempt 3: same (generation, revision) with request+target switched to sooner and fresh pin.
        doc3 = _handoff('sooner', generation=gen)
        path3, pin3 = self._write_doc(doc3)
        self.assertNotEqual(pin1, pin3)

        with mock.patch.object(studio_transfer, 'render', side_effect=self._ok_render(doc3)) as render:
            self._assert_rejected(lambda: transfer(self.root, path2, pin2, 'linger'))
            self._assert_rejected(lambda: transfer(self.root, path3, pin3, 'sooner'))
            render.assert_not_called()

    def test_wrong_pin_or_trusted_case_rejects_before_reservation_and_never_consumes_valid(self):
        doc = _handoff('linger')
        path, pin = self._write_doc(doc)

        with mock.patch.object(studio_transfer, 'render', side_effect=self._ok_render(doc)) as render:
            for bad_pin in ('0' * 64, pin.upper(), pin[:-1], 'not-a-sha256', ''):
                self._assert_rejected(lambda p=bad_pin: transfer(self.root, path, p, 'linger'))
            for bad_case in ('sooner', 'unclear', 'unknown', ''):
                self._assert_rejected(lambda c=bad_case: transfer(self.root, path, pin, c))
            render.assert_not_called()
            self.assertEqual(list(self.root.iterdir()), [])

            # The untouched valid handoff must still succeed afterward.
            res = transfer(self.root, path, pin, 'linger')
            self.assertIsInstance(res, dict)
            self.assertEqual(res.get('status'), 'verified')
            self.assertEqual(render.call_count, 1)

    def test_rejects_contract_violations_before_reservation(self):
        gen = '550e8400-e29b-41d4-a716-446655440000'
        bad_docs = [
            # Missing / extra fields (browser data cannot grant permission).
            {k: v for k, v in _handoff('linger').items() if k != 'waveformSha256'},
            {k: v for k, v in _handoff('linger').items() if k != 'request'},
            _handoff('linger', authorized=True),
            # Strict field types and values.
            _handoff('linger', version=2),
            _handoff('linger', version=True),
            _handoff('linger', generation=gen.upper()),
            _handoff('linger', generation=gen.replace('-', '')),
            _handoff('linger', generation='550e8400-e29b-11d4-a716-446655440000'),
            _handoff('linger', generation='550e8400-e29b-41d4-0716-446655440000'),
            _handoff('linger', revision=0),
            _handoff('linger', revision=2),
            _handoff('linger', revision=True),
            _handoff('linger', before=174),
            _handoff('linger', before=180.0),
            _handoff('linger', after=174),
            _handoff('linger', after=180),
            _handoff('linger', after=192),
            _handoff('linger', fps=24),
            _handoff('linger', fps=30.0),
            _handoff('linger', total=300),
            _handoff('linger', request='Hold the first shot a fifth of a second longer'),
            _handoff('linger', request=BRIEFS['sooner'][0]),
            _handoff('linger', request=BRIEFS['unclear'][0]),
            _handoff('linger', waveformSha256='A' * 64),
            _handoff('linger', waveformSha256='a' * 63),
            _handoff('linger', waveformSha256='g' * 64),
        ]

        valid_raw = json.dumps(_handoff('linger'), separators=(',', ':')).encode('utf-8')
        oversized = valid_raw + b' ' * (2049 - len(valid_raw))
        dup_key = valid_raw.replace(b'"after":186', b'"after":174,"after":186')
        bad_raws = [oversized, dup_key, b'\xff\xfe', b'[]', b'{}']

        with mock.patch.object(studio_transfer, 'render') as render:
            for doc in bad_docs:
                path, pin = self._write_doc(doc)
                self._assert_rejected(lambda p=path, h=pin: transfer(self.root, p, h, 'linger'))
            # 'unclear' case must never be accepted even when request matches BRIEFS['unclear'][0].
            unclear_path, unclear_pin = self._write_doc(_handoff('unclear'))
            self._assert_rejected(lambda: transfer(self.root, unclear_path, unclear_pin, 'unclear'))
            for raw in bad_raws:
                path, pin = self._write_bytes(raw)
                self._assert_rejected(lambda p=path, h=pin: transfer(self.root, p, h, 'linger'))
            missing = self.inputs / 'missing.json'
            self._assert_rejected(lambda: transfer(self.root, missing, '0' * 64, 'linger'))
            render.assert_not_called()
            self.assertEqual(list(self.root.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
