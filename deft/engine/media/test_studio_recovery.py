"""Read-only recovery checks on disposable Studio transfers."""
import json
from pathlib import Path
import sys, tempfile, unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from roll_brief import BRIEFS
from roll_review import verified_summary
import studio_transfer
from studio_recovery import inspect_job
from test_roll_review import _report, _snap


class StudioRecoveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / 'claims'
        self.root.mkdir(mode=0o700)
        self.path = self.base / 'handoff.json'
        packet = dict(version=1, generation='550e8400-e29b-41d4-a716-446655440000', revision=1,
                      before=180, after=186, fps=30, total=360, request=BRIEFS['linger'][0],
                      waveformSha256='a' * 64)
        self.path.write_bytes(json.dumps(packet).encode())
        self.pin = studio_transfer.digest(self.path)

    def snapshot(self):
        return {p: (p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None)
                for p in self.base.rglob('*')}

    def check_status(self, *expected, pin=None, case='linger'):
        before = self.snapshot()
        with patch.object(studio_transfer, 'render', side_effect=AssertionError) as render, \
                patch('subprocess.Popen', side_effect=AssertionError) as spawn:
            result = inspect_job(self.root, self.path, self.pin if pin is None else pin, case)
        render.assert_not_called()
        spawn.assert_not_called()
        self.assertEqual(self.snapshot(), before)
        self.assertIs(result['dispatched'], False)
        self.assertIn(result['status'], expected)

    def transfer(self, run):
        with patch.dict(sys.modules, blender_exam=SimpleNamespace(run=run)):
            result = studio_transfer.transfer(self.root, self.path, self.pin, 'linger')
        return self.root / result['job'] / 'blender'

    def test_missing_and_invalid_authority(self):
        self.check_status('missing')
        self.check_status('conflict', case='sooner')
        for pin in ('bad', '0' * 64):
            self.check_status('conflict', pin=pin)

    def test_interrupted_claim_and_repinned_identity(self):
        with patch.object(studio_transfer, 'render', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                studio_transfer.transfer(self.root, self.path, self.pin, 'linger')
        self.check_status('uncertain')
        self.path.write_bytes(self.path.read_bytes() + b'\n')
        self.check_status('conflict', pin=studio_transfer.digest(self.path))

    def test_held(self):
        def hold(out, **kwargs):
            out.mkdir()
            report = dict(status='held', reason='screen-not-confirmed', editDispatched=False,
                          originalPreserved=True, screen={'matched': False})
            (out / 'result.json').write_text(json.dumps(report))
        self.transfer(hold)
        self.check_status('held')

    def test_transfer_record_cannot_substitute_for_saved_outputs(self):
        def synthetic_run(out, **kwargs):
            out.mkdir()
            report = _report()
            (out / 'screen.json').write_bytes(b'{}')
            report['screen']['packetSha256'] = studio_transfer.digest(out / 'screen.json')
            summary = verified_summary(report, None, _snap(180), _snap(186))
            receipt = dict(receipt=summary, frames=['before', 'after'],
                           packetSha256=report['screen']['packetSha256'])
            for name, data in [('control', _snap(180)), ('check', _snap(186)), ('receipt', receipt)]:
                (out / f'{name}.json').write_text(json.dumps(data))
            report['receiptSha256'] = studio_transfer.digest(out / 'receipt.json')
            (out / 'result.json').write_text(json.dumps(report))
            (out / 'review.blend').write_bytes(b'project')
            (out / 'timeline.mov').write_bytes(b'movie')

        out = self.transfer(synthetic_run)
        self.check_status('verified')
        for name, replacement in [('check.json', json.dumps(_snap(174)).encode()), ('timeline.mov', b'tampered')]:
            with self.subTest(output=name):
                path = out / name
                original = path.read_bytes()
                path.write_bytes(replacement)
                self.check_status('conflict', 'uncertain')
                path.write_bytes(original)
        (out / 'review.blend').unlink()
        self.check_status('conflict', 'uncertain')

if __name__ == '__main__':
    unittest.main()
