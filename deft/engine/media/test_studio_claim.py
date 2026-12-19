"""Unit tests for media/studio_claim.py (stdlib only)."""
import concurrent.futures
import os
import pathlib
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from studio_claim import reserve


PIN_A = "0123456789abcdef" * 4
PIN_B = "fedcba9876543210" * 4
PIN_C = "a1b2c3d4e5f60718" * 4
PIN_D = "9876543210fedcba" * 4


class StudioClaimTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="studio-claim-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)
        self.root = self._make_private_dir("claims")

    def _make_private_dir(self, name, parent=None):
        target = (parent or self.base) / name
        target.mkdir(mode=0o700)
        os.chmod(target, 0o700)
        return target

    def _seed_unrelated(self, root):
        note = root / "unrelated.txt"
        note.write_text("keep-me", encoding="utf-8")
        subdir = root / "other_dir"
        subdir.mkdir(mode=0o700)
        inner = subdir / "preserved.txt"
        inner.write_text("do-not-delete", encoding="utf-8")
        return note, inner

    def _assert_unrelated_intact(self, note, inner):
        self.assertTrue(note.is_file())
        self.assertEqual(note.read_text(encoding="utf-8"), "keep-me")
        self.assertTrue(inner.is_file())
        self.assertEqual(inner.read_text(encoding="utf-8"), "do-not-delete")

    def test_reserve_creates_exclusive_directory_and_preserves_unrelated(self):
        note, inner = self._seed_unrelated(self.root)
        claimed_a = reserve(self.root, PIN_A)
        self.assertIsInstance(claimed_a, pathlib.Path)
        self.assertEqual(claimed_a, self.root / PIN_A)
        self.assertTrue(claimed_a.is_dir())
        self.assertFalse(claimed_a.is_symlink())
        self.assertEqual(list(claimed_a.iterdir()), [])

        claimed_b = reserve(self.root, PIN_B)
        self.assertEqual(claimed_b, self.root / PIN_B)
        self.assertTrue(claimed_b.is_dir())
        self.assertTrue(claimed_a.is_dir())
        self._assert_unrelated_intact(note, inner)

    def test_replay_raises_without_deleting_claim_or_unrelated_files(self):
        note, inner = self._seed_unrelated(self.root)
        claimed = reserve(self.root, PIN_A)
        sentinel = claimed / "receipt.txt"
        sentinel.write_text("committed", encoding="utf-8")

        with self.assertRaises((ValueError, OSError)):
            reserve(self.root, PIN_A)

        self.assertTrue(claimed.is_dir())
        self.assertFalse(claimed.is_symlink())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "committed")
        self._assert_unrelated_intact(note, inner)

    def test_existing_file_at_destination_raises_without_deletion(self):
        note, inner = self._seed_unrelated(self.root)
        existing = self.root / PIN_A
        existing.write_text("occupied", encoding="utf-8")

        with self.assertRaises((ValueError, OSError)):
            reserve(self.root, PIN_A)

        self.assertTrue(existing.is_file())
        self.assertFalse(existing.is_symlink())
        self.assertEqual(existing.read_text(encoding="utf-8"), "occupied")
        self._assert_unrelated_intact(note, inner)

    def test_symlink_destination_rejected_without_deletion_or_following(self):
        note, inner = self._seed_unrelated(self.root)
        outside_dir = self._make_private_dir("outside_dir")
        outside_file = outside_dir / "keep.txt"
        outside_file.write_text("outside", encoding="utf-8")
        missing_target = self.base / "missing_target"

        cases = (
            ("dangling", PIN_A, missing_target, False),
            ("existing_dir", PIN_B, outside_dir, True),
            ("existing_file", PIN_C, outside_file, False),
        )
        for label, pin, target, is_dir in cases:
            with self.subTest(kind=label):
                dest = self.root / pin
                dest.symlink_to(target, target_is_directory=is_dir)
                with self.assertRaises((ValueError, OSError)):
                    reserve(self.root, pin)
                self.assertTrue(dest.is_symlink())
                self.assertEqual(os.readlink(dest), str(target))

        self.assertFalse(os.path.lexists(missing_target))
        self.assertEqual(outside_file.read_text(encoding="utf-8"), "outside")
        self._assert_unrelated_intact(note, inner)

    def test_wrong_root_paths_and_permissions_rejected(self):
        # Nonexistent directory
        missing_root = self.base / "missing_root"
        with self.assertRaises((ValueError, OSError)):
            reserve(missing_root, PIN_A)
        self.assertFalse(os.path.lexists(missing_root))

        # Regular file instead of directory
        file_root = self.base / "file_root"
        file_root.write_text("not-a-dir", encoding="utf-8")
        with self.assertRaises((ValueError, OSError)):
            reserve(file_root, PIN_A)
        self.assertEqual(file_root.read_text(encoding="utf-8"), "not-a-dir")

        # Relative path pointing to an existing private real directory
        rel_root = pathlib.Path(os.path.relpath(self.root, pathlib.Path.cwd()))
        self.assertFalse(rel_root.is_absolute())
        with self.assertRaises((ValueError, OSError)):
            reserve(rel_root, PIN_A)
        self.assertFalse(os.path.lexists(self.root / PIN_A))

        # Direct symlink root
        link_root = self.base / "link_root"
        link_root.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            reserve(link_root, PIN_A)
        self.assertFalse(os.path.lexists(self.root / PIN_A))

        # Symlinked ancestor directory
        real_parent = self._make_private_dir("real_parent")
        nested = self._make_private_dir("nested", parent=real_parent)
        link_parent = self.base / "link_parent"
        link_parent.symlink_to(real_parent, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            reserve(link_parent / "nested", PIN_A)
        self.assertFalse(os.path.lexists(nested / PIN_A))

        # Non-canonical path with '..'
        self._make_private_dir("sub", parent=self.root)
        dotdot_root = self.root / "sub" / ".."
        with self.assertRaises((ValueError, OSError)):
            reserve(dotdot_root, PIN_A)
        self.assertFalse(os.path.lexists(self.root / PIN_A))

        # Non-private directory modes (group/world access bits set)
        for mode in (0o755, 0o770, 0o707, 0o750, 0o701):
            with self.subTest(mode=oct(mode)):
                public_root = self._make_private_dir(f"public_{mode:o}")
                os.chmod(public_root, mode)
                with self.assertRaises((ValueError, OSError)):
                    reserve(public_root, PIN_A)
                self.assertFalse(os.path.lexists(public_root / PIN_A))

    def test_malformed_pins_rejected_without_side_effects(self):
        note, inner = self._seed_unrelated(self.root)
        before = sorted(p.name for p in self.root.iterdir())

        bad_pins = (
            "",
            " " * 64,
            "a" * 63,
            "a" * 65,
            "a" * 32,
            "A" * 64,
            "a" * 63 + "F",
            "g" * 64,
            "a" * 63 + "-",
            " " + "a" * 63,
            "a" * 64 + "\n",
            "a" * 63 + "\x00",
            ".",
            "..",
            "../" + "a" * 61,
            "a" * 31 + "/" + "a" * 32,
            "a" * 31 + "\\" + "a" * 32,
            "\u0660" * 64,
        )
        for pin in bad_pins:
            with self.subTest(pin=pin):
                with self.assertRaises((ValueError, OSError)):
                    reserve(self.root, pin)

        for non_str in (None, 123, b"a" * 64, [PIN_A]):
            with self.subTest(non_str=type(non_str).__name__):
                with self.assertRaises((ValueError, OSError, TypeError)):
                    reserve(self.root, non_str)

        self.assertEqual(sorted(p.name for p in self.root.iterdir()), before)
        self._assert_unrelated_intact(note, inner)

    def _run_race(self, root, pin, workers=8):
        barrier = threading.Barrier(workers)

        def attempt():
            barrier.wait(timeout=5)
            try:
                return ("win", reserve(root, pin))
            except (ValueError, OSError) as exc:
                return ("loss", type(exc).__name__)

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(attempt) for _ in range(workers)]
            return [f.result(timeout=10) for f in futures]

    def test_race_eight_workers_single_winner_and_no_deletion(self):
        note, inner = self._seed_unrelated(self.root)

        for pin in (PIN_A, PIN_B):
            with self.subTest(pin=pin):
                results = self._run_race(self.root, pin, workers=8)
                winners = [val for status, val in results if status == "win"]
                losses = [val for status, val in results if status == "loss"]
                self.assertEqual(len(winners), 1, f"expected 1 winner, got {results}")
                self.assertEqual(len(losses), 7, f"expected 7 losses, got {results}")

                claimed = winners[0]
                self.assertIsInstance(claimed, pathlib.Path)
                self.assertEqual(claimed, self.root / pin)
                self.assertTrue(claimed.is_dir())
                self.assertFalse(claimed.is_symlink())

                # Replay race on already-claimed pin must yield 0 winners and preserve contents
                sentinel = claimed / "winner.txt"
                sentinel.write_text(pin, encoding="utf-8")
                replay_results = self._run_race(self.root, pin, workers=8)
                self.assertEqual(
                    [s for s, _ in replay_results],
                    ["loss"] * 8,
                    f"replay race must have 0 winners, got {replay_results}",
                )
                self.assertTrue(claimed.is_dir())
                self.assertEqual(sentinel.read_text(encoding="utf-8"), pin)

        # 8-worker race against a symlink destination must yield 0 winners and leave symlink intact
        outside_target = self.base / "race_missing_target"
        link_dest = self.root / PIN_D
        link_dest.symlink_to(outside_target)
        link_results = self._run_race(self.root, PIN_D, workers=8)
        self.assertEqual([s for s, _ in link_results], ["loss"] * 8)
        self.assertTrue(link_dest.is_symlink())
        self.assertFalse(os.path.lexists(outside_target))

        self._assert_unrelated_intact(note, inner)


if __name__ == "__main__":
    unittest.main()
