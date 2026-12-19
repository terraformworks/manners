"""Durable one-use letter claims bound to a pinned source manifest. CU state lane, 13 Dec 2026.

LetterState creates the ledger only on a genuinely new database. Reopening requires the same source
pin and the same ordered records; any missing, extra or damaged row, table or field is refused and
never reset. States move pending -> attempted -> verified exactly once. An attempted letter is never
retried, including after an interruption: a caller must treat it as uncertain evidence.
"""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3

HEX = re.compile(r'[0-9a-f]{64}')
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
FIELDS = {'key', 'seed', 'code', 'revision', 'title', 'quantity'}
VERSION = 1
SCHEMA = (
    'CREATE TABLE meta(key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
    """CREATE TABLE letters(
  key TEXT PRIMARY KEY NOT NULL,
  position INTEGER UNIQUE NOT NULL CHECK(typeof(position)='integer' AND position>=0),
  record TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','attempted','verified')),
  odt_sha TEXT,
  content_sha TEXT,
  CHECK((state='verified')=(odt_sha IS NOT NULL AND content_sha IS NOT NULL)),
  CHECK(state='verified' OR (odt_sha IS NULL AND content_sha IS NULL))
)""",
)
CATALOG = ("SELECT type, name, tbl_name, sql FROM sqlite_master "
           "WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _hex(value):
    return type(value) is str and HEX.fullmatch(value) is not None


def _canonical(record):
    return json.dumps(record, sort_keys=True)


def _check_records(source_pin, records):
    _require(_hex(source_pin), 'Source pin must be lowercase SHA-256 hex')
    _require(type(records) is list and 1 <= len(records) <= 30, 'Expected 1 to 30 records')
    keys, seeds = set(), set()
    for record in records:
        _require(type(record) is dict and set(record) == FIELDS, 'Record fields must be exactly ' + ', '.join(sorted(FIELDS)))
        code, revision, title = record['code'], record['revision'], record['title']
        _require(type(code) is str and NAME.fullmatch(code) is not None and
                 type(revision) is str and NAME.fullmatch(revision) is not None, 'Unsafe code or revision')
        _require(record['key'] == f'{code}--{revision}', 'Key must be CODE--REVISION')
        for field in ('seed', 'quantity'):
            _require(type(record[field]) is int and record[field] >= 0, f'{field} must be a nonnegative integer')
        _require(type(title) is str and 0 < len(title) <= 256 and title.isprintable() and title.strip(),
                 'Title must be printable text')
        _require(record['key'] not in keys and record['seed'] not in seeds, 'Duplicate record key or seed')
        keys.add(record['key'])
        seeds.add(record['seed'])
    return [_canonical(record) for record in records]


def _expected_catalog():
    with closing(sqlite3.connect(':memory:')) as db:
        for statement in SCHEMA:
            db.execute(statement)
        return db.execute(CATALOG).fetchall()


class LetterState:
    def __init__(self, path, source_pin, records):
        self._manifest = _check_records(source_pin, records)
        self._keys = [record['key'] for record in records]
        self._pin = source_pin
        # Only the creator may initialize an empty ledger. SQLite also presents
        # a truncated file as an empty database, even if it held live claims.
        path = Path(path).absolute()
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            created = False
        else:
            os.close(fd)
            created = True
        self._db = sqlite3.connect(path.as_uri() + '?mode=rw', uri=True, timeout=10, isolation_level=None)
        try:
            self._db.execute('PRAGMA synchronous=FULL')
            with self._tx(write=True) as db:
                if created:
                    for statement in SCHEMA:
                        db.execute(statement)
                    db.execute(f'PRAGMA user_version={VERSION}')
                    db.execute("INSERT INTO meta VALUES('source_pin', ?)", (source_pin,))
                    db.executemany("INSERT INTO letters VALUES(?, ?, ?, 'pending', NULL, NULL)",
                                   [(key, n, text) for n, (key, text) in enumerate(zip(self._keys, self._manifest))])
                self._load(db)
        except BaseException:
            self._db.close()
            raise

    def close(self):
        self._db.close()

    def _tx(self, write=False):
        db = self._db

        class Transaction:
            def __enter__(self):
                db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
                return db

            def __exit__(self, kind, error, trace):
                if kind is None:
                    try:
                        db.execute('COMMIT')
                        return False
                    except BaseException:
                        if db.in_transaction:
                            db.execute('ROLLBACK')
                        raise
                if db.in_transaction:
                    db.execute('ROLLBACK')
                return False

        return Transaction()

    def _load(self, db):
        """Validate the whole ledger against the pinned manifest; return rows in request order."""
        _require(db.execute('PRAGMA user_version').fetchone()[0] == VERSION, 'Unknown ledger version')
        _require(db.execute(CATALOG).fetchall() == _expected_catalog(), 'Unexpected ledger schema')
        _require(db.execute('PRAGMA quick_check').fetchall() == [('ok',)], 'Corrupt ledger')
        _require(db.execute('SELECT key, value FROM meta').fetchall() == [('source_pin', self._pin)],
                 'Ledger belongs to a different source pin')
        rows = db.execute('SELECT key, position, record, state, odt_sha, content_sha FROM letters '
                          'ORDER BY position').fetchall()
        _require(len(rows) == len(self._keys), 'Ledger records differ from the manifest')
        out = []
        for n, (key, position, record, state, odt, content) in enumerate(rows):
            _require(key == self._keys[n] and position == n and type(position) is int and
                     record == self._manifest[n], 'Ledger records differ from the manifest')
            if state == 'verified':
                _require(_hex(odt) and _hex(content), 'Verified letter lacks valid hashes')
            else:
                _require(state in ('pending', 'attempted') and odt is None and content is None,
                         'Unverified letter carries hashes or an unknown state')
            out.append(dict(key=key, state=state, odtSha256=odt, contentSha256=content))
        return out

    def rows(self):
        with self._tx() as db:
            return self._load(db)

    def begin(self, key):
        """Durably claim a pending letter. True exactly once; False if ever attempted or verified."""
        _require(key in self._keys, 'Unknown letter key')
        with self._tx(write=True) as db:
            current = {row['key']: row['state'] for row in self._load(db)}
            if current[key] != 'pending':
                return False
            db.execute("UPDATE letters SET state='attempted' WHERE key=? AND state='pending'", (key,))
            return True

    def verify(self, key, odt_sha256, content_sha256):
        """Record the verified hashes of an attempted letter, once."""
        _require(key in self._keys, 'Unknown letter key')
        _require(_hex(odt_sha256) and _hex(content_sha256), 'Hashes must be lowercase SHA-256 hex')
        with self._tx(write=True) as db:
            current = {row['key']: row['state'] for row in self._load(db)}
            _require(current[key] == 'attempted', 'Only an attempted letter can be verified')
            cursor = db.execute("UPDATE letters SET state='verified', odt_sha=?, content_sha=? "
                                "WHERE key=? AND state='attempted'", (odt_sha256, content_sha256, key))
            _require(cursor.rowcount == 1, 'Letter changed concurrently')
