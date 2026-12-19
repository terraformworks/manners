"""Pure unit tests for linux/soak_plan.py (stdlib only, no I/O)."""
import copy, pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from soak_plan import plan

KEYS = {"status", "ready", "missing", "wake"}


def item(slot_id, rev="r1", released=100, deadline=200):
    return {"id": slot_id, "revision": rev, "released": released, "deadline": deadline}


class SoakPlanTests(unittest.TestCase):
    def _assert_non_ready(self, res, status, missing, released):
        self.assertEqual(set(res), KEYS)
        self.assertEqual(res["status"], status)
        self.assertEqual(res["missing"], missing)
        self.assertIn(res["ready"], ([], released))
        self.assertIsNone(res["wake"])

    def test_ready_sorting_revisions_and_no_mutation(self):
        sched = [
            item("z", "r1", 150, 300),
            item("a", "r1", 100, 200),
            item("m", "r2", 90, 200),
            item("b", "r1", 50, 80),  # proved past deadline must not trigger late
        ]
        proofs = {"b": "r1", "m": "r1"}  # m has stale revision -> missing
        sched_snap, proofs_snap = copy.deepcopy(sched), copy.deepcopy(proofs)
        res = plan(sched, proofs, now=100, lease_until=180)
        self.assertEqual(res, {"status": "ready", "ready": ["a", "m"], "missing": ["a", "m", "z"], "wake": None})
        self.assertEqual(sched, sched_snap)
        self.assertEqual(proofs, proofs_snap)

    def test_waiting_wake_uses_min_lease_and_earliest_missing_release(self):
        sched = [item("a", "r1", 110, 300), item("c", "r1", 160, 300), item("b", "r1", 120, 300)]
        for lease, expected_wake in ((200, 120), (115, 115)):
            res = plan(sched, {"a": "r1"}, now=100, lease_until=lease)
            self.assertEqual(res, {"status": "waiting", "ready": [], "missing": ["b", "c"], "wake": expected_wake})
            self.assertIs(type(res["wake"]), int)

    def test_precedence_stopped_complete_late_expired(self):
        s_wait = [item("a", "r1", 150, 300)]
        for sched, proofs, now, lease, exp_missing, exp_rel in (
            ([item("a", "r1", 10, 20)], {"a": "r1"}, 50, 30, [], []),
            ([item("a", "r1", 10, 20)], {}, 50, 30, ["a"], ["a"]),
            (s_wait, {}, 100, 200, ["a"], []),
        ):
            res = plan(sched, proofs, now=now, lease_until=lease, stopped=True)
            self._assert_non_ready(res, "stopped", exp_missing, exp_rel)

        done = {"status": "complete", "ready": [], "missing": [], "wake": None}
        self.assertEqual(plan([item("a", "r1", 10, 20)], {"a": "r1"}, now=50, lease_until=30), done)
        self.assertEqual(plan([], {}, now=50, lease_until=30), done)

        late_res = plan([item("b", "r2", 10, 100), item("a", "r1", 50, 200)], {"b": "r1"}, now=100, lease_until=100)
        self._assert_non_ready(late_res, "late", ["a", "b"], ["a", "b"])

        for now, sched, exp_rel in ((150, [item("a", "r1", 100, 200)], ["a"]), (151, s_wait, [])):
            self._assert_non_ready(plan(sched, {}, now=now, lease_until=150), "expired", ["a"], exp_rel)

    def test_invalid_schema_duplicates_and_bool_times_raise_value_error(self):
        base = [item("a")]
        bad_calls = (
            ([item("a"), item("a", "r2")], {}, 100, 200),
            (base, {}, True, 200),
            (base, {}, False, 200),
            (base, {}, 100, True),
            ([item("a", released=True)], {}, 100, 200),
            ([item("a", deadline=False)], {}, 100, 200),
            (base, {}, 100.0, 200),
            (base, {}, 100, "200"),
            ([{"id": "a", "revision": "r1", "released": 100}], {}, 100, 200),
            ([{**item("a"), "extra": 1}], {}, 100, 200),
            ([item("")], {}, 100, 200),
            (["not-a-dict"], {}, 100, 200),
            ("not-a-list", {}, 100, 200),
            (base, ["not-a-map"], 100, 200),
        )
        for sched, proofs, now, lease in bad_calls:
            with self.subTest(sched=sched, proofs=proofs, now=now, lease=lease):
                with self.assertRaises(ValueError):
                    plan(sched, proofs, now=now, lease_until=lease)


if __name__ == "__main__":
    unittest.main()
