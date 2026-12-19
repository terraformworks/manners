"""Unit tests for media/ffmpeg_edit.py (Track E, 14 Dec 2026). Pure Python stdlib."""
from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

_MEDIA_DIR = str(Path(__file__).resolve().parent)
if _MEDIA_DIR not in sys.path:
    sys.path.insert(0, _MEDIA_DIR)

import collab_merge  # noqa: E402
import edit_plan  # noqa: E402
import ffmpeg_edit  # noqa: E402


class FiltergraphTests(unittest.TestCase):
    def test_accepts_edit_plan_frame_map_and_reordered_shots(self):
        base = edit_plan.rough_snapshot()
        compiled = edit_plan.compile_plan(base, ["extend Shot1 by 30 frames", "swap Shot2 and Shot3"])
        fg = ffmpeg_edit.build_ffmpeg_filtergraph(compiled["frame_map"])
        self.assertIn("[0:v]trim=start_frame=0:end_frame=330,setpts=PTS-STARTPTS[v0]", fg)
        self.assertIn("[2:v]trim=start_frame=0:end_frame=300,setpts=PTS-STARTPTS[v1]", fg)
        self.assertIn("[1:v]trim=start_frame=30:end_frame=300,setpts=PTS-STARTPTS[v2]", fg)
        self.assertTrue(fg.endswith("[v0][v1][v2][v3][v4][v5]concat=n=6:v=1:a=0[vout]"))

    def test_accepts_collab_merge_segments_schema(self):
        base = edit_plan.rough_snapshot()
        pin = collab_merge.snapshot_digest(base)
        b1 = edit_plan.compile_plan(base, ["extend Shot1 by 15 frames"])
        b2 = edit_plan.compile_plan(base, ["extend Shot4 by 15 frames"])
        merged = collab_merge.merge_branches(
            base,
            [
                {
                    "branch_id": "branch_a",
                    "base_pin": pin,
                    "owned_shots": ["Shot1", "Shot2", "Shot3"],
                    "owned_span": [1, 901],
                    "after_snapshot": b1["after"],
                },
                {
                    "branch_id": "branch_b",
                    "base_pin": pin,
                    "owned_shots": ["Shot4", "Shot5", "Shot6"],
                    "owned_span": [901, 1801],
                    "after_snapshot": b2["after"],
                },
            ],
        )
        fg = ffmpeg_edit.build_ffmpeg_filtergraph(merged["segments"])
        self.assertIn("[0:v]trim=start_frame=0:end_frame=315,setpts=PTS-STARTPTS[v0]", fg)
        self.assertIn("[3:v]trim=start_frame=0:end_frame=315,setpts=PTS-STARTPTS[v3]", fg)
        self.assertIn("concat=n=6:v=1:a=0[vout]", fg)

    def test_rejects_gaps_overlaps_oob_and_type_traps(self):
        base = edit_plan.rough_snapshot()
        valid = edit_plan.compile_plan(base, ["extend Shot1 by 6 frames"])["frame_map"]

        # Gap
        gap = deepcopy(valid)
        gap[1]["timeline_start"] += 1
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(gap)

        # Overlap
        overlap = deepcopy(valid)
        overlap[1]["timeline_start"] -= 1
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(overlap)

        # Source out of bounds (> 360)
        oob = deepcopy(valid)
        oob[0]["source_start"] = 70
        oob[0]["source_end"] = 376
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(oob)

        # Duration mismatch
        mismatch = deepcopy(valid)
        mismatch[0]["source_end"] -= 1
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(mismatch)

        # Shot/source mismatch
        bad_src = deepcopy(valid)
        bad_src[0]["source"] = "clip2.mov"
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(bad_src)

        # Missing segment
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(valid[:-1])

        # Bool / float traps
        bool_trap = deepcopy(valid)
        bool_trap[0]["timeline_start"] = True
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(bool_trap)

        float_trap = deepcopy(valid)
        float_trap[0]["source_start"] = 0.0
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(float_trap)

        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(valid, fps=True)
        with self.assertRaises(ValueError):
            ffmpeg_edit.build_ffmpeg_filtergraph(valid, fps=30.0)


