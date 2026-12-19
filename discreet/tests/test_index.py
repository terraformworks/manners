import os
import tempfile
import unittest
from dataclasses import replace
from uuid import uuid4

from discreet import Entry, Memory, View


class IndexTests(unittest.TestCase):
    postgres = False

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.box = uuid4().hex
        self.path = None if self.postgres else self.temp.name + "/test.db"
        self.m = self.open()
        self.m.set_team("sales", "lead", ["rep"])
        self.reader = View("rep", "sales")
        self.e = Entry(
            "one",
            "episodic",
            "case",
            "note",
            "do not copy text",
            "mail",
            "lead",
            "sales",
            1,
        )

    def open(self):
        db = Memory(self.box, self.path)
        self.addCleanup(db.close)
        return db

    def test_directory_is_scoped_before_sorting_and_limiting(self):
        self.assertEqual(self.m.index(self.reader, at=5).topics, ())
        self.m.record(self.e)
        self.m.record(
            replace(self.e, id="second", field="balance", kind="semantic", start=2)
        )
        page = self.m.index(self.reader, at=5, limit=1)
        self.assertFalse(page.more)
        self.assertEqual(page.topics[0].subject, "case")
        self.assertEqual(page.topics[0].fields, ("balance", "note"))
        self.assertEqual(page.topics[0].kinds, ("episodic", "semantic"))
        self.assertNotIn(self.e.value, repr(page))
        self.m.record(
            replace(
                self.e,
                id="personal",
                subject="hidden",
                space="rep",
                private=True,
                start=3,
            )
        )
        self.assertEqual(self.m.index(self.reader, at=5, limit=1), page)
        self.assertTrue(self.m.index(View("rep"), at=5, limit=1).more)
        self.assertEqual(self.open().index(self.reader, at=5), page)
        self.assertEqual(self.m.index(View("stranger"), at=5).topics, ())
        with self.assertRaises(ValueError):
            self.m.index(self.reader, at=5, limit=0)

    def test_due_refresh_only_processes_dirty_entries_and_survives_restart(self):
        from unittest.mock import patch

        with patch("time.time", return_value=100):
            self.m.record(self.e)
            self.m.record(replace(self.e, id="else", subject="other"))
        before = self.m.index(self.reader, at=5)
        self.assertEqual(self.open().refresh_index(now=7299), 0)
        self.assertEqual(self.open().refresh_index(now=7300), 2)
        self.assertEqual(self.m.index(self.reader, at=5), before)
        self.assertEqual(self.m.refresh_index(now=7500), 0)
        with patch("time.time", return_value=8000):
            self.m.record(replace(self.e, id="next", field="outcome"))
            self.m.record(replace(self.e, id="new", subject="other", field="new"))
            self.m.record_batch([replace(self.e, id="major", field="done")], major=True)
        self.assertEqual(self.m.refresh_index(now=8100, force=True), 1)
        self.assertEqual(
            self.m.index(self.reader, at=5, focus="case").topics[0].fields,
            ("done", "note", "outcome"),
        )

    def test_cached_and_unbuilt_headers_have_the_same_visibility(self):
        m = self.m
        m.record(self.e)
        m.record(
            replace(
                self.e,
                id="derived",
                subject="summary",
                source="digest",
                support=("one",),
            )
        )
        m.refresh_index(force=True)
        m.record(
            replace(
                self.e,
                id="different",
                subject="current",
                source="other",
                start=2,
                until=7,
            )
        )
        m.record(
            replace(
                self.e,
                id="replace",
                start=6,
                replaces="one",
                private=True,
                space="lead",
                source="chat",
            )
        )
        self.assertEqual(m.refresh_index(force=True), 1)
        self.assertEqual(len(m.index(self.reader, at=5).topics), 3)
        self.assertEqual(
            [t.subject for t in m.index(self.reader, at=6).topics], ["current"]
        )
        self.assertFalse(m.index(self.reader, at=7).topics)
        m.withdraw("chat")
        self.assertFalse(m.index(self.reader, at=7).topics)
        m.withdraw("mail")
        self.assertEqual(
            [t.subject for t in m.index(self.reader, at=5).topics], ["current"]
        )
        m.set_team("sales", "lead", [])
        self.assertFalse(m.index(self.reader, at=5).topics)

    def test_rollback_leaves_no_pointers(self):
        with self.assertRaises(ValueError):
            self.m.record_batch(
                [self.e, replace(self.e, id="two", value="")], major=True
            )
        self.assertEqual(self.m.refresh_index(force=True), 0)
        self.assertFalse(self.open().index(self.reader, at=3).topics)

    def test_subject_reads_use_only_needed_evidence_and_cross_topic_ancestors(self):
        from unittest.mock import patch

        m = self.m
        parent = replace(self.e, id="proof", subject="source", source="document")
        summary = replace(
            self.e, id="brief", subject="review", source="digest", support=("proof",)
        )
        note = replace(
            self.e, id="ticket", subject="job", source="log", support=("brief",)
        )
        m.record_batch(
            [parent, summary, note]
            + [replace(self.e, id=f"n{i}", subject=f"unrelated{i}") for i in range(100)]
        )
        with patch.object(Entry, "decode", wraps=Entry.decode) as decode:
            observed = m.recall(self.reader, "job", "summary", at=2, required=["note"])
            self.assertEqual(observed.evidence, (note,))
            self.assertLessEqual(decode.call_count, 4)
        r = m.record(
            replace(
                parent,
                id="changed",
                start=3,
                space="lead",
                private=True,
                replaces="proof",
            )
        )
        self.assertIsNone(m.resolve(self.reader, "job", "note", at=4))
        self.assertEqual(m.resolve(self.reader, "job", "note", at=4, known=r - 1), note)
        self.assertFalse(
            m.recall(self.reader, "job", "summary", at=4, required=["note"]).complete
        )
        m.withdraw("document")
        self.assertIsNone(m.resolve(self.reader, "job", "note", at=2, known=r - 1))

    def test_many_links_and_unique_path_have_different_semantics(self):
        from discreet import Conflict

        x = replace(self.e, kind="semantic", field="needs", value="ratios", link=True)
        self.m.record_batch(
            [
                x,
                replace(x, id="b", value="fractions", until=4),
                replace(x, id="private", space="lead", value="private", private=True),
            ]
        )
        self.assertEqual(
            [e.value for e in self.m.related(self.reader, "case", "needs", at=3)],
            ["fractions", "ratios"],
        )
        self.assertEqual(
            [e.value for e in self.m.related(self.reader, "case", "needs", at=4)],
            ["ratios"],
        )
        with self.assertRaises(Conflict):
            self.m.recall(
                self.reader, "case", "?", via=("needs",), required=["note"], at=2
            )

    def test_rebuild_after_opening_a_legacy_store(self):
        import json
        import sqlite3
        from dataclasses import asdict

        legacy = uuid4().hex
        raw = json.dumps(asdict(self.e))
        if self.postgres:
            import psycopg

            path = None
            with psycopg.connect(dbname="postgres") as conn:
                conn.execute("INSERT INTO memory_boxes VALUES(%s,1)", (legacy,))
                conn.execute(
                    "INSERT INTO memory_entries VALUES(%s,%s,1,%s)",
                    (legacy, self.e.id, raw),
                )
        else:
            path = self.temp.name + "/legacy.db"
            with sqlite3.connect(path) as sqlite:
                sqlite.execute(
                    "CREATE TABLE memory_entries(box TEXT, id TEXT, revision BIGINT, payload TEXT, PRIMARY KEY(box,id), UNIQUE(box,revision))"
                )
                sqlite.execute(
                    "INSERT INTO memory_entries VALUES(?,?,?,?)",
                    (legacy, self.e.id, 1, raw),
                )
                sqlite.execute(
                    "CREATE TABLE memory_boxes(box TEXT PRIMARY KEY, revision BIGINT)"
                )
                sqlite.execute("INSERT INTO memory_boxes VALUES(?,1)", (legacy,))
            sqlite.close()
        old = Memory(legacy, path)
        self.addCleanup(old.close)
        old.set_team("sales", "lead", ["rep"])
        self.assertEqual(old.index(self.reader, at=2).topics[0].subject, "case")
        self.assertEqual(old.resolve(self.reader, "case", "note", at=2), self.e)
        self.assertEqual(old.refresh_index(force=True), 1)
        other = Memory("empty", path)
        self.addCleanup(other.close)
        self.assertEqual(other.index(self.reader, at=2).topics, ())

    def test_walk_evidence_and_deny_stale_handle(self):
        m = self.m
        m.record_batch(
            [
                self.e,
                replace(
                    self.e,
                    id="proof",
                    field="measurement",
                    subject="inspection",
                    source="lab",
                ),
                replace(
                    self.e,
                    id="note",
                    subject="case",
                    field="note2",
                    source="summary",
                    support=("one", "proof"),
                ),
                replace(
                    self.e,
                    id="last",
                    subject="job",
                    field="report",
                    source="draft",
                    support=("note", "one"),
                ),
            ]
        )
        item = m.resolve(self.reader, "job", "report", at=2)
        self.assertEqual(
            [e.id for e in m.evidence(self.reader, item.id, at=2)],
            ["one", "proof", "note", "last"],
        )
        m.withdraw("lab")
        self.assertEqual(m.evidence(self.reader, item.id, at=2), ())
        self.assertEqual(m.evidence(self.reader, "absent", at=2), ())
        self.assertEqual(self.m.index(self.reader, at=5).topics[0].fields, ("note",))

    def test_major_flush_works_on_duplicate_and_refresh_is_bounded(self):
        m = self.m
        m.record(self.e)
        m.record(self.e, major=True)
        self.assertEqual(m.refresh_index(force=True), 0)
        m.record_batch(
            [replace(self.e, id=str(i), subject=f"case{i}") for i in range(6)]
        )
        self.assertEqual(m.refresh_index(force=True, batch_size=4), 4)
        self.assertEqual(m.refresh_index(force=True, batch_size=4), 2)
        self.assertEqual(m.refresh_index(force=True, batch_size=4), 0)
        with self.assertRaises(ValueError):
            m.refresh_index(interval=0)
        with self.assertRaises(ValueError):
            m.refresh_index(batch_size=-1)

    def test_department_learnings_are_never_in_the_entry_directory(self):
        m = self.m
        m.learn(replace(self.e, speaker="rep", kind="semantic"))
        self.assertFalse(m.index(self.reader, at=2).topics)
        self.assertFalse(m.index(View("lead"), at=2).topics)
        self.assertEqual(
            m.knowledge(View("lead"), "sales", "case", "note", at=2).status, "claim"
        )

    def test_refresh_worker_releases_write_lock_between_ticks(self):
        from discreet.maintenance import maintain

        waits = []
        self.m.record(self.e)

        def wait(seconds):
            waits.append(seconds)
            self.assertEqual(self.open().refresh_index(force=True), 0)
            if len(waits) == 2:
                return True
            self.open().record(replace(self.e, id="b", field="note2"))
            return False

        self.assertEqual(maintain(self.m, wait), 2)
        self.assertEqual(waits, [7200, 7200])

    def test_public_update_does_not_expose_a_private_predecessor(self):
        m = self.m
        private = replace(
            self.e, id="undisclosed", space="lead", private=True, source="direct"
        )
        update = replace(self.e, id="released", start=2, replaces="undisclosed")
        m.record_batch([private, update])
        self.assertIsNone(m.resolve(self.reader, "case", "note", at=2).replaces)
        self.assertNotIn("undisclosed", repr(m.evidence(self.reader, update.id, at=2)))
        self.assertNotIn(
            "undisclosed",
            repr(m.recall(self.reader, "case", "x", at=2, required=["note"])),
        )

    def test_many_legacy_items_can_reopen_across_topics(self):
        m = self.m
        m.record_batch(
            [self.e, replace(self.e, id="result", subject="other", support=("one",))]
        )
        # Reproduce the v0.1 data layout before locators are backfilled.
        with m._transaction(write=True):
            m._sql("DELETE FROM memory_routes WHERE box=?")
            m._sql("DELETE FROM memory_dependencies WHERE box=?")
        reopened = self.open()
        self.assertEqual(len(reopened.evidence(self.reader, "result", at=3)), 2)
        self.assertEqual(reopened.refresh_index(force=True), 2)
        self.assertEqual(self.open().refresh_index(force=True), 0)

    def test_procedure_updates_immediately_and_retry_preserves_scope(self):
        m = self.m
        item = replace(self.e, kind="procedural", subject="*", field="format")
        m.record(item)
        self.assertEqual(m.refresh_index(force=True), 0)
        m.record(replace(item, id="new", value="new", start=5, replaces=item.id))
        self.assertEqual(
            m.procedure(self.reader, "job", "format", at=4).value, item.value
        )
        self.assertEqual(m.procedure(self.reader, "job", "format", at=5).value, "new")

    def test_refresh_and_withdrawal_serialize(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        barrier = Barrier(2, timeout=10)
        self.m.record(self.e)

        def worker(refresh):
            db = Memory(self.box, self.path)
            try:
                barrier.wait()
                if refresh:
                    db.refresh_index(force=True)
                else:
                    db.withdraw(self.e.source)
            finally:
                db.close()

        with ThreadPoolExecutor(2) as pool:
            list(pool.map(worker, [True, False]))
        self.assertFalse(self.open().index(self.reader, at=2).topics)
        self.assertIsNone(self.m.resolve(self.reader, "case", "note", at=2))

    def test_writes_and_draft_validation_avoid_unrelated_payloads(self):
        from unittest.mock import patch

        from discreet import Correction

        m = self.m
        m.record_batch([replace(self.e, subject=str(i), id=str(i)) for i in range(120)])
        item = replace(
            self.e, kind="semantic", subject="ticket", field="status", support=("2",)
        )
        with patch.object(Entry, "decode", wraps=Entry.decode) as decode:
            m.record(item)
            d = m.prepare(
                self.reader, "local", "notice", [("ticket", "status")], at=3, expires=12
            )
            m.approve(d, actor="lead", at=4)
            m.correct(
                Correction(
                    "new", "lead", "ticket", "status", "one", "ticket status is C"
                ),
                owner="lead",
                at=5,
            )
            self.assertEqual(m.dispatch(d, at=6), "hold")
            self.assertLess(decode.call_count, 25)

    def test_private_absent_and_visible_directory_pages(self):
        m = self.m
        m.record_batch(
            [replace(self.e, id=f"x{i}", subject=f"topic{i}") for i in range(4)]
        )
        view = View("rep")
        one = m.index(view, at=1, limit=2)
        two = m.index(view, at=1, limit=2, offset=2)
        self.assertTrue(one.more)
        self.assertFalse(two.more)
        self.assertEqual(one.topics + two.topics, m.index(view, at=1).topics)
        with self.assertRaises(ValueError):
            m.index(view, at=1, offset=-1)
        self.assertTrue(
            m.index(view, at=1, limit=1, focus="topic3").topics[0].subject == "topic3"
        )

    def test_rebuild_after_stale_routes_is_box_local(self):
        m = self.m
        m.record(self.e)
        m.record(replace(self.e, id="two", subject="dependent", support=("one",)))
        m.record(
            replace(
                self.e, id="three", private=True, space="lead", start=2, replaces="one"
            )
        )
        expected = m.index(self.reader, at=1)
        with m._transaction(write=True):
            m._sql("DELETE FROM memory_dependencies WHERE box=?")
        self.assertEqual(m.rebuild_index(), 3)
        self.assertEqual(m.index(self.reader, at=1), expected)
        self.assertFalse(m.index(self.reader, at=2).topics)
        self.assertIsNone(m.resolve(self.reader, "dependent", "note", at=2))
        self.assertEqual(m.refresh_index(force=True), 0)

    def test_legacy_writer_cannot_resurrect_a_replaced_value(self):
        import json
        from dataclasses import asdict

        old = self.m
        old.record(self.e, major=True)
        new = replace(
            self.e, id="update", private=True, space="lead", start=3, replaces="one"
        )
        # Simulate another pilot binary committing without index support.
        with old._transaction(write=True):
            old._sql("UPDATE memory_boxes SET revision=2 WHERE box=?")
            old._sql(
                "INSERT INTO memory_entries VALUES (?,?,?,?)",
                new.id,
                2,
                json.dumps(asdict(new)),
            )
        self.assertFalse(old.index(self.reader, at=3).topics)
        self.assertIsNone(old.resolve(self.reader, "case", "note", at=3))
        old.record(replace(self.e, id="later", subject="later"))
        self.assertIsNone(old.resolve(self.reader, "case", "note", at=3))
        self.assertEqual(
            self.open().resolve(View("lead"), "case", "note", at=3).id, "update"
        )

    def test_hidden_rows_cannot_change_a_public_topic_or_sort_order(self):
        m = self.m
        m.record(self.e)
        page = m.index(self.reader, at=8)
        hidden = replace(
            self.e,
            id="h",
            field="other",
            kind="working",
            space="lead",
            private=True,
            source="direct",
            start=3,
        )
        summary = replace(
            self.e,
            id="derived",
            subject="separate",
            source="summary",
            support=("h",),
            start=4,
        )
        m.record_batch([hidden, summary])
        for _ in range(2):
            self.assertEqual(m.index(self.reader, at=8), page)
            self.assertEqual(m.index(View("lead", "sales"), at=8), page)
            self.assertEqual(m.evidence(self.reader, "derived", at=8), ())
            self.assertEqual(len(m.index(View("lead"), at=8).topics), 2)
            m.refresh_index(force=True)

    def test_fail_a_rebuild_without_publishing_a_partial_index(self):
        from unittest.mock import patch

        m = self.m
        m.record_batch([self.e, replace(self.e, id="x", subject="day")], major=True)
        page = m.index(self.reader, at=3)
        with (
            patch.object(m, "_compact", side_effect=RuntimeError("interrupted")),
            self.assertRaises(RuntimeError),
        ):
            m.rebuild_index()
        self.assertEqual(self.open().index(self.reader, at=3), page)
        self.assertEqual(m.refresh_index(force=True), 0)

    def test_index_matches_the_scan_for_mixed_times_and_scopes(self):
        import random

        from discreet.catalog import directory

        r = random.Random(1234)
        m = self.m
        for i in range(45):
            private = i % 4 == 0
            e = replace(
                self.e,
                id=str(i),
                subject=f"file{i % 6}",
                space="lead" if private else "sales",
                private=private,
                source=f"input{i % 10}",
                start=i,
                until=i + 10 if i % 3 else None,
            )
            m.record(e)
        m.refresh_index(force=True, batch_size=18)
        for i in range(5):
            m.withdraw(f"input{i}")
            for _ in range(6):
                at = r.randrange(50)
                view = r.choice([View("lead"), self.reader, View("hidden")])
                with m._transaction():
                    expected = directory(m._visible(view, at).values(), None, 5, 0)
                self.assertEqual(m.index(view, at=at, limit=5), expected)
                for t in expected.topics:
                    self.assertEqual(
                        m.episodes(view, at=at, subject=t.subject),
                        [e for e in m.episodes(view, at=at) if e.subject == t.subject],
                    )

    def test_correction_does_not_flush_the_bulk_import(self):
        m = self.m
        m.record_batch([replace(self.e, id=f"log{i}") for i in range(1000)])
        m.record(replace(self.e, id="amend", replaces="log0", start=2))
        self.assertEqual(m.refresh_index(force=True, batch_size=1001), 1000)
        self.assertEqual(len(m.episodes(self.reader, at=2)), 1000)

    def test_clock_rollback_and_hidden_relationships(self):
        from unittest.mock import patch

        m = self.m
        with patch("time.time", return_value=10_000):
            m.record_batch(
                [
                    self.e,
                    replace(
                        self.e,
                        id="edge",
                        kind="semantic",
                        field="needs",
                        link=True,
                        value="math",
                    ),
                    replace(
                        self.e,
                        id="h",
                        kind="semantic",
                        field="personal",
                        link=True,
                        value="private",
                        private=True,
                        space="lead",
                    ),
                ]
            )
        topic = m.index(self.reader, at=3).topics[0]
        self.assertEqual(m.refresh_index(now=1000), 3)
        self.assertEqual(topic.relations, ("needs",))
        self.assertEqual(m.index(self.reader, at=3).topics[0], topic)


@unittest.skipUnless(os.getenv("MEMORY_TEST_PG") == "1", "isolated PostgreSQL opt-in")
class PostgresIndexTests(IndexTests):
    postgres = True
