"""Public SQLite manifest contract. No tasks or real clocks are needed."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Barrier
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from soak_store import SoakStore


def slot(name, revision="r1", released=0, deadline=10):
    return dict(id=name, revision=revision, released=released, deadline=deadline)


def attempt(name, started, finished=None, verified=None, revision="r1"):
    return dict(id=name, revision=revision, started=started, finished=finished, verified=verified)


class SoakStoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "manifest.sqlite"

    def store(self, *rows):
        return closing(SoakStore(self.path, list(rows)))

    def test_restart_cannot_make_unfinished_work_disappear(self):
        with self.store(slot("done"), slot("later", released=5)) as db:
            db.begin("done", "r1", now=0)
            db.finish("done", "r1", now=1, verified=True)
        with self.assertRaises(ValueError):
            SoakStore(self.path, [slot("done")]).close()

    def test_release_and_deadline_are_fixed_even_if_previous_proof_still_fits(self):
        with self.store(slot("a"), slot("b", released=5)) as db:
            db.begin("a", "r1", now=1)
            db.finish("a", "r1", now=2, verified=True)
        for rows in [(slot("a", deadline=11), slot("b", released=5)),
                     (slot("a"), slot("b", released=1))]:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                SoakStore(self.path, list(rows)).close()

    def test_old_manifest_cannot_reactivate_retired_proof(self):
        with self.store(slot("changed")) as first:
            first.begin("changed", "r1", now=1)
            first.finish("changed", "r1", now=2, verified=True)
        with self.store(slot("changed", "r2")) as current:
            self.assertEqual(current.proofs(), {})
            with self.assertRaises(ValueError):
                SoakStore(self.path, [slot("changed")]).close()
            self.assertEqual(current.proofs(), {})
            self.assertTrue(current.begin("changed", "r2", now=3))

    def test_reopen_preserves_all_outcomes_and_never_retries(self):
        rows = [slot("done"), slot("failed"), slot("interrupted")]
        with self.store(*rows) as db:
            self.assertEqual(db.attempts(), [])
            self.assertEqual(db.proofs(), {})
            for row in rows:
                self.assertIs(db.begin(row["id"], "r1", now=0), True)
            self.assertIsNone(db.finish("done", "r1", now=1, verified=True))
            db.finish("failed", "r1", now=2, verified=False)

        with self.store(*rows) as db:
            for row in rows:
                self.assertIs(db.begin(row["id"], "r1", now=3), False)
            for name, value in (("failed", True), ("done", False)):
                with self.assertRaises(ValueError):
                    db.finish(name, "r1", now=4, verified=value)
            self.assertEqual(db.proofs(), {"done": "r1"})
            audit = db.attempts()
            self.assertIsInstance(audit, list)
            self.assertCountEqual(audit, [attempt("done", 0, 1, True), attempt("failed", 0, 2, False),
                                          attempt("interrupted", 0)])
            for row in audit:
                self.assertIs(type(row["started"]), int)
                if row["finished"] is not None:
                    self.assertIs(type(row["finished"]), int)
                    self.assertIs(type(row["verified"]), bool)

    def test_reopen_refuses_missing_attempts_table_without_recreating_it(self):
        with self.store(slot("a")) as db:
            self.assertIs(db.begin("a", "r1", now=2), True)
        with closing(sqlite3.connect(self.path, isolation_level=None)) as external:
            external.execute("DROP TABLE attempts")

        with self.assertRaises(ValueError):
            SoakStore(self.path, [slot("a")]).close()
        with closing(sqlite3.connect(self.path)) as external:
            self.assertIsNone(external.execute("SELECT 1 FROM sqlite_master WHERE name='attempts'").fetchone())

    def test_reopen_refuses_unrelated_table_named_sqliteX(self):
        SoakStore(self.path, [slot("a")]).close()
        with closing(sqlite3.connect(self.path, isolation_level=None)) as external:
            external.execute("CREATE TABLE sqliteX (value TEXT)")

        with self.assertRaises(ValueError):
            SoakStore(self.path, [slot("a")]).close()

    def test_reopen_refuses_same_revision_release_after_recorded_start(self):
        with self.store(slot("a", released=0)) as db:
            self.assertIs(db.begin("a", "r1", now=2), True)

        with self.assertRaises(ValueError):
            SoakStore(self.path, [slot("a", released=8)]).close()
        with self.store(slot("a", released=0)) as db:
            self.assertEqual(db.attempts(), [attempt("a", 2)])
            self.assertIs(db.begin("a", "r1", now=3), False)

    def test_competing_connections_commit_one_start_before_close(self):
        gate = Barrier(2, timeout=10)

        def compete():
            # Open each SQLite connection on the thread that uses it.
            with self.store(slot("a")) as db:
                gate.wait()
                won = db.begin("a", "r1", now=2)
                gate.wait()
                return won

        with self.store(slot("a")) as observer, ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(compete) for _ in range(2)]
            results = [future.result(timeout=20) for future in futures]
            self.assertEqual(sum(result is True for result in results), 1)
            self.assertEqual(sum(result is False for result in results), 1)
            self.assertEqual(observer.attempts(), [attempt("a", 2)])
            self.assertEqual(observer.proofs(), {})

    def test_revision_change_invalidates_only_superseded_work_across_handles(self):
        revised = [slot("a", "r2"), slot("b", "r2"), slot("idle", "r2"), slot("keep")]
        with self.store(slot("a"), slot("b"), slot("idle"), slot("keep")) as old:
            for name in ("a", "b", "keep"):
                old.begin(name, "r1", now=1)
            for name in ("a", "keep"):
                old.finish(name, "r1", now=2, verified=True)
            with self.store(*revised) as current:
                for db in (old, current):
                    self.assertEqual(db.proofs(), {"keep": "r1"})
                    with self.assertRaises(ValueError):
                        db.begin("idle", "r1", now=3)
                    with self.assertRaises(ValueError):
                        db.finish("b", "r1", now=3, verified=True)
                self.assertIs(current.begin("a", "r2", now=4), True)
                current.finish("a", "r2", now=5, verified=True)
                self.assertEqual(old.proofs(), {"keep": "r1", "a": "r2"})

        with self.store(*revised) as db:
            self.assertEqual(db.proofs(), {"keep": "r1", "a": "r2"})
            self.assertCountEqual(db.attempts(), [
                attempt("a", 1, 2, True), attempt("b", 1), attempt("keep", 1, 2, True),
                attempt("a", 4, 5, True, "r2")])

    def test_release_inclusive_deadline_exclusive_and_no_partial_finish(self):
        with self.store(slot("a", released=3), slot("b")) as db:
            for now in (2, 10, 11):
                with self.assertRaises(ValueError):
                    db.begin("a", "r1", now=now)
            with self.assertRaises(ValueError):
                db.finish("a", "r1", now=3, verified=True)
            self.assertIs(db.begin("a", "r1", now=3), True)
            self.assertIs(db.begin("b", "r1", now=7), True)
            for now in (6, 10, 11):
                with self.assertRaises(ValueError):
                    db.finish("b", "r1", now=now, verified=True)
            self.assertEqual(db.proofs(), {})
            self.assertCountEqual(db.attempts(), [attempt("a", 3), attempt("b", 7)])
            db.finish("a", "r1", now=3, verified=True)
            db.finish("b", "r1", now=9, verified=True)
            self.assertEqual(db.proofs(), {"a": "r1", "b": "r1"})

    def test_reject_unknown_keys_and_sqlite_type_coercion(self):
        with self.store(slot("1", "1")) as db:
            bad_keys = (("unknown", "1"), ("1", "stale"), (1, "1"), ("1", 1), ("", "1"), ("1", ""))
            for key in bad_keys:
                with self.subTest(key=key), self.assertRaises(ValueError):
                    db.begin(*key, now=0)
            invalid = (True, False, -1, 1.0, "1", None)
            for now in invalid:
                with self.subTest(begin=now), self.assertRaises(ValueError):
                    db.begin("1", "1", now=now)
            self.assertEqual(db.attempts(), [])
            db.begin("1", "1", now=0)
            for key in bad_keys:
                with self.subTest(finish_key=key), self.assertRaises(ValueError):
                    db.finish(*key, now=1, verified=True)
            for now in invalid:
                with self.subTest(finish=now), self.assertRaises(ValueError):
                    db.finish("1", "1", now=now, verified=True)
            for value in (1, 0, "true", None, 1.0):
                with self.subTest(verified=value), self.assertRaises(ValueError):
                    db.finish("1", "1", now=1, verified=value)
            self.assertEqual(db.attempts(), [attempt("1", 0, revision="1")])
            self.assertEqual(db.proofs(), {})

    def test_manifest_matches_plan_schema_and_rejects_duplicate_ids(self):
        for schedule in (
            (slot("a"),), [None], [slot("a"), slot("a", "r2")],
            [dict(slot("a"), extra=True)], [{"id": "a", "revision": "r1", "released": 0}],
            [slot("")], [slot(" a")], [slot(1)], [slot("a", "")], [slot("a", None)],
            [slot("a", released=-1)], [slot("a", released=True)], [slot("a", deadline=2.0)],
            [slot("a", released=11)], [slot("a", deadline="10")],
        ):
            with self.subTest(schedule=schedule), self.assertRaises(ValueError):
                SoakStore(self.path, schedule).close()


if __name__ == "__main__":
    unittest.main()
