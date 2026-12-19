"""Unit tests for media/trailer_audio.py (stdlib only, no ffmpeg)."""
from array import array
import os, pathlib, sys, tempfile, unittest, wave

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from trailer_audio import CHANNELS, NFRAMES, PCM_BYTES, SAMPWIDTH, SR, make_bed, verify_bed


def _write_wav(path, pcm, ch=CHANNELS, sw=SAMPWIDTH, sr=SR):
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(ch)
        wf.setsampwidth(sw)
        wf.setframerate(sr)
        wf.writeframes(pcm)


class TrailerAudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._td = tempfile.TemporaryDirectory()
        cls.bed = pathlib.Path(cls._td.name) / "bed.wav"
        make_bed(cls.bed)
        with wave.open(str(cls.bed), "rb") as wf:
            cls.params = wf.getparams()
            cls.pcm = wf.readframes(NFRAMES + 1)

    @classmethod
    def tearDownClass(cls):
        cls._td.cleanup()

    def test_spec_determinism_bounds_and_exclusive_write(self):
        self.assertEqual((self.params.nchannels, self.params.sampwidth, self.params.framerate,
                          self.params.nframes, self.params.comptype), (1, 2, 48000, NFRAMES, "NONE"))
        self.assertEqual(len(self.pcm), PCM_BYTES)
        self.assertTrue(verify_bed(self.bed, self.pcm))
        with self.assertRaises(FileExistsError):
            make_bed(self.bed)
        second = pathlib.Path(self._td.name) / "bed2.wav"
        make_bed(second)
        self.assertEqual(self.bed.read_bytes(), second.read_bytes())
        samples = array("h")
        samples.frombytes(self.pcm)
        if sys.byteorder != "little":
            samples.byteswap()
        self.assertLessEqual(max(abs(min(samples)), abs(max(samples))), 20000)
        for sec in range(60):
            seg = samples[sec * SR : (sec + 1) * SR]
            self.assertGreater(max(abs(min(seg)), abs(max(seg))), 1000)

    def test_duration_and_wav_spec_failures(self):
        td = pathlib.Path(self._td.name)
        short_pcm, long_pcm = self.pcm[: SR * 59 * 2], self.pcm + self.pcm[: SR * 2]
        short_wav, long_wav = td / "short.wav", td / "long.wav"
        _write_wav(short_wav, short_pcm)
        _write_wav(long_wav, long_pcm)
        self.assertFalse(verify_bed(short_wav, short_pcm))
        self.assertFalse(verify_bed(long_wav, long_pcm))
        bad_sr, bad_ch = td / "sr44100.wav", td / "stereo.wav"
        _write_wav(bad_sr, self.pcm, sr=44100)
        _write_wav(bad_ch, self.pcm, ch=2)
        self.assertFalse(verify_bed(bad_sr, self.pcm))
        self.assertFalse(verify_bed(bad_ch, self.pcm))
        link = td / "link.wav"
        os.symlink(self.bed, link)
        self.assertFalse(verify_bed(link, self.pcm))

    def test_silence_replacement_failures(self):
        zeros = b"\x00" * PCM_BYTES
        self.assertFalse(verify_bed(self.bed, zeros))
        cut = bytearray(self.pcm)
        start = 5 * SR * 2  # frame 150 cut boundary
        cut[start : start + 3200] = b"\x00" * 3200
        self.assertFalse(verify_bed(self.bed, bytes(cut)))
        silent_wav = pathlib.Path(self._td.name) / "silent.wav"
        _write_wav(silent_wav, zeros)
        self.assertFalse(verify_bed(silent_wav, zeros))

    def test_shifted_and_truncated_failures(self):
        self.assertFalse(verify_bed(self.bed, b"\x00\x00" + self.pcm[:-2]))
        self.assertFalse(verify_bed(self.bed, self.pcm[3200:] + self.pcm[:3200]))
        self.assertFalse(verify_bed(self.bed, self.pcm[:-2]))
        self.assertFalse(verify_bed(self.bed, self.pcm[: SR * 59 * 2]))
        self.assertFalse(verify_bed(self.bed, self.pcm + b"\x00\x00"))
        self.assertFalse(verify_bed(self.bed, None))


if __name__ == "__main__":
    unittest.main()
