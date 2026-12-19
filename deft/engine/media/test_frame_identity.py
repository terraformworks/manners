"""Synthetic unit tests for media/frame_identity.py."""
import io, pathlib, sys, unittest
from PIL import Image, ImageFilter

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from frame_identity import BAND, CELL, H, W, read_marker, stamp


class FrameIdentityTests(unittest.TestCase):
    def setUp(self):
        self.base = Image.new("RGB", (W, H), (23, 61, 112))

    def test_positive_roundtrip_and_immutability(self):
        orig_bytes = self.base.tobytes()
        for clip, frame in ((1, 0), (7, 186), (15, 4095)):
            out = stamp(self.base, clip, frame)
            self.assertEqual(read_marker(out), (clip, frame))
            self.assertEqual(out.crop((0, 0, W, H - BAND)).tobytes(), self.base.crop((0, 0, W, H - BAND)).tobytes())
        self.assertEqual(self.base.tobytes(), orig_bytes)

    def test_codec_and_perturbation_tolerance(self):
        stamped = stamp(self.base, 9, 2047)
        buf = io.BytesIO()
        stamped.save(buf, format="JPEG", quality=50)
        buf.seek(0)
        with Image.open(buf) as decoded:
            self.assertEqual(read_marker(decoded), (9, 2047))
        tv_blur = Image.eval(stamped, lambda p: 16 + (p * 219) // 255).filter(ImageFilter.GaussianBlur(1.0))
        self.assertEqual(read_marker(tv_blur), (9, 2047))

    def test_single_bit_and_ambiguous_corruption_detected(self):
        stamped = stamp(self.base, 4, 359)
        y0 = H - BAND
        for i in range(32):
            bad = stamped.copy()
            cur = bad.getpixel((i * CELL + CELL // 2, y0 + BAND // 2))[0]
            bad.paste((0, 0, 0) if cur > 127 else (255, 255, 255), (i * CELL, y0, (i + 1) * CELL, H))
            self.assertIsNone(read_marker(bad))
        smudged = stamped.copy()
        smudged.paste((128, 128, 128), (10 * CELL, y0, 11 * CELL, H))
        self.assertIsNone(read_marker(smudged))

    def test_absent_and_invalid_inputs(self):
        self.assertIsNone(read_marker(self.base))
        grad = Image.new("RGB", (W, H))
        for x in range(W):
            grad.paste((x * 255 // W, 0, 0), (x, H - BAND, x + 1, H))
        self.assertIsNone(read_marker(grad))
        self.assertIsNone(read_marker(Image.new("RGB", (320, 180))))
        self.assertIsNone(read_marker(None))
        for args in ((self.base, 0, 0), (self.base, 16, 0), (self.base, True, 0),
                     (self.base, 1, -1), (self.base, 1, 4096), (Image.new("RGB", (10, 10)), 1, 0)):
            with self.assertRaises(ValueError):
                stamp(*args)


if __name__ == "__main__":
    unittest.main()
