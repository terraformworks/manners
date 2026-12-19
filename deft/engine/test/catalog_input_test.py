"""Input boundaries of the Mac synthetic document examiner."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from mac.catalog_exam import load_record, run


class CatalogInputTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.path = self.root/'catalog.json'
        self.record = dict(code='BRM-4821', revision='R03', title='Copper Valve', quantity=42)

    def write(self, data):
        self.path.write_text(json.dumps(data), encoding='utf-8')

    def test_only_four_observed_fields_reach_the_helper(self):
        with patch('subprocess.check_output', side_effect=AssertionError('Unexpected Node call')):
            for obj in (self.record, dict(observed={**self.record, 'score':1}, verified=True)):
                self.write(obj)
                self.assertEqual(load_record(self.path), self.record)

    def test_ambiguous_or_invalid_input_never_reaches_the_helper(self):
        for obj in [None, [], dict(self.record, observed=None), dict(observed=[]),
                    *[dict(self.record, quantity=v) for v in (True, 1.0, '1', 0, 1000)],
                    dict(self.record, title=''), dict(self.record, code=' BRM-4821')]:
            with self.subTest(obj=obj):
                self.write(obj)
                with self.assertRaises(RuntimeError):
                    load_record(self.path)

    def test_duplicate_field_and_symlink_refused(self):
        self.path.write_text('{"quantity":7,' + json.dumps(self.record)[1:])
        with self.assertRaisesRegex(RuntimeError, 'Duplicate'):
            load_record(self.path)
        self.write(self.record)
        alias = self.root/'alias'
        alias.symlink_to(self.path)
        with self.assertRaisesRegex(RuntimeError, 'regular'):
            load_record(alias)

    def test_no_preview_downgrade(self):
        for kind in ('plan', 'stale-revision-refused'):
            self.write(dict(observed=self.record, explanations=[dict(kind=kind)]))
            with self.assertRaisesRegex(RuntimeError, 'seed'):
                run(self.root/'unused', self.path, self.root/'out')
            self.assertFalse((self.root/'out').exists())

    def test_seeded_grading_failure_never_retries_without_seed(self):
        self.write(dict(observed=self.record))
        with patch('subprocess.check_output', side_effect=RuntimeError('grading failed')) as checker:
            with self.assertRaisesRegex(RuntimeError, 'grading failed'):
                run(self.root/'unused', self.path, self.root/'out', '42')
        self.assertEqual(checker.call_count, 1)
        self.assertEqual(checker.call_args.kwargs['input'], self.path.read_bytes())
        self.assertFalse((self.root/'out').exists())


if __name__ == '__main__':
    unittest.main()
