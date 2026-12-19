"""Disposable SQLite letter ledgers. No document conversion."""
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog_letters_state import LetterState


PIN, ODT, CONTENT = (sha256(value).hexdigest() for value in (b'catalog', b'odt', b'paragraphs'))
BAD_HASHES = (None, 42, PIN.upper(), PIN[:-1], PIN + '\n', 'g' * 64)


def record(code, seed, revision='R01'):
    return dict(key=f'{code}--{revision}', seed=seed, code=code, revision=revision,
                title=f'Part {seed}', quantity=seed)


def row(key, state='pending', odt=None, content=None):
    return dict(key=key, state=state, odtSha256=odt, contentSha256=content)


class LetterStateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name).resolve() / 'state.sqlite'
        self.records = [record('Z-2', 1), record('A_1', 0)]
        self.first, self.second = (r['key'] for r in self.records)

    def store(self):
        return closing(LetterState(self.path, PIN, self.records))

    def test_single_and_full_manifests_preserve_request_order(self):
        for count in (1, 30):
            records = [record(f'C{seed}', seed) for seed in range(300, 300 - count, -1)]
            path = self.path.with_name(f'letters-{count}.sqlite')
            with self.subTest(count=count), closing(LetterState(path, PIN, records)) as state:
                self.assertEqual(state.rows(), [row(r['key']) for r in records])

    def test_claim_committed_before_close_and_interruption_never_retries(self):
        with self.store() as writer, self.store() as other:
            self.assertEqual(writer.rows(), [row(self.first), row(self.second)])
            self.assertIs(writer.begin(self.first), True)
            self.assertIs(other.begin(self.first), False)
            self.assertIs(other.begin(self.second), True)
            self.assertIsNone(other.verify(self.second, ODT, CONTENT))
            expected = [row(self.first, 'attempted'), row(self.second, 'verified', ODT, CONTENT)]
            self.assertEqual(writer.rows(), expected)

        with self.store() as reopened:
            self.assertIs(reopened.begin(self.first), False)
            self.assertIs(reopened.begin(self.second), False)
            self.assertEqual(reopened.rows(), expected)

    def test_verify_requires_one_claim_and_two_strict_hashes(self):
        with self.store() as state:
            with self.assertRaises(ValueError):
                state.verify(self.first, ODT, CONTENT)
            self.assertIs(state.begin(self.first), True)
            for bad in BAD_HASHES:
                for pair in ((bad, CONTENT), (ODT, bad)):
                    with self.subTest(pair=pair), self.assertRaises(ValueError):
                        state.verify(self.first, *pair)
            self.assertEqual(state.rows(), [row(self.first, 'attempted'), row(self.second)])
            state.verify(self.first, ODT, CONTENT)
            with self.assertRaises(ValueError):
                state.verify(self.first, CONTENT, ODT)
        with self.store() as state:
            self.assertEqual(state.rows()[0], row(self.first, 'verified', ODT, CONTENT))

    def test_reopen_binds_pin_order_and_entire_manifest_without_reset(self):
        with self.store() as state:
            state.begin(self.first)
        a, b = self.records
        for pin, records in ((ODT, [a, b]), (PIN, [b, a]), (PIN, [a]),
                             (PIN, [a, dict(b, title='Changed')]), (PIN, [a, dict(b, quantity=1)])):
            with self.subTest(pin=pin, records=records), self.assertRaises(ValueError):
                LetterState(self.path, pin, records).close()
        with self.store() as state:
            self.assertIs(state.begin(self.first), False)
            self.assertEqual(state.rows(), [row(self.first, 'attempted'), row(self.second)])

    def test_invalid_manifests_and_pins_on_fresh_paths(self):
        a, b = self.records
        bad = [[], [a, a.copy()], [a, dict(a, seed=2)], [record(f'C{i}', i) for i in range(31)]]
        bad.extend([a, record(code, 2, rev)] for code, rev in (
            ('../x', 'R1'), ('A.B', 'R1'), ('-X', 'R1'), ('X' * 65, 'R1'), ('X', 'R/1')))
        bad.extend([a, dict(b, **change)] for change in (
            dict(seed=True), dict(seed=-1), dict(seed=0.0), dict(quantity=False), dict(quantity=-1),
            dict(quantity=0.0), dict(title=None), dict(key='Other--R01'), dict(extra=True)))
        bad.append([a, {k: v for k, v in b.items() if k != 'title'}])
        cases = [(PIN, records) for records in bad] + [(pin, [a]) for pin in BAD_HASHES]
        for i, (pin, records) in enumerate(cases):
            with self.subTest(pin=pin, records=records), self.assertRaises(ValueError):
                LetterState(self.path.with_name(f'bad-{i}.sqlite'), pin, records).close()

    def test_examiner_can_read_ordered_records_and_persisted_hashes(self):
        with self.store() as state:
            state.begin(self.first)
            state.verify(self.first, ODT, CONTENT)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT value FROM meta WHERE key='source_pin'").fetchall(), [(PIN,)])
            rows = db.execute('SELECT key,record,state,odt_sha,content_sha FROM letters ORDER BY position').fetchall()
        self.assertEqual([json.loads(r[1]) for r in rows], self.records)
        for saved, expected in zip(rows, self.records):
            self.assertEqual(list(json.loads(saved[1])), sorted(expected))
        self.assertEqual([(r[0], *r[2:]) for r in rows],
                         [(self.first, 'verified', ODT, CONTENT), (self.second, 'pending', None, None)])

    def test_corrupt_ledger_refused_instead_of_reinitializing(self):
        for i, sql in enumerate((
            'DROP TABLE letters', 'DROP TABLE meta', 'CREATE TABLE unexpected (value TEXT)',
            'DELETE FROM meta', "DELETE FROM letters WHERE state='verified'",
            "UPDATE letters SET record='{}'", "UPDATE letters SET state='unknown'",
            "UPDATE letters SET odt_sha='broken' WHERE state='verified'",
            "UPDATE letters SET content_sha=NULL WHERE state='verified'",
            "UPDATE letters SET state='pending' WHERE state='verified'",
        )):
            with self.subTest(sql=sql):
                path = self.path.with_name(f'corrupt-{i}.sqlite')
                with closing(LetterState(path, PIN, self.records)) as state:
                    state.begin(self.first)
                    state.verify(self.first, ODT, CONTENT)
                with closing(sqlite3.connect(path, isolation_level=None)) as db:
                    db.execute('PRAGMA ignore_check_constraints=ON')
                    db.execute(sql)
                with self.assertRaises((ValueError, sqlite3.DatabaseError, OSError)):
                    LetterState(path, PIN, self.records).close()

    def test_empty_existing_database_cannot_reissue_an_attempt(self):
        with self.store() as state:
            self.assertTrue(state.begin(self.first))
        self.path.write_bytes(b'')
        with self.assertRaises((ValueError, sqlite3.DatabaseError, OSError)):
            LetterState(self.path, PIN, self.records).close()
        self.assertEqual(self.path.read_bytes(), b'')


if __name__ == '__main__':
    unittest.main()
