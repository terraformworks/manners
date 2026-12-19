from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from typing import Any, Literal

from .catalog import Directory, directory


class Conflict(ValueError):
    """Evidence or request identity must be reconciled before proceeding."""


@dataclass(frozen=True)
class View:
    """Principal and optional public destination supplied by the trusted host."""

    actor: str
    destination: str | None = None


@dataclass(frozen=True)
class Entry:
    id: str
    kind: Literal["working", "episodic", "semantic", "procedural"]
    subject: str
    field: str
    value: str
    source: str
    speaker: str
    space: str  # private principal or team
    start: int  # effective UTC seconds
    until: int | None = None
    replaces: str | None = None
    private: bool = False
    support: tuple[str, ...] = ()
    link: bool = False  # semantic edge whose value is the related subject ID

    @staticmethod
    def decode(payload: str) -> Entry:
        values = json.loads(payload)
        values["support"] = tuple(values["support"])
        return Entry(**values)


@dataclass(frozen=True)
class Correction:
    # All metadata must come from the authenticated turn, including the reply target.
    event: str
    actor: str
    subject: str
    field: str
    previous: str
    body: str
    voice: str = "typed"
    tainted: bool = False


SCHEMA = (
    """CREATE TABLE IF NOT EXISTS memory_coverage (
       box TEXT PRIMARY KEY, through_revision BIGINT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS memory_dependencies (
       box TEXT NOT NULL, root_id TEXT NOT NULL, required_id TEXT NOT NULL,
       PRIMARY KEY(box,root_id,required_id))""",
    """CREATE TABLE IF NOT EXISTS memory_routes (
       box TEXT NOT NULL, id TEXT NOT NULL, subject TEXT NOT NULL,
       revision BIGINT NOT NULL, queued BIGINT NOT NULL, header TEXT,
       PRIMARY KEY(box,id), UNIQUE(box,revision))""",
    "CREATE INDEX IF NOT EXISTS routes_subject ON memory_routes(box,subject,revision)",
    """CREATE INDEX IF NOT EXISTS routes_due ON memory_routes(box,queued)
       WHERE header IS NULL""",
    "CREATE TABLE IF NOT EXISTS memory_stops (box TEXT PRIMARY KEY)",
    """CREATE TABLE IF NOT EXISTS memory_learnings (
       box TEXT NOT NULL,id TEXT NOT NULL,team TEXT NOT NULL,payload TEXT NOT NULL,
       official INTEGER NOT NULL, PRIMARY KEY(box,id))""",
    """CREATE TABLE IF NOT EXISTS memory_publications (
       box TEXT NOT NULL,team TEXT NOT NULL,subject TEXT NOT NULL,field TEXT NOT NULL,
       digest TEXT NOT NULL, head TEXT NOT NULL,PRIMARY KEY(box,team,subject,field))""",
    """CREATE TABLE IF NOT EXISTS memory_approvals (
       box TEXT NOT NULL, slot TEXT NOT NULL, digest TEXT NOT NULL, approver TEXT NOT NULL,
       PRIMARY KEY(box,slot))""",
    """CREATE TABLE IF NOT EXISTS simulated_receipts (
       box TEXT NOT NULL, slot TEXT NOT NULL, payload TEXT NOT NULL, outcome TEXT NOT NULL,
       PRIMARY KEY(box,slot))""",
    """CREATE TABLE IF NOT EXISTS memory_blocks (
       box TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(box,source))""",
    "CREATE TABLE IF NOT EXISTS memory_boxes (box TEXT PRIMARY KEY, revision BIGINT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS memory_entries (
       box TEXT NOT NULL, id TEXT NOT NULL, revision BIGINT NOT NULL, payload TEXT NOT NULL,
       PRIMARY KEY(box,id), UNIQUE(box,revision))""",
    """CREATE TABLE IF NOT EXISTS memory_teams (
       box TEXT NOT NULL, team TEXT NOT NULL, head TEXT NOT NULL, members TEXT NOT NULL, generation BIGINT NOT NULL,
       PRIMARY KEY(box,team))""",
)


def encode(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class Storage:
    """One connection per worker. None selects a locally configured PostgreSQL fixture."""

    def __init__(self, box: str, path: str | None):
        if not box:
            raise ValueError("installation required")
        self.box = box
        self.pg = path is None
        self._db: Any
        if path is None:
            socket = os.environ.get("PGHOST", "")
            if os.environ.get("MEMORY_TEST_PG") != "1" or not os.path.isabs(socket):
                raise ValueError("PostgreSQL requires a local test fixture")
            import psycopg

            self._db = psycopg.connect(host=socket, dbname="postgres", autocommit=True)
        else:
            self._db = sqlite3.connect(path, isolation_level=None)
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=FULL")
        for ddl in SCHEMA:
            self._db.execute(ddl)
        # Serialize only initialization/backfill. Reopening a covered
        # installation should not acquire its writer lock.
        if not self._covered():
            self._sql("INSERT INTO memory_boxes VALUES (?,0) ON CONFLICT DO NOTHING")
            with self._transaction(write=True):
                pass

    def _covered(self) -> bool:
        return bool(
            self._sql("""SELECT 1 FROM memory_boxes b
              JOIN memory_coverage c ON b.box=c.box AND b.revision=c.through_revision
              WHERE b.box=? AND (b.revision=0 OR EXISTS
              (SELECT 1 FROM memory_routes r WHERE r.box=b.box AND r.revision=b.revision))""").fetchone()
        )

    def _rebuild(self) -> int:
        self._sql("DELETE FROM memory_dependencies WHERE box=?")
        self._sql("DELETE FROM memory_routes WHERE box=?")
        revision = 0
        for n, entry in self._history():
            if n != revision + 1:
                raise Conflict("non-contiguous authoritative history")
            self._locate(entry, n)
            revision = n
        self._sql(
            """INSERT INTO memory_coverage VALUES (?,?)
               ON CONFLICT(box) DO UPDATE SET through_revision=excluded.through_revision""",
            revision,
        )
        if not self._covered():
            raise Conflict("index and record revisions disagree")
        return revision

    def rebuild_index(self) -> int:
        """Explicit single-box rebuild for the offline pilot. Includes the compact headers."""
        with self._transaction(write=True):
            count = self._rebuild()
            self._compact()
            return count

    def close(self) -> None:
        self._db.close()

    def _execute(self, query: str, *params: Any) -> Any:
        return self._db.execute(query.replace("?", "%s") if self.pg else query, params)

    def _sql(self, query: str, *params: Any) -> Any:
        return self._execute(query, self.box, *params)

    @contextmanager
    def _transaction(self, write: bool = False) -> Iterator[None]:
        # One writer per box. A read sees one snapshot including current grants.
        if self.pg:
            begin = (
                "BEGIN" if write else "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
            )
        else:
            begin = "BEGIN IMMEDIATE" if write else "BEGIN"
        self._db.execute(begin)
        try:
            if write and self.pg:
                self._sql("SELECT revision FROM memory_boxes WHERE box=? FOR UPDATE")
            self._indexed = self._covered()
            if write and not self._indexed:
                self._rebuild()
                self._indexed = True
            yield
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise

    def set_team(self, team: str, head: str, members: list[str]) -> None:
        if not team or not head:
            raise ValueError("team and head required")
        with self._transaction(write=True):
            self._sql(
                """INSERT INTO memory_teams VALUES (?,?,?,?,1)
                      ON CONFLICT(box,team) DO UPDATE SET head=excluded.head,
                      members=excluded.members,generation=memory_teams.generation+1""",
                team,
                head,
                encode(sorted(set(members))),
            )

    def _teams(self) -> dict[str, tuple[str, set[str]]]:
        return {
            t: (h, set(json.loads(raw)) | {h})
            for t, h, raw in self._sql(
                "SELECT team,head,members FROM memory_teams WHERE box=?"
            )
        }

    def withdraw(self, source: str) -> None:
        """Deny a source and its descendants on every read, including historical reads."""
        with self._transaction(write=True):
            self._sql(
                "INSERT INTO memory_blocks VALUES (?,?) ON CONFLICT DO NOTHING", source
            )

    def _history(
        self, subject: str | None = None, entry_id: str | None = None
    ) -> list[tuple[int, Entry]]:
        if self._indexed and (subject is not None or entry_id is not None):
            selector = "subject" if entry_id is None else "id"
            # The dependencies include both source ancestors and the successors
            # that could retire them. UNION deduplicates converging evidence.
            rows = self._sql(
                f"""WITH RECURSIVE needed(box,id) AS (
                       SELECT box,id FROM memory_routes WHERE box=? AND {selector}=?
                       UNION
                       SELECT d.box,d.required_id FROM memory_dependencies d
                       JOIN needed n ON d.box=n.box AND d.root_id=n.id
                   )
                   SELECT e.revision,e.payload FROM needed n
                   JOIN memory_entries e ON e.box=n.box AND e.id=n.id
                   ORDER BY e.revision""",
                subject if entry_id is None else entry_id,
            )
            return [(n, Entry.decode(raw)) for n, raw in rows]
        return [
            (n, Entry.decode(raw))
            for n, raw in self._sql(
                "SELECT revision,payload FROM memory_entries WHERE box=? ORDER BY revision"
            )
        ]

    def correct(self, command: Correction, *, owner: str, at: int) -> int | None:
        """Conservative direct-chat grammar. None requires clarification, never a write."""
        c = command
        if c.voice != "typed" or c.tainted or c.actor != owner or not c.previous:
            return None
        match = re.fullmatch(r"([\w-]+) ([\w-]+) is ([A-Z0-9][A-Z0-9_-]{0,31})", c.body)
        if not match or match.groups()[:2] != (c.subject, c.field):
            return None
        with self._transaction(write=True):
            e = Entry(
                c.event,
                "semantic",
                c.subject,
                c.field,
                match[3],
                c.event,
                c.actor,
                owner,
                at,
                replaces=c.previous,
                private=True,
            )
            visible = self._visible(View(owner), at, subject=c.subject)
            if c.event not in visible and c.previous not in visible:
                return None
            return self._insert(e)

    def record(self, item: Entry, *, major: bool = False) -> int:
        """Trusted ingestion only. Model proposals cannot call this method."""
        with self._transaction(write=True):
            return self._insert(item, major=major)

    def record_batch(self, items: list[Entry], *, major: bool = False) -> list[int]:
        """Commit a trusted batch, parents first. Roll back on any rejected item."""
        with self._transaction(write=True):
            revisions = [self._insert(x, major=major) for x in items]
            if major:
                for subject in sorted({x.subject for x in items}):
                    self._compact(subject=subject, batch_size=32)
            return revisions

    def episodes(
        self, view: View, *, at: int, subject: str | None = None
    ) -> list[Entry]:
        """Eligible narrative pool for offline retrieval comparisons."""
        with self._transaction():
            return [
                e
                for e in self._visible(view, at, subject=subject).values()
                if e.kind == "episodic" and (subject is None or e.subject == subject)
            ]

    def _locate(self, item: Entry, revision: int) -> None:
        self._sql(
            """INSERT INTO memory_routes(box,id,subject,revision,queued)
                 VALUES (?,?,?,?,?)""",
            item.id,
            item.subject,
            revision,
            int(time.time()),
        )

        links = {(item.id, parent) for parent in item.support}
        if item.replaces:
            links.add((item.replaces, item.id))
        for child, parent in links:
            self._sql(
                "INSERT INTO memory_dependencies VALUES (?,?,?) ON CONFLICT DO NOTHING",
                child,
                parent,
            )

    def _project(self, entry_id: str, payload: str) -> None:
        header = json.loads(payload)
        header["value"] = ""
        header["speaker"] = ""
        self._execute(
            "UPDATE memory_routes SET header=? WHERE box=? AND id=? AND header IS NULL",
            encode(header),
            self.box,
            entry_id,
        )

    def _compact(
        self,
        *,
        subject: str | None = None,
        window: tuple[int, int] | None = None,
        batch_size: int | None = None,
    ) -> int:
        # Under the same writer lock as capture. No external calls or stored
        # visibility decisions. Each row has its own complete-or-pending marker.
        query = """SELECT r.id,e.payload FROM memory_routes r JOIN memory_entries e
                 ON (e.box,e.id)=(r.box,r.id) WHERE r.box=? AND r.header IS NULL"""
        params: list[Any] = []
        if subject is not None:
            query += " AND r.subject=?"
            params.append(subject)
        if window is not None:
            query += " AND (r.queued<=? OR r.queued>?)"
            params.extend(window)
        if batch_size is not None:
            query += " ORDER BY r.revision LIMIT ?"
            params.append(batch_size)
        rows = self._sql(query, *params).fetchall()
        for entry_id, payload in rows:
            self._project(entry_id, payload)
        return len(rows)

    def refresh_index(
        self,
        *,
        now: int | None = None,
        interval: int = 7200,
        force: bool = False,
        batch_size: int = 256,
    ) -> int:
        """Trusted maintenance tick. The host clock is separate from effective time."""
        if interval < 1 or batch_size < 1:
            raise ValueError("positive interval and batch size required")
        clock = int(time.time()) if now is None else now
        with self._transaction(write=True):
            return self._compact(
                window=None if force else (clock - interval, clock),
                batch_size=batch_size,
            )

    def _headers(self) -> list[tuple[int, Entry]]:
        rows = self._sql(
            """SELECT revision,header FROM memory_routes
                   WHERE box=? AND header IS NOT NULL
                   UNION ALL
                   SELECT r.revision,e.payload FROM memory_routes r JOIN memory_entries e
                   ON (r.box,r.id)=(e.box,e.id) WHERE r.box=? AND r.header IS NULL
                   ORDER BY revision""",
            self.box,
        )
        return [(rev, Entry.decode(body)) for rev, body in rows]

    def _insert(self, item: Entry, *, major: bool = False) -> int:
        """Trusted ingestion of a single verified assertion."""
        if not all(
            (
                item.id,
                item.subject,
                item.field,
                item.value,
                item.source,
                item.speaker,
                item.space,
            )
        ):
            raise ValueError("incomplete record")
        if item.kind not in ("working", "semantic", "procedural", "episodic") or (
            item.link and item.kind != "semantic"
        ):
            raise ValueError("invalid memory kind or edge")
        if item.until is not None and item.until <= item.start:
            raise ValueError("empty interval")
        body = encode(asdict(item))
        old = self._sql(
            "SELECT revision,payload FROM memory_entries WHERE box=? AND id=?", item.id
        ).fetchone()
        if old:
            if old[1] != body:
                raise Conflict("same event id, different evidence")
            if major:
                self._project(item.id, body)
            return int(old[0])
        if self._sql(
            "SELECT 1 FROM memory_blocks WHERE box=? AND source=?", item.source
        ).fetchone():
            raise Conflict("source withdrawn")
        if item.support:
            # Only durable, currently eligible evidence can be a parent. Include
            # the full lineage, so even a late worker can't recreate revoked text.
            history = {
                x.id: x
                for parent in set(item.support)
                for _, x in self._history(entry_id=parent)
            }
            blocked = {
                r[0] for r in self._sql("SELECT source FROM memory_blocks WHERE box=?")
            }
            retired = {x.replaces for x in history.values() if x.start <= item.start}
            todo = list(item.support)
            visited = set()
            while todo:
                parent_id = todo.pop()
                if parent_id in visited:
                    continue
                parent = history.get(parent_id)
                if (
                    parent is None
                    or parent.source in blocked
                    or parent_id in retired
                    or parent.start > item.start
                    or (parent.until is not None and item.start >= parent.until)
                ):
                    raise Conflict("stale dependency")
                visited.add(parent_id)
                todo.extend(parent.support)
        if item.replaces:
            prior_items = {e.id: e for _, e in self._history(entry_id=item.replaces)}
            if item.replaces not in prior_items:
                raise Conflict("missing predecessor")
            p = prior_items[item.replaces]
            if (item.subject, item.field, item.kind) != (p.subject, p.field, p.kind):
                raise Conflict("wrong target")
            if item.start < p.start or any(
                e.replaces == p.id for e in prior_items.values()
            ):
                raise Conflict("stale or out-of-order replacement")
        rev = self._sql(
            "UPDATE memory_boxes SET revision=revision+1 WHERE box=? RETURNING revision"
        ).fetchone()[0]
        self._sql("INSERT INTO memory_entries VALUES (?,?,?,?)", item.id, rev, body)
        self._locate(item, rev)
        self._execute(
            "UPDATE memory_coverage SET through_revision=? WHERE box=?", rev, self.box
        )
        if major or item.replaces or item.kind in ("working", "procedural"):
            self._project(item.id, body)
        return int(rev)

    def _visible(
        self,
        view: View,
        at: int,
        known: int | None = None,
        *,
        headers: bool = False,
        entry_id: str | None = None,
        subject: str | None = None,
    ) -> dict[str, Entry]:
        teams = self._teams()
        blocked = {
            row[0] for row in self._sql("SELECT source FROM memory_blocks WHERE box=?")
        }
        items = [
            e
            for n, e in (
                self._headers()
                if headers and self._indexed
                else self._history(subject, entry_id)
            )
            if (known is None or n <= known) and e.start <= at
        ]
        # Replacement retires a predecessor even when the new value is inaccessible,
        # expired, or later withdrawn. An exception is a separately scoped record.
        retired = {x.replaces for x in items if x.replaces}

        def allowed(x: Entry) -> bool:
            if x.private:
                return x.space == view.actor and view.destination is None
            return (
                x.space in teams
                and view.actor in teams[x.space][1]
                and view.destination in (None, x.space)
            )

        valid: dict[str, Entry] = {}
        for x in items:
            if x.id in retired or x.source in blocked or not allowed(x):
                continue
            if x.until is not None and at >= x.until:
                continue
            if all(dep in valid for dep in x.support):
                # Predecessor IDs can name a private or otherwise hidden assertion.
                # They are control metadata, never input to a caller or model.
                valid[x.id] = replace(x, replaces=None) if x.replaces else x
        if subject is not None:
            return {i: e for i, e in valid.items() if e.subject == subject}
        return valid

    def evidence(self, view: View, entry_id: str, *, at: int) -> tuple[Entry, ...]:
        """Reopen one reference and all currently eligible inputs, in commit order."""
        with self._transaction():
            visible = self._visible(view, at, entry_id=entry_id)
            if entry_id not in visible:
                return ()
            needed = set()
            todo = [entry_id]
            while todo:
                key = todo.pop()
                if key not in needed:
                    needed.add(key)
                    todo.extend(visible[key].support)
            return tuple(e for k, e in visible.items() if k in needed)

    def index(
        self,
        view: View,
        *,
        at: int,
        focus: str | None = None,
        limit: int = 12,
        offset: int = 0,
    ) -> Directory:
        """Read current topic handles. Resolve the selected subject afresh on use."""
        with self._transaction():
            return directory(
                self._visible(view, at, headers=True).values(), focus, limit, offset
            )

    def resolve(
        self, view: View, subject: str, field: str, *, at: int, known: int | None = None
    ) -> Entry | None:
        with self._transaction():
            hits = [
                x
                for x in self._visible(view, at, known, subject=subject).values()
                if (x.subject, x.field) == (subject, field)
            ]
            if len(hits) > 1:
                raise Conflict("ambiguous evidence")
            return hits[0] if hits else None
