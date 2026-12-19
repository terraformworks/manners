#!/usr/bin/env python3
"""Synthetic unit tests for media/verify.py (stdlib only)."""
from array import array
from unittest import mock
import contextlib, io, json, math, os, pathlib, sys, tempfile, unittest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import verify
PIX = verify.GRID * verify.GRID
BLUE, RED, BORDER = bytes([10, 10, 200]) * PIX, bytes([200, 10, 10]) * PIX, bytes([100, 100, 110]) * PIX

def _video(n=360, split=186, bad_at=None):
    frames = [BLUE if i < split else RED for i in range(n)]
    if bad_at is not None: frames[bad_at] = BORDER
    return b"".join(frames)

def _tone(dur=12.0, freq=440.0, sr=48000):
    w = 2.0 * math.pi * freq / sr
    return array("h", (int(16000 * math.sin(w * i)) for i in range(round(dur * sr))))

def _pcm(arr):
    out = array("h", arr)
    if sys.byteorder != "little": out.byteswap()
    return out.tobytes()
def _probe(fps="30/1", r_fps="30/1", tb="1/15360", sr="48000", dur="12.0"):
    return json.dumps({"streams": [
        {"index": 0, "codec_type": "video", "width": 1280, "height": 720,
         "avg_frame_rate": fps, "r_frame_rate": r_fps, "time_base": tb, "duration": dur},
        {"index": 1, "codec_type": "audio", "sample_rate": sr, "duration": dur},
    ], "format": {"duration": dur}}).encode("utf-8")
class VerifyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.base = _tone()

    def test_pass_end_to_end_and_cli(self):
        with tempfile.TemporaryDirectory() as td:
            p = pathlib.Path(td) / "ok.mov"; p.write_bytes(b"synthetic")
            seq = [(0, _probe(), b""), (0, _video(), b""), (0, _pcm(self.base), b"")]
            buf = io.StringIO()
            with mock.patch.object(verify, "run_bounded", side_effect=seq), contextlib.redirect_stdout(buf):
                rc = verify.main([str(p)])
            out = json.loads(buf.getvalue())
            self.assertEqual((rc, out["pass"], out["frames"], out["split"], out["errors"]), (0, True, 360, 186, []))

    def test_video_failures(self):
        self.assertFalse(verify.check_video(_video(split=156), expected_split=156)["errors"])
        self.assertTrue(verify.check_video(_video(split=186), expected_split=156)["errors"])
        self.assertTrue(verify.check_video(_video(n=359))["errors"])
        early = verify.check_video(_video(split=185))
        self.assertEqual(early["split"], 185); self.assertTrue(early["errors"])
        self.assertTrue(verify.check_video(_video(bad_at=186))["errors"])

    def test_audio_failures(self):
        gap = array("h", self.base)
        for i in range(round(6.195 * 48000), round(6.210 * 48000)): gap[i] = 0
        self.assertTrue(verify.check_audio(_pcm(gap))["errors"])
        inv = array("h", self.base)
        for i in range(round(6.2 * 48000), len(inv)): inv[i] = -inv[i]
        self.assertTrue(verify.check_audio(_pcm(inv))["errors"])
        self.assertTrue(verify.check_audio(_pcm(_tone(freq=880.0)))["errors"])
        self.assertTrue(verify.check_audio(_pcm(_tone(dur=11.5)))["errors"])

    def test_input_metadata_and_cli_fail(self):
        with tempfile.TemporaryDirectory() as td:
            real, link = pathlib.Path(td) / "r.mov", pathlib.Path(td) / "s.mov"
            real.write_bytes(b"x"); os.symlink(real, link)
            for bad in ("http://example.com/a.mov", td, str(link)):
                with contextlib.redirect_stdout(io.StringIO()): self.assertEqual(verify.main([bad]), 1)
            seq = [(0, _probe(fps="30000/1001", r_fps="30000/1001", sr="44100"), b""),
                   (0, _video(), b""), (0, _pcm(self.base), b"")]
            with mock.patch.object(verify, "run_bounded", side_effect=seq): res = verify.verify_file(str(real))
            self.assertFalse(res["pass"])
            self.assertTrue(any("avg_frame_rate" in e for e in res["errors"]) and any("sample_rate" in e for e in res["errors"]))

    def test_bounded_subprocess(self):
        with self.assertRaises(ValueError): verify.run_bounded([sys.executable, "-c", "print('x'*1000)"], 5.0, 100)
        with self.assertRaises(TimeoutError): verify.run_bounded([sys.executable, "-c", "import time; time.sleep(5)"], 0.1)
if __name__ == "__main__": unittest.main()
