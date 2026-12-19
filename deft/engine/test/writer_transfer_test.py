import os
import stat
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ENGINE = Path(__file__).resolve().parent.parent
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

import linux.writer_transfer as wt


class WriterTransferTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='cu-wt-test-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_string_paths_and_case_insensitive_extension(self):
        for name in ['item.odt', 'item.ODT', 'item.OdT']:
            path = self.root / name
            self.assertEqual(wt.validate_inputs(str(path), 1, 'Item', 1), (None, path))
            wt._write_exclusive(str(path), b'fixture')
            self.assertEqual(path.read_bytes(), b'fixture')
            path.unlink()

    def test_parent_directory_controls_and_symlinks(self):
        bad = self.root / 'line\nbreak'
        bad.mkdir()
        real = self.root / 'real'
        (real / 'nested').mkdir(parents=True)
        link = self.root / 'link'
        link.symlink_to(real, target_is_directory=True)
        for parent in (bad, link, link / 'nested'):
            with self.assertRaises(ValueError):
                wt.validate_inputs(parent / 'item.odt', 1, 'Item', 1)

    def test_valid_catalog_titles_punctuation_and_bounds(self):
        titles = [
            'A',
            'Blue Notebook',
            'Composite Bearing Housing (Reinforced)',
            'Anodized Bearing Housing (High-Temp)',
            'Milled Check Valve (Low-Mass)',
            'Item-01 (Rev 2)',
            '(A)',
            'A-B',
            'A' * 64,
        ]
        for i, title in enumerate(titles):
            out_dir, out_file = wt.validate_inputs(self.root / f'item-{i}.odt', 1, title, 42)
            self.assertIsNone(out_dir)
            self.assertEqual(out_file, self.root.resolve() / f'item-{i}.odt')

        for qty in (1, 20, 42, 660, 999):
            out_dir, out_file = wt.validate_inputs(self.root / f'qty-{qty}.odt', 1, 'Blue Notebook', qty)
            self.assertIsNone(out_dir)
            self.assertEqual(out_file.name, f'qty-{qty}.odt')

        for seed in (0, 1, 1000, 999_999):
            out_dir, out_file = wt.validate_inputs(self.root / f'run.{seed}', seed, 'Blue Notebook', 1)
            self.assertIsNone(out_file)
            self.assertEqual(out_dir, self.root.resolve() / f'run.{seed}')

        allowed_chars = (
            'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -()'
        )
        for ch in allowed_chars:
            self.assertIn(ch, wt.US_CHORDS)
        self.assertEqual(wt.US_CHORDS['-'], (0x002d, False))
        self.assertEqual(wt.US_CHORDS['('], (0x0039, True))
        self.assertEqual(wt.US_CHORDS[')'], (0x0030, True))
        self.assertEqual(wt.US_CHORDS[' '], (0x0020, False))
        self.assertEqual(wt.US_CHORDS['B'], (ord('b'), True))
        self.assertEqual(wt.US_CHORDS['b'], (ord('b'), False))
        self.assertEqual(wt.US_CHORDS['9'], (ord('9'), False))

    def test_rejects_disallowed_punctuation_and_title_bounds(self):
        bad_titles = [
            '---', '()', 'A  B', 'A - B', '(c)', 'Item (R)', 'Tag (tm)',
            '',
            ' ',
            '   ',
            ' Blue',
            'Blue ',
            'A' * 65,
            'Blue_Notebook',
            'Blue.Notebook',
            'Blue, Notebook',
            'Blue: Notebook',
            'Blue; rm -rf /',
            'Blue/Notebook',
            'Blue\\Notebook',
            'Blue"Notebook"',
            "Blue'Notebook'",
            'Blue$1',
            'Blue`id`',
            'Blue|cat',
            'Blue&bg',
            'Blue<in>',
            'Blue*',
            'Blue\u2013Notebook',
            'Caf\u00e9',
            'Blue\u00a0Notebook',
        ]
        for title in bad_titles:
            with self.subTest(title=title):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(self.root / 'out.odt', 1, title, 42)

    def test_rejects_control_characters_in_title_and_output(self):
        ctrl_titles = [
            'Blue Notebook\n',
            '\nBlue Notebook',
            'Blue\nNotebook',
            'Blue\rNotebook',
            'Blue\tNotebook',
            'Blue\x00Notebook',
            'Blue\x07Notebook',
            'Blue\x1bNotebook',
            'Blue\x7fNotebook',
            'Blue\x0bNotebook',
            'Blue\x0cNotebook',
        ]
        for title in ctrl_titles:
            with self.subTest(title=title):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(self.root / 'out.odt', 1, title, 42)

        ctrl_paths = [
            Path(f'{self.root}/a\x00b.odt'),
            self.root / 'out\n.odt',
            self.root / 'out\r.odt',
            self.root / 'out\t.odt',
            self.root / 'out\x1b.odt',
            self.root / 'out\x7f.odt',
        ]
        for path in ctrl_paths:
            with self.subTest(path=repr(path)):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(path, 1, 'Blue Notebook', 42)

    def test_rejects_wrong_types_and_out_of_range_numbers(self):
        for bad_seed in (True, False, 1.0, '1', None, -1, 1_000_000):
            with self.subTest(seed=bad_seed):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(self.root / 'out.odt', bad_seed, 'Blue Notebook', 42)

        for bad_qty in (True, False, 42.0, '42', None, 0, -5, 1000):
            with self.subTest(quantity=bad_qty):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(self.root / 'out.odt', 1, 'Blue Notebook', bad_qty)

        for bad_title in (None, 123, b'Blue Notebook', ['Blue Notebook']):
            with self.subTest(title=bad_title):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(self.root / 'out.odt', 1, bad_title, 42)

        for bad_output in (None, 123):
            with self.subTest(output=bad_output):
                with self.assertRaises(TypeError):
                    wt.validate_inputs(bad_output, 1, 'Blue Notebook', 42)

    def test_rejects_existing_targets_and_symlinks(self):
        existing_file = self.root / 'exists.odt'
        existing_file.write_bytes(b'old')
        with self.assertRaises(FileExistsError):
            wt.validate_inputs(existing_file, 1, 'Blue Notebook', 42)

        existing_dir = self.root / 'exists-dir'
        existing_dir.mkdir()
        with self.assertRaises(FileExistsError):
            wt.validate_inputs(existing_dir, 1, 'Blue Notebook', 42)

        live_file_link = self.root / 'link-file.odt'
        live_file_link.symlink_to(existing_file)
        with self.assertRaises(FileExistsError):
            wt.validate_inputs(live_file_link, 1, 'Blue Notebook', 42)

        live_dir_link = self.root / 'link-dir'
        live_dir_link.symlink_to(existing_dir)
        with self.assertRaises(FileExistsError):
            wt.validate_inputs(live_dir_link, 1, 'Blue Notebook', 42)

        dangling_link = self.root / 'dangling.odt'
        dangling_link.symlink_to(self.root / 'nonexistent-target.odt')
        with self.assertRaises(FileExistsError):
            wt.validate_inputs(dangling_link, 1, 'Blue Notebook', 42)

    def test_rejects_invalid_and_traversal_paths(self):
        invalid_value_paths = [
            self.root / '..' / 'escape.odt',
            Path('../escape.odt'),
            self.root / '.hidden.odt',
            self.root / '.hidden-dir',
            Path('.'),
            Path(''),
            Path('/'),
            self.root / ('a' * 77 + '.odt'),
            self.root / 'bad name.odt',
            self.root / 'bad;name.odt',
            self.root / 'bad(1).odt',
            self.root / 'bad$x.odt',
        ]
        for path in invalid_value_paths:
            with self.subTest(path=str(path)):
                with self.assertRaises(ValueError):
                    wt.validate_inputs(path, 1, 'Blue Notebook', 42)

        with self.assertRaises(FileNotFoundError):
            wt.validate_inputs(self.root / 'missing-parent' / 'out.odt', 1, 'Blue Notebook', 42)

        parent_file = self.root / 'not-a-dir'
        parent_file.write_bytes(b'file')
        with self.assertRaises(FileNotFoundError):
            wt.validate_inputs(parent_file / 'out.odt', 1, 'Blue Notebook', 42)

    def test_transfer_fails_validation_before_gui_or_subprocess(self):
        boom = AssertionError('GUI or subprocess must not be invoked')
        with (
            mock.patch.object(wt, 'isolated_display', side_effect=boom) as m_disp,
            mock.patch.object(wt, 'writer', side_effect=boom) as m_writer,
            mock.patch.object(wt.sp, 'run', side_effect=boom) as m_run,
        ):
            with self.assertRaises(ValueError):
                wt.transfer(self.root / 'item.odt', 1, 'Blue Notebook', 42, record=True)
            with self.assertRaises(ValueError):
                wt.transfer(self.root / 'item.odt', 1, 'Bad;Title', 42)
            m_disp.assert_not_called()
            m_writer.assert_not_called()
            m_run.assert_not_called()

    def test_write_exclusive_mode_no_overwrite_and_symlink_rejection(self):
        dest = self.root / 'exclusive.odt'
        wt._write_exclusive(dest, b'payload-1')
        self.assertEqual(dest.read_bytes(), b'payload-1')
        self.assertEqual(stat.S_IMODE(os.lstat(dest).st_mode), 0o600)

        with self.assertRaises(FileExistsError):
            wt._write_exclusive(dest, b'payload-2')
        self.assertEqual(dest.read_bytes(), b'payload-1')

        live_link = self.root / 'live-link.odt'
        live_link.symlink_to(dest)
        with self.assertRaises(FileExistsError):
            wt._write_exclusive(live_link, b'overwrite-via-link')
        self.assertEqual(dest.read_bytes(), b'payload-1')

        missing_target = self.root / 'dangling-target.odt'
        dangling_link = self.root / 'dangling-link.odt'
        dangling_link.symlink_to(missing_target)
        with self.assertRaises(FileExistsError):
            wt._write_exclusive(dangling_link, b'create-via-dangling')
        self.assertFalse(missing_target.exists())

    def test_write_exclusive_concurrent_race_single_winner_no_overwrite(self):
        dest = self.root / 'race.odt'
        workers = 8
        barrier = threading.Barrier(workers)
        lock = threading.Lock()
        winners = []
        collisions = []
        unexpected = []

        def attempt(idx):
            try:
                barrier.wait(timeout=5)
                wt._write_exclusive(dest, f'writer-{idx}'.encode('ascii'))
                with lock:
                    winners.append(idx)
            except FileExistsError:
                with lock:
                    collisions.append(idx)
            except BaseException as exc:
                with lock:
                    unexpected.append(exc)

        threads = [threading.Thread(target=attempt, args=(i,)) for i in range(workers)]
        for th in threads:
            th.start()
        for th in threads:
            th.join(timeout=10)
            self.assertFalse(th.is_alive())

        self.assertEqual(unexpected, [])
        self.assertEqual(len(winners), 1)
        self.assertEqual(len(collisions), workers - 1)
        self.assertEqual(dest.read_bytes(), f'writer-{winners[0]}'.encode('ascii'))

    def test_write_exclusive_unlinks_partial_file_on_write_error(self):
        dest = self.root / 'partial.odt'
        with self.assertRaises(TypeError):
            wt._write_exclusive(dest, 'not-bytes')
        self.assertFalse(dest.exists())

    def test_failed_flush_does_not_expose_or_remove_a_concurrent_output(self):
        dest = self.root / 'concurrent.odt'

        def concurrent_write(_fd):
            self.assertFalse(dest.exists())
            dest.write_bytes(b'other writer')
            raise OSError('simulated flush failure')

        with mock.patch.object(wt.os, 'fsync', side_effect=concurrent_write):
            with self.assertRaisesRegex(OSError, 'flush failure'):
                wt._write_exclusive(dest, b'uncommitted')
        self.assertEqual(dest.read_bytes(), b'other writer')
        self.assertEqual(list(self.root.iterdir()), [dest])


if __name__ == '__main__':
    unittest.main()