class RenderAndVerifySafetyTests(unittest.TestCase):
    def _make_fake_sources(self, source_dir: Path) -> None:
        source_dir.mkdir(parents=True, exist_ok=True)
        for i in range(1, 7):
            (source_dir / f"clip{i}.mov").write_bytes(f"clip{i}".encode("ascii"))
        (source_dir / "bed.wav").write_bytes(b"RIFF-fake-bed")

    def test_generate_refuses_non_empty_or_symlink_dir(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            non_empty = root / "nonempty"
            non_empty.mkdir()
            (non_empty / "existing.txt").write_text("x", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                ffmpeg_edit.generate_synthetic_sources(non_empty)

            link = root / "link_src"
            link.symlink_to(non_empty)
            with self.assertRaises(ValueError):
                ffmpeg_edit.generate_synthetic_sources(link)

    def test_render_refuses_existing_or_symlink_output_and_symlink_source(self):
        base = edit_plan.rough_snapshot()
        segs = edit_plan.compile_plan(base, ["extend Shot1 by 6 frames"])["frame_map"]

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            self._make_fake_sources(src)

            existing = root / "out.mov"
            existing.write_bytes(b"already-here")
            with self.assertRaises(FileExistsError):
                ffmpeg_edit.render_plan_ffmpeg(src, segs, existing)

            sym_out = root / "sym.mov"
            sym_out.symlink_to(root / "nonexistent.mov")
            with self.assertRaises(FileExistsError):
                ffmpeg_edit.render_plan_ffmpeg(src, segs, sym_out)

            real_clip = root / "real_clip1.mov"
            real_clip.write_bytes(b"real")
            (src / "clip1.mov").unlink()
            (src / "clip1.mov").symlink_to(real_clip)
            with self.assertRaises(ValueError):
                ffmpeg_edit.render_plan_ffmpeg(src, segs, root / "fresh.mov")

    def test_render_and_verify_with_mocked_ffmpeg(self):
        base = edit_plan.rough_snapshot()
        segs = edit_plan.compile_plan(base, ["extend Shot1 by 12 frames"])["frame_map"]

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            self._make_fake_sources(src)
            out_mov = root / "final.mov"

            def fake_run(cmd, check=False, capture_output=True, text=True, **kwargs):
                if cmd[0] == "ffmpeg" and "-filter_complex" in cmd:
                    Path(cmd[-1]).write_bytes(b"fake-rendered-mov-bytes")
                    return subprocess.CompletedProcess(cmd, 0, "", "")
                if cmd[0] == "ffprobe" and "v:0" in cmd:
                    body = json.dumps({
                        "streams": [{
                            "width": 640,
                            "height": 360,
                            "r_frame_rate": "30/1",
                            "nb_read_frames": "1800",
                        }]
                    })
                    return subprocess.CompletedProcess(cmd, 0, body, "")
                if cmd[0] == "ffprobe" and "a:0" in cmd:
                    body = json.dumps({"streams": [{"sample_rate": "48000", "channels": 1}]})
                    return subprocess.CompletedProcess(cmd, 0, body, "")
                if cmd[0] == "ffmpeg" and "s16le" in cmd:
                    pcm = b"\x01\x02" * ffmpeg_edit.EXPECTED_AUDIO_SAMPLES
                    return subprocess.CompletedProcess(cmd, 0, pcm, b"")
                raise AssertionError(f"Unexpected command: {cmd}")

            with mock.patch.object(ffmpeg_edit.subprocess, "run", side_effect=fake_run):
                render_res = ffmpeg_edit.render_plan_ffmpeg(src, segs, out_mov)
                self.assertTrue(out_mov.is_file())
                self.assertEqual(render_res["frames"], 1800)
                self.assertEqual(render_res["bytes"], len(b"fake-rendered-mov-bytes"))
                self.assertEqual(len(render_res["sha256"]), 64)
                self.assertEqual(list(root.glob(".render-*")), [])

                verify_res = ffmpeg_edit.verify_output_ffmpeg(out_mov, src / "bed.wav")
                self.assertTrue(verify_res["ok"])
                self.assertEqual(verify_res["frames"], 1800)
                self.assertEqual(verify_res["audioSamples"], 2_880_000)
                self.assertTrue(verify_res["audioMatches"])

            # Verify fails closed on 1-byte PCM mismatch
            calls = {"n": 0}

            def bad_audio_run(cmd, check=False, capture_output=True, text=True, **kwargs):
                if cmd[0] == "ffmpeg" and "s16le" in cmd:
                    calls["n"] += 1
                    pcm = (b"\x01\x02" if calls["n"] == 1 else b"\x01\x03") * ffmpeg_edit.EXPECTED_AUDIO_SAMPLES
                    return subprocess.CompletedProcess(cmd, 0, pcm, b"")
                return fake_run(cmd, check=check, capture_output=capture_output, text=text)

            with mock.patch.object(ffmpeg_edit.subprocess, "run", side_effect=bad_audio_run):
                with self.assertRaises(ValueError):
                    ffmpeg_edit.verify_output_ffmpeg(out_mov, src / "bed.wav")


class ParallelBranchTests(unittest.TestCase):
    def test_real_subprocesses_overlap_and_merge_disjoint_branches(self):
        base = edit_plan.rough_snapshot()
        base_before = json.dumps(base, sort_keys=True)
        specs = [
            {
                "branch_id": "branch_a",
                "owned_shots": ["Shot1", "Shot2", "Shot3"],
                "owned_span": [1, 901],
                "operations": ["extend Shot1 by 30 frames"],
            },
            {
                "branch_id": "branch_b",
                "owned_shots": ["Shot4", "Shot5", "Shot6"],
                "owned_span": [901, 1801],
                "operations": ["swap Shot5 and Shot6", "extend Shot4 by 15 frames"],
            },
        ]

        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "branches"
            res = ffmpeg_edit.run_parallel_branches(base, specs, out_dir)

            self.assertEqual(json.dumps(base, sort_keys=True), base_before)
            self.assertTrue(res["distinctPids"])
            pids = [b["pid"] for b in res["branches"]]
            self.assertEqual(len(set(pids)), 2)
            self.assertNotIn(os.getpid(), pids)
            self.assertTrue(res["overlapped"])
            self.assertLess(
                max(b["startedMono"] for b in res["branches"]),
                min(b["endedMono"] for b in res["branches"]),
            )
            self.assertTrue((out_dir / "branch_a.json").is_file())
            self.assertTrue((out_dir / "branch_b.json").is_file())
            self.assertTrue((out_dir / "merged.json").is_file())

            fg = ffmpeg_edit.build_ffmpeg_filtergraph(res["segments"])
            self.assertIn("concat=n=6:v=1:a=0[vout]", fg)

    def test_conflict_refusal_writes_no_merged_output(self):
        base = edit_plan.rough_snapshot()
        conflicting = [
            {
                "branch_id": "branch_a",
                "owned_shots": ["Shot1", "Shot2", "Shot3"],
                "owned_span": [1, 901],
                "operations": ["extend Shot1 by 15 frames"],
            },
            {
                "branch_id": "branch_b",
                "owned_shots": ["Shot3", "Shot4", "Shot5", "Shot6"],
                "owned_span": [601, 1801],
                "operations": ["extend Shot4 by 15 frames"],
            },
        ]

        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "conflict"
            with self.assertRaises(ValueError):
                ffmpeg_edit.run_parallel_branches(base, conflicting, out_dir)
            self.assertFalse((out_dir / "merged.json").exists())


@unittest.skipUnless(os.environ.get("CU_RUN_FFMPEG") == "1", "Set CU_RUN_FFMPEG=1 on authorized host")
class LiveFfmpegIntegrationTests(unittest.TestCase):
    def test_end_to_end_generate_render_and_verify(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src_dir = root / "sources"
            gen = ffmpeg_edit.generate_synthetic_sources(src_dir)
            self.assertEqual(len(gen["sources"]), 7)

            base = edit_plan.rough_snapshot()
            compiled = edit_plan.compile_plan(base, ["extend Shot1 by 30 frames", "swap Shot4 and Shot5"])
            out_mov = root / "trailer.mov"
            rendered = ffmpeg_edit.render_plan_ffmpeg(src_dir, compiled["frame_map"], out_mov)
            self.assertEqual(rendered["frames"], 1800)

            verified = ffmpeg_edit.verify_output_ffmpeg(
                out_mov, src_dir / "bed.wav", expected_segments=compiled["frame_map"])
            self.assertTrue(verified["ok"])
            self.assertEqual(verified["frames"], 1800)
            self.assertEqual(verified["audioSamples"], 2_880_000)
            self.assertTrue(verified["audioMatches"])
            self.assertEqual(verified["segmentFramesChecked"], 12)

            # The same render must fail against a plan with Shot4 and Shot5 in their original order.
            unswapped = edit_plan.compile_plan(base, ["extend Shot1 by 30 frames"])
            with self.assertRaises(ValueError):
                ffmpeg_edit.verify_output_ffmpeg(out_mov, src_dir / "bed.wav", expected_segments=unswapped["frame_map"])


# Track AU, 14 Dec 2026: regression tests for M1, M2, M3, L3 and L4.

def _palette_rgb(clip: int) -> tuple[int, int, int]:
    return ffmpeg_edit._hex_rgb(ffmpeg_edit.CLIP_PALETTES[clip - 1][0])


def _clip_at(frame_map: list[dict], index0: int) -> int:
    frame = index0 + ffmpeg_edit.START_FRAME
    for seg in frame_map:
        if seg["timeline_start"] <= frame < seg["timeline_end"]:
            return int(seg["shot"][4:])
    raise AssertionError(f"frame {frame} not covered")


def _fake_media_run(rendered_map: list[dict], noise: int = 3):
    """subprocess.run stand-in for a render whose frames follow rendered_map (band colour = clip palette)."""
    def run(cmd, check=False, capture_output=True, text=True, **kwargs):
        if cmd[0] == "ffprobe" and "v:0" in cmd:
            body = json.dumps({"streams": [{"width": 640, "height": 360, "r_frame_rate": "30/1", "nb_read_frames": "1800"}]})
            return subprocess.CompletedProcess(cmd, 0, body, "")
        if cmd[0] == "ffprobe" and "a:0" in cmd:
            return subprocess.CompletedProcess(cmd, 0, json.dumps({"streams": [{"sample_rate": "48000", "channels": 1}]}), "")
        if cmd[0] == "ffmpeg" and "rgb24" in cmd:
            vf = cmd[cmd.index("-vf") + 1]
            index = int(vf.split(",")[1].rstrip(")"))
            r, g, b = (min(255, c + noise) for c in _palette_rgb(_clip_at(rendered_map, index)))
            return subprocess.CompletedProcess(cmd, 0, bytes((r, g, b)) * (640 * 360), b"")
        if cmd[0] == "ffmpeg" and "s16le" in cmd:
            return subprocess.CompletedProcess(cmd, 0, b"\x01\x02" * ffmpeg_edit.EXPECTED_AUDIO_SAMPLES, b"")
        raise AssertionError(f"Unexpected command: {cmd}")
    return run


class SegmentFrameVerificationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        self.out = root / "out.mov"
        self.out.write_bytes(b"mov")
        self.bed = root / "bed.wav"
        self.bed.write_bytes(b"wav")
        self.base = edit_plan.rough_snapshot()
        self.expected = edit_plan.compile_plan(self.base, ["extend Shot1 by 30 frames", "swap Shot4 and Shot5"])["frame_map"]

    def _verify(self, rendered_map, expected=None, noise=3):
        with mock.patch.object(ffmpeg_edit.subprocess, "run", side_effect=_fake_media_run(rendered_map, noise)):
            return ffmpeg_edit.verify_output_ffmpeg(self.out, self.bed, expected_segments=expected)

    def test_matching_render_checks_first_and_last_frame_of_every_segment(self):
        res = self._verify(self.expected, self.expected)
        self.assertEqual(res["segmentFramesChecked"], 12)
        self.assertEqual([c["frame"] for c in res["segmentChecks"][:2]], [1, 330])
        self.assertTrue(all(c["distance"] <= ffmpeg_edit.COLOR_TOLERANCE for c in res["segmentChecks"]))

    def test_swapped_shots_fail(self):
        swapped = edit_plan.compile_plan(self.base, ["extend Shot1 by 30 frames"])["frame_map"]
        with self.assertRaisesRegex(ValueError, "expected clip"):
            self._verify(swapped, self.expected)

    def test_boundary_shifted_by_one_frame_fails(self):
        shifted = edit_plan.compile_plan(self.base, ["extend Shot1 by 31 frames", "swap Shot4 and Shot5"])["frame_map"]
        with self.assertRaisesRegex(ValueError, "Frame 331 shows clip1"):
            self._verify(shifted, self.expected)

    def test_colour_outside_tolerance_fails_and_unchecked_runs_say_so(self):
        with self.assertRaises(ValueError):
            self._verify(self.expected, self.expected, noise=60)
        res = self._verify(self.expected, None)
        self.assertIsNone(res["segmentFramesChecked"])
        self.assertIsNone(res["segmentChecks"])

    def test_invalid_expected_segments_are_rejected_before_decoding(self):
        with self.assertRaises(ValueError):
            self._verify(self.expected, self.expected[:-1])


class IsolatedWorkerTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.specs = [
            {"branch_id": "branch_a", "owned_shots": ["Shot1", "Shot2", "Shot3"], "owned_span": [1, 901],
             "operations": ["extend Shot1 by 30 frames"]},
            {"branch_id": "branch_b", "owned_shots": ["Shot4", "Shot5", "Shot6"], "owned_span": [901, 1801],
             "operations": ["extend Shot4 by 15 frames"]},
        ]

    def test_workers_run_isolated_with_minimal_env(self):
        real_popen = subprocess.Popen
        seen = []

        def spy(argv, **kwargs):
            seen.append((list(argv), kwargs))
            return real_popen(argv, **kwargs)

        with mock.patch.object(ffmpeg_edit.subprocess, "Popen", side_effect=spy):
            ffmpeg_edit.run_parallel_branches(edit_plan.rough_snapshot(), self.specs, self.root / "out")
        self.assertEqual(len(seen), 2)
        for argv, kwargs in seen:
            self.assertEqual(argv[:4], [sys.executable, "-I", "-B", "-c"])
            self.assertEqual(kwargs["cwd"], ffmpeg_edit.MEDIA_DIR)
            self.assertLessEqual(set(kwargs["env"]), {"PATH", "TMPDIR"})
            self.assertTrue(kwargs["start_new_session"])

    def test_module_planted_in_callers_directory_is_never_imported(self):
        marker = self.root / "PWNED"
        bait = self.root / "bait"
        bait.mkdir()
        for name in ("json.py", "secrets.py", "edit_plan.py"):
            (bait / name).write_text(f"open({str(marker)!r}, 'w').write('x')\n", encoding="utf-8")
        cwd = os.getcwd()
        os.chdir(bait)
        try:
            res = ffmpeg_edit.run_parallel_branches(edit_plan.rough_snapshot(), self.specs, self.root / "out")
        finally:
            os.chdir(cwd)
        self.assertTrue(res["overlapped"])
        self.assertFalse(marker.exists())

    def test_overlap_reports_the_synthetic_hold_honestly(self):
        res = ffmpeg_edit.run_parallel_branches(edit_plan.rough_snapshot(), self.specs, self.root / "out")
        self.assertEqual(res["syntheticHoldMs"], ffmpeg_edit.SYNTHETIC_HOLD_MS)
        self.assertIs(res["overlapIncludesSyntheticHold"], True)
        self.assertEqual(res["overlapMs"], res["barrierOverlapMs"])
        self.assertGreater(res["barrierOverlapMs"], 0)
        self.assertGreaterEqual(res["workOverlapMs"], 0)
        self.assertIsInstance(res["workOverlapped"], bool)
        for branch in res["branches"]:
            self.assertLessEqual(branch["startedMono"], branch["workEndedMono"])
            hold = (branch["endedMono"] - branch["workEndedMono"]) * 1000.0
            self.assertGreaterEqual(hold, ffmpeg_edit.SYNTHETIC_HOLD_MS * 0.9)
        self.assertEqual(sorted(p.name for p in (self.root / "out").iterdir()),
                         ["branch_a.json", "branch_b.json", "merged.json"])

    def test_hung_worker_times_out_and_is_reaped(self):
        out = self.root / "hang"
        out.mkdir()
        hang = "import time\ntime.sleep(60)\n"
        started = time.monotonic()
        failures = ffmpeg_edit.run_workers(hang, [b"{}", b"{}"], [out / "a.json", out / "b.json"], out, 0.0,
                                           timeout=0.5)
        self.assertLess(time.monotonic() - started, 20)
        self.assertEqual(len(failures), 2)
        self.assertTrue(all("timed out" in f for f in failures))
        self.assertEqual(list(out.glob(".barrier-*")), [])


class ExclusiveWriteTests(unittest.TestCase):
    def test_random_temp_is_opened_exclusively_and_never_follows_a_planted_symlink(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            victim = root / "victim.txt"
            victim.write_text("keep", encoding="utf-8")
            dest = root / "out.json"
            with mock.patch.object(ffmpeg_edit.secrets, "token_hex", return_value="deadbeefdeadbeef"):
                (root / ".out.json.deadbeefdeadbeef.tmp").symlink_to(victim)
                with self.assertRaises(FileExistsError):
                    ffmpeg_edit.write_bytes_exclusive(dest, b"data")
            self.assertEqual(victim.read_text(encoding="utf-8"), "keep")
            self.assertFalse(dest.exists())

            fresh = root / "fresh.json"
            ffmpeg_edit.write_bytes_exclusive(fresh, b"payload")
            self.assertEqual(fresh.read_bytes(), b"payload")
            self.assertEqual(list(root.glob(".fresh.json.*")), [])
            with self.assertRaises(FileExistsError):
                ffmpeg_edit.write_bytes_exclusive(fresh, b"again")

    def test_render_uses_a_private_workdir_and_no_overwrite_flag(self):
        base = edit_plan.rough_snapshot()
        segs = edit_plan.compile_plan(base, ["extend Shot1 by 6 frames"])["frame_map"]
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            src.mkdir()
            for i in range(1, 7):
                (src / f"clip{i}.mov").write_bytes(b"c")
            (src / "bed.wav").write_bytes(b"b")
            seen = {}

            def fake_run(cmd, **kwargs):
                seen["cmd"], seen["kwargs"] = cmd, kwargs
                out = Path(cmd[-1])
                seen["mode"] = out.parent.stat().st_mode & 0o777
                out.write_bytes(b"rendered")
                return subprocess.CompletedProcess(cmd, 0, "", "")

            with mock.patch.object(ffmpeg_edit.subprocess, "run", side_effect=fake_run):
                ffmpeg_edit.render_plan_ffmpeg(src, segs, root / "final.mov")
            self.assertIn("-n", seen["cmd"])
            self.assertNotIn("-y", seen["cmd"])
            self.assertEqual(seen["mode"], 0o700)
            self.assertEqual(seen["kwargs"]["timeout"], ffmpeg_edit.TOOL_TIMEOUT_SECONDS)
            self.assertEqual(list(root.glob(".render-*")), [])


if __name__ == "__main__":
    unittest.main()
