"""CU lead, 13 Dec 2026: durable SQLite soak manifest. Records attempts; never runs or retries work.

The manifest table holds the live revision and [released, deadline) window per slot ID. Every
operation reads it inside its own transaction, so an older handle cannot act on a superseded
revision. One attempt per (id, revision), ever: an interrupted or failed key stays consumed.
Invalid input, a stale or unknown revision, or an unexpected schema or row raises ValueError.
"""
from contextlib import closing
import os
import sqlite3

FIELDS = {'id', 'revision', 'released', 'deadline'}
TEXT = "typeof({0})='text' AND length({0})>0 AND trim({0})={0}"
SCHEMA = (
    f"""CREATE TABLE manifest(
  id TEXT PRIMARY KEY NOT NULL CHECK({TEXT.format('id')}),
  revision TEXT NOT NULL CHECK({TEXT.format('revision')}),
  released INTEGER NOT NULL CHECK(typeof(released)='integer' AND released>=0),
  deadline INTEGER NOT NULL CHECK(typeof(deadline)='integer' AND deadline>=released)
) WITHOUT ROWID""",
    f"""CREATE TABLE attempts(
  id TEXT NOT NULL CHECK({TEXT.format('id')}),
  revision TEXT NOT NULL CHECK({TEXT.format('revision')}),
  started INTEGER NOT NULL CHECK(typeof(started)='integer' AND started>=0),
  finished INTEGER CHECK(finished IS NULL OR (typeof(finished)='integer' AND finished>=started)),
  verified INTEGER CHECK(verified IS NULL OR (typeof(verified)='integer' AND verified IN (0,1))),
  CHECK((finished IS NULL)=(verified IS NULL)),
  PRIMARY KEY(id, revision)
) WITHOUT ROWID""",
)
# Every schema object except SQLite's reserved sqlite_ names; '_' is escaped, not a wildcard.
CATALOG = ("SELECT type, name, tbl_name, sql FROM sqlite_master "
           "WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
VERSION = 1  # PRAGMA user_version marks an initialized store, so lost tables are never recreated.


def _key(value):
    return type(value) is str and bool(value) and value.strip() == value


def _seconds(value):
    return type(value) is int and value >= 0


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _expected_catalog():
    with closing(sqlite3.connect(':memory:')) as db:
        for statement in SCHEMA:
            db.execute(statement)
        return db.execute(CATALOG).fetchall()


def _check_schedule(schedule):
    _require(type(schedule) is list, 'Schedule must be a list')
    seen = set()
    for row in schedule:
        _require(type(row) is dict and set(row) == FIELDS, 'Invalid schedule row fields')
        _require(_key(row['id']) and _key(row['revision']), 'Invalid schedule identity or revision')
        _require(row['id'] not in seen, 'Duplicate schedule identity')
        _require(_seconds(row['released']) and _seconds(row['deadline']) and
                 row['released'] <= row['deadline'], 'Invalid schedule timestamps')
        seen.add(row['id'])
    return [(r['id'], r['revision'], r['released'], r['deadline']) for r in schedule]


def _check_call(slot_id, revision, now):
    _require(_key(slot_id) and _key(revision), 'Invalid identity or revision')
    _require(_seconds(now), 'now must be a nonnegative integer')


class SoakStore:
    def __init__(self, path, schedule):
        rows = _check_schedule(schedule)
        _require(isinstance(path, (str, os.PathLike)), 'Invalid store path')
        self._db = sqlite3.connect(path, timeout=10, isolation_level=None)
        try:
            self._db.execute('PRAGMA synchronous=FULL')
            with self._tx(write=True) as db:
                version = db.execute('PRAGMA user_version').fetchone()[0]
                if version == 0 and not db.execute(CATALOG).fetchall():
                    # Only a genuinely new, uninitialized database receives a schema.
                    for statement in SCHEMA:
                        db.execute(statement)
                    db.execute(f'PRAGMA user_version={VERSION}')
                _require(db.execute('PRAGMA user_version').fetchone()[0] == VERSION, 'Unknown store version')
                _require(db.execute(CATALOG).fetchall() == _expected_catalog(), 'Unexpected store schema')
                _require(db.execute('PRAGMA quick_check').fetchall() == [('ok',)], 'Corrupt store')
                manifest, attempts = self._load(db)
                # A restart submits a full schedule. Omitting a pending slot must
                # never make the smaller schedule appear complete.
                _require(manifest.keys() <= {row[0] for row in rows}, 'Missing prior slot')
                history = {(a['id'], a['revision']): a for a in attempts}
                for slot_id, revision, released, deadline in rows:
                    prior = manifest.get(slot_id)
                    attempt = history.get((slot_id, revision))
                    if prior and prior[0] == revision:
                        _require(prior[1:] == (released, deadline), 'Window changed without revision')
                    else:
                        _require(attempt is None, 'Cannot restore a consumed revision')
                    if attempt is not None:
                        _require(released <= attempt['started'] < deadline and
                                 (attempt['finished'] is None or attempt['finished'] < deadline),
                                 'Schedule window excludes a recorded attempt')
                db.executemany(
                    'INSERT INTO manifest VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET '
                    'revision=excluded.revision, released=excluded.released, deadline=excluded.deadline', rows)
                self._load(db)
        except sqlite3.DatabaseError as error:
            self._db.close()
            if isinstance(error, sqlite3.OperationalError):
                raise
            raise ValueError('Unreadable or corrupt store') from error
        except BaseException:
            self._db.close()
            raise

    def close(self):
        self._db.close()

    def _tx(self, write=False):
        store = self

        class Transaction:
            def __enter__(self):
                store._db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
                return store._db

            def __exit__(self, kind, error, trace):
                if kind is None:
                    try:
                        store._db.execute('COMMIT')
                        return False
                    except sqlite3.Error as failure:
                        store._rollback()
                        if not isinstance(failure, sqlite3.DatabaseError) or \
                                isinstance(failure, sqlite3.OperationalError):
                            raise
                        raise ValueError('Corrupt or inconsistent store') from failure
                else:
                    store._rollback()
                # Corruption found by SQLite fails closed as ValueError; lock timeouts propagate.
                if isinstance(error, sqlite3.DatabaseError) and not isinstance(error, sqlite3.OperationalError):
                    raise ValueError('Corrupt or inconsistent store') from error
                return False

        return Transaction()

    def _rollback(self):
        # Never leave the handle inside a transaction after a failed body or COMMIT.
        if self._db.in_transaction:
            try:
                self._db.execute('ROLLBACK')
            except sqlite3.Error:
                pass

    @staticmethod
    def _load(db):
        """Read and validate every row; any unexpected value fails closed."""
        manifest = {}
        for slot_id, revision, released, deadline in db.execute('SELECT * FROM manifest'):
            _require(_key(slot_id) and _key(revision) and _seconds(released) and _seconds(deadline)
                     and released <= deadline, 'Corrupt manifest row')
            manifest[slot_id] = (revision, released, deadline)
        attempts = []
        for slot_id, revision, started, finished, verified in db.execute(
                'SELECT * FROM attempts ORDER BY id, revision'):
            _require(_key(slot_id) and _key(revision) and _seconds(started), 'Corrupt attempt row')
            if finished is None or verified is None:
                _require(finished is None and verified is None, 'Corrupt attempt row')
            else:
                _require(_seconds(finished) and finished >= started and verified in (0, 1)
                         and type(verified) is int, 'Corrupt attempt row')
                verified = verified == 1
            attempts.append(dict(id=slot_id, revision=revision, started=started,
                                 finished=finished, verified=verified))
        return manifest, attempts

    @staticmethod
    def _slot(db, slot_id, revision):
        manifest, _ = SoakStore._load(db)
        _require(slot_id in manifest, 'Unknown slot')
        current, released, deadline = manifest[slot_id]
        _require(revision == current, 'Stale or unknown revision')
        return released, deadline

    def proofs(self):
        with self._tx() as db:
            manifest, attempts = self._load(db)
        return {a['id']: a['revision'] for a in attempts
                if a['verified'] is True and manifest.get(a['id'], (None,))[0] == a['revision']}

    def attempts(self):
        with self._tx() as db:
            return self._load(db)[1]

    def begin(self, slot_id, revision, *, now):
        _check_call(slot_id, revision, now)
        with self._tx(write=True) as db:
            released, deadline = self._slot(db, slot_id, revision)
            _require(released <= now < deadline, 'Outside the release window')
            if db.execute('SELECT 1 FROM attempts WHERE id=? AND revision=?', (slot_id, revision)).fetchone():
                return False
            db.execute('INSERT INTO attempts(id, revision, started) VALUES(?,?,?)', (slot_id, revision, now))
            return True

    def finish(self, slot_id, revision, *, now, verified):
        _check_call(slot_id, revision, now)
        _require(type(verified) is bool, 'verified must be a bool')
        with self._tx(write=True) as db:
            _, deadline = self._slot(db, slot_id, revision)
            row = db.execute('SELECT started, finished FROM attempts WHERE id=? AND revision=?',
                             (slot_id, revision)).fetchone()
            _require(row is not None, 'Attempt was never started')
            started, finished = row
            _require(finished is None, 'Attempt already finished')
            _require(started <= now < deadline, 'Finish outside [started, deadline)')
            cursor = db.execute('UPDATE attempts SET finished=?, verified=? WHERE id=? AND revision=? '
                                'AND finished IS NULL', (now, int(verified), slot_id, revision))
            _require(cursor.rowcount == 1, 'Attempt changed concurrently')
