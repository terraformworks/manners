import os
import tempfile
import unittest
from uuid import uuid4

from discreet import Conflict, Entry, Memory, View


class CoreTests(unittest.TestCase):
    postgres = False

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = None if self.postgres else tmp.name + "/data.db"
        self.box = uuid4().hex
        self.owner = View("owner")
        self.group = View("owner", "crew")
        self.m = self.open()
        self.m.set_team("crew", "owner", ["worker"])

    def open(self):
        db = Memory(self.box, self.path)
        self.addCleanup(db.close)
        return db

    def test_private_correction_suppresses_old_answer_across_sessions(self):
        m = self.m
        for task in ("morning", "afternoon"):
            m.record(
                Entry(
                    task,
                    "semantic",
                    task,
                    "room",
                    "A",
                    "group chat",
                    "owner",
                    "crew",
                    1,
                )
            )
        other = self.open()
        old = other.resolve(self.group, "morning", "room", at=2)
        self.assertEqual(old.value, "A")
        change = Entry(
            "move",
            "semantic",
            "morning",
            "room",
            "B",
            "direct chat",
            "owner",
            "owner",
            3,
            replaces="morning",
            private=True,
        )
        rev = m.record(change)
        self.assertEqual(m.record(change), rev)
        self.assertEqual(other.resolve(self.owner, "morning", "room", at=4).value, "B")
        self.assertIsNone(other.resolve(self.group, "morning", "room", at=4))
        self.assertEqual(
            other.resolve(self.group, "afternoon", "room", at=4).value, "A"
        )
        self.assertEqual(other.resolve(self.owner, "morning", "room", at=2).value, "A")

    def test_withdrawal_blocks_copies_but_not_independent_fields(self):
        m = self.m
        m.record(
            Entry(
                "balance",
                "semantic",
                "invoice",
                "status",
                "unpaid",
                "ledger",
                "accounts",
                "crew",
                1,
            )
        )
        m.record(
            Entry(
                "date",
                "semantic",
                "invoice",
                "promised",
                "Friday",
                "mail",
                "buyer",
                "crew",
                2,
            )
        )
        m.record(
            Entry(
                "summary",
                "episodic",
                "invoice",
                "brief",
                "unpaid until Friday",
                "notes",
                "model",
                "crew",
                2,
                support=("date", "balance"),
            )
        )
        m.record(
            Entry(
                "copy",
                "working",
                "invoice",
                "draft",
                "Pay Friday",
                "drafts",
                "model",
                "crew",
                3,
                support=("summary",),
            )
        )
        self.assertIsNotNone(m.resolve(self.group, "invoice", "draft", at=4))
        m.withdraw("mail")
        for key in ["promised", "brief", "draft"]:
            self.assertIsNone(m.resolve(self.group, "invoice", key, at=4))
        self.assertEqual(
            m.resolve(self.group, "invoice", "status", at=4).value, "unpaid"
        )
        with self.assertRaises(Conflict):
            m.record(
                Entry(
                    "new",
                    "semantic",
                    "invoice",
                    "other",
                    "Friday",
                    "mail",
                    "buyer",
                    "crew",
                    5,
                )
            )

    def test_stale_replacement_and_reassertion(self):
        m = self.m
        r = m.record(
            Entry("a", "semantic", "meeting", "room", "A", "s", "owner", "crew", 2)
        )
        m.record(
            Entry(
                "b",
                "semantic",
                "meeting",
                "room",
                "B",
                "s",
                "owner",
                "crew",
                3,
                replaces="a",
            )
        )
        with self.assertRaises(Conflict):
            m.record(
                Entry(
                    "stale",
                    "semantic",
                    "meeting",
                    "room",
                    "C",
                    "s",
                    "owner",
                    "crew",
                    4,
                    replaces="a",
                )
            )
        m.record(
            Entry(
                "again",
                "semantic",
                "meeting",
                "room",
                "A",
                "s",
                "owner",
                "crew",
                5,
                replaces="b",
            )
        )
        self.assertEqual(m.resolve(self.owner, "meeting", "room", at=5).id, "again")
        self.assertEqual(m.resolve(self.owner, "meeting", "room", at=4).id, "b")
        self.assertEqual(
            m.resolve(self.owner, "meeting", "room", at=5, known=r).id, "a"
        )
        m.withdraw("s")
        self.assertIsNone(m.resolve(self.owner, "meeting", "room", at=5, known=r))

    def test_tenant_and_revocation(self):
        m = self.m
        m.record(Entry("a", "semantic", "x", "f", "one", "s", "owner", "crew", 1))
        self.assertIsNotNone(m.resolve(View("worker"), "x", "f", at=2))
        m.set_team("crew", "owner", [])
        self.assertIsNone(m.resolve(View("worker"), "x", "f", at=2))
        other = Memory(uuid4().hex, self.path)
        self.addCleanup(other.close)
        other.set_team("crew", "owner", [])
        self.assertIsNone(other.resolve(self.owner, "x", "f", at=2))

    def _action(self, slot="notice", target="morning", expires=100):
        m = self.m
        m.record(
            Entry(
                target, "semantic", target, "room", "A", "schedule", "owner", "crew", 1
            )
        )
        return m.prepare(
            self.group, slot, "notice", [(target, "room")], at=2, expires=expires
        )

    def test_exact_approval_and_stale_release(self):
        from dataclasses import replace

        d = self._action()
        self.assertEqual(self.m.dispatch(d, at=3), "hold")
        with self.assertRaises(PermissionError):
            self.m.approve(d, actor="worker", at=3)
        self.m.approve(d, actor="owner", at=3)
        self.assertEqual(self.m.dispatch(replace(d, text="forged"), at=4), "hold")
        self.assertEqual(self.m.dispatch(replace(d, destination="other"), at=4), "hold")
        self.m.record(
            Entry(
                "move",
                "semantic",
                "morning",
                "room",
                "B",
                "direct",
                "owner",
                "owner",
                4,
                replaces="morning",
                private=True,
            )
        )
        self.assertEqual(self.open().dispatch(d, at=5), "hold")
        self.assertEqual(self.m.deliveries(), [])
        other = self._action("afternoon-send", "afternoon")
        self.m.approve(other, actor="owner", at=4)
        self.assertEqual(self.m.dispatch(other, at=5), "confirmed")
        self.assertEqual(self.m.deliveries(), [other])

    def test_revoke_after_approval_and_expiry(self):
        d = self._action(expires=4)
        self.m.approve(d, actor="owner", at=3)
        self.assertEqual(self.m.dispatch(d, at=4), "hold")
        m = self.m
        m.record(
            Entry(
                "balance",
                "semantic",
                "invoice",
                "status",
                "unpaid",
                "ledger",
                "accounts",
                "crew",
                1,
            )
        )
        m.record(
            Entry(
                "date",
                "semantic",
                "invoice",
                "due",
                "Friday",
                "email",
                "buyer",
                "crew",
                1,
            )
        )
        draft = m.prepare(
            self.group,
            "pay",
            "notice",
            [("invoice", "status"), ("invoice", "due")],
            at=3,
            expires=20,
        )
        m.approve(draft, actor="owner", at=4)
        m.withdraw("email")
        self.assertEqual(m.dispatch(draft, at=5), "hold")
        new = m.prepare(
            self.group, "pay", "notice", [("invoice", "status")], at=6, expires=20
        )
        self.assertEqual(m.dispatch(new, at=7), "hold")
        m.approve(new, actor="owner", at=7)
        self.assertEqual(m.dispatch(new, at=8), "confirmed")
        self.assertEqual(m.deliveries(), [new])

    def test_simultaneous_senders_and_unknown_receipt(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        d = self._action()
        self.m.approve(d, actor="owner", at=2)
        barrier = Barrier(2, timeout=10)

        def send():
            db = Memory(self.box, self.path)
            try:
                barrier.wait()
                return db.dispatch(d, at=3)
            finally:
                db.close()

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(
                sorted(pool.map(lambda _: send(), range(2))), ["confirmed", "hold"]
            )
        missed = self._action("another", "afternoon")
        self.m.approve(missed, actor="owner", at=3)
        self.assertEqual(self.m.dispatch(missed, at=5, lose_receipt=True), "uncertain")
        self.assertEqual(self.open().dispatch(missed, at=6), "hold")
        self.assertEqual(len(self.m.deliveries()), 2)

    def test_resume_and_scoped_procedure_even_when_keyword_misses(self):
        m = self.m
        m.record(
            Entry(
                "measured",
                "episodic",
                "ticket",
                "inspection",
                "47 units, label scuffed",
                "bench",
                "owner",
                "crew",
                1,
            )
        )
        m.record(
            Entry(
                "resume",
                "working",
                "ticket",
                "next",
                "Write inspection result",
                "desk",
                "owner",
                "crew",
                2,
            )
        )
        m.record(
            Entry(
                "usual",
                "procedural",
                "*",
                "format",
                "Note first",
                "owner card",
                "owner",
                "crew",
                1,
            )
        )
        m.record(
            Entry(
                "local",
                "procedural",
                "ticket",
                "format",
                "Reading first",
                "ticket card",
                "owner",
                "crew",
                2,
                until=10,
            )
        )
        p = m.recall(
            self.group,
            "ticket",
            "find the measurement",
            at=5,
            required=["inspection", "next"],
            procedure="format",
            limit=3,
        )
        self.assertEqual({e.id for e in p.evidence}, {"measured", "resume", "local"})
        self.assertTrue(p.complete)
        self.assertEqual(m.procedure(self.group, "other", "format", at=5).id, "usual")
        self.assertEqual(m.procedure(self.group, "ticket", "format", at=10).id, "usual")
        self.assertFalse(
            m.recall(
                self.group,
                "ticket",
                "find",
                at=5,
                required=["inspection", "next"],
                limit=1,
            ).complete
        )
        m.withdraw("bench")
        p = m.recall(
            self.group,
            "ticket",
            "find",
            at=6,
            required=["inspection", "next"],
            procedure="format",
        )
        self.assertFalse(p.complete)
        self.assertEqual(p.missing, ("inspection",))
        self.assertIn("local", [e.id for e in p.evidence])

    def test_only_permitted_edges_expand_and_dense_search_never_sees_private(self):
        m = self.m
        m.record(
            Entry(
                "order",
                "semantic",
                "order",
                "shipment",
                "batch",
                "erp",
                "staff",
                "crew",
                1,
                link=True,
            )
        )
        m.record(
            Entry(
                "batch",
                "semantic",
                "batch",
                "inspection",
                "lab",
                "register",
                "staff",
                "crew",
                1,
                link=True,
            )
        )
        m.record(
            Entry(
                "proof",
                "episodic",
                "lab",
                "result",
                "Passed quality check",
                "signed report",
                "staff",
                "crew",
                1,
            )
        )
        m.record(
            Entry(
                "private",
                "semantic",
                "order",
                "private_route",
                "unrelated",
                "notes",
                "owner",
                "owner",
                1,
                link=True,
                private=True,
            )
        )
        m.record(
            Entry(
                "else",
                "episodic",
                "unrelated",
                "result",
                "Secret sibling",
                "s",
                "owner",
                "crew",
                1,
            )
        )
        seen = []

        def similarity(query, texts):
            seen.extend(texts)
            return [1.0 if "quality" in x else 0.0 for x in texts]

        p = m.recall(
            self.group,
            "order",
            "safe",
            at=2,
            via=("shipment", "inspection"),
            required=["result"],
            dense=similarity,
        )
        self.assertTrue(p.complete)
        self.assertEqual(p.path, ("order", "batch"))
        self.assertIn("proof", [e.id for e in p.evidence])
        self.assertNotIn("Secret sibling", " ".join(seen))
        self.assertNotIn("private_route", " ".join(seen))
        p = m.recall(
            self.group,
            "order",
            "safe",
            at=2,
            via=("private_route",),
            required=["result"],
        )
        self.assertFalse(p.complete)
        self.assertEqual(p.evidence, ())
        m.withdraw("erp")
        self.assertFalse(
            m.recall(
                self.group,
                "order",
                "safe",
                at=2,
                via=("shipment", "inspection"),
                required=["result"],
            ).complete
        )

    def test_department_claims_do_not_become_sibling_or_head_personal_notes(self):
        m = self.m
        m.set_team("sales", "chief", ["a", "b", "c"])
        key = ("sales", "buyer", "terms")
        a = Entry(
            "l1", "semantic", "buyer", "terms", "net 30", "call-1", "a", "sales", 1
        )
        from dataclasses import replace

        m.learn(a)
        head = View("chief")
        sibling = View("b")
        self.assertEqual(m.knowledge(head, *key, at=1).status, "claim")
        self.assertIsNone(m.knowledge(sibling, *key, at=1))
        self.assertIsNone(m.resolve(sibling, "buyer", "terms", at=1))
        self.assertIsNone(m.resolve(head, "buyer", "terms", at=1))
        m.learn(replace(a, id="l2", speaker="b"))
        self.assertEqual(m.knowledge(head, *key, at=2).status, "claim")
        m.learn(replace(a, id="l3", speaker="b", source="call-2"))
        insight = m.knowledge(head, *key, at=3)
        self.assertEqual(insight.status, "fact")
        self.assertIsNone(m.knowledge(sibling, *key, at=3))
        with self.assertRaises(PermissionError):
            m.publish("sales", "buyer", "terms", actor="a", expected=insight, at=3)
        m.publish(*key, actor="chief", expected=insight, at=3)
        self.assertEqual(m.knowledge(sibling, *key, at=3).value, "net 30")
        self.assertEqual(m.knowledge(sibling, *key, at=3).speakers, ())
        m.withdraw("call-2")
        self.assertIsNone(m.knowledge(sibling, *key, at=3))
        m.set_team("sales", "new", ["a", "b"])
        self.assertIsNone(m.knowledge(head, *key, at=4))
        self.assertEqual(m.knowledge(View("new"), *key, at=4).status, "claim")

    def test_private_and_company_evidence_and_dispute(self):
        m = self.m
        from dataclasses import replace

        key = ("crew", "buyer", "terms")
        item = Entry(
            "l1",
            "semantic",
            "buyer",
            "terms",
            "net 30",
            "direct",
            "worker",
            "worker",
            1,
            private=True,
        )
        m.learn(item)
        self.assertIsNone(m.resolve(self.owner, "buyer", "terms", at=2))
        self.assertEqual(m.resolve(View("worker"), "buyer", "terms", at=2), item)
        self.assertIsNone(m.knowledge(self.owner, *key, at=2))
        m.learn(replace(item, id="l2", space="crew", private=False, source="meeting"))
        m.learn(
            replace(
                item,
                id="l3",
                space="crew",
                private=False,
                source="erp",
                speaker="ledger",
            ),
            company_record=True,
        )
        self.assertEqual(m.knowledge(self.owner, *key, at=4).status, "fact")
        m.learn(
            replace(
                item,
                id="l4",
                space="crew",
                private=False,
                value="net 60",
                source="client",
            )
        )
        self.assertEqual(m.knowledge(self.owner, *key, at=5).status, "disputed")

    def test_dense_ranking_withdrawal_and_permissions(self):
        m = self.m
        for id_, field, value in [
            ("x", "status", "open"),
            ("y", "record", "cargo arrived"),
            ("z", "work", "future"),
        ]:
            m.record(
                Entry(id_, "semantic", "case", field, value, "erp", "staff", "crew", 1)
            )
        m.record(
            Entry(
                "v",
                "episodic",
                "case",
                "user",
                "private words",
                "dm",
                "owner",
                "owner",
                1,
                private=True,
            )
        )

        def dense(q, texts):
            self.assertEqual(q, "shipment")
            self.assertEqual(texts, ["record cargo arrived", "work future"])
            return [0.9, 0.2]

        p = m.recall(
            self.group,
            "case",
            "shipment",
            at=2,
            required=["status"],
            limit=2,
            dense=dense,
        )
        self.assertEqual([x.id for x in p.evidence], ["x", "y"])
        with self.assertRaises(ValueError):
            m.recall(
                self.group,
                "case",
                "x",
                at=2,
                required=["status"],
                dense=lambda q, texts: [1],
            )
        self.assertFalse(
            m.recall(self.group, "case", "x", at=2, required=["quantity"]).complete
        )

    def test_input_cannot_self_confirm(self):
        m = self.m
        self._action()
        from discreet import Correction

        c = Correction(
            "evt", "owner", "morning", "room", "morning", "morning room is B"
        )
        from dataclasses import replace

        for invalid in [
            replace(c, body="do not move morning room to B"),
            replace(c, actor="worker"),
            replace(c, body="afternoon room is B"),
            replace(c, body="morning room is B?"),
            replace(c, voice="transcript"),
            replace(c, tainted=True),
        ]:
            self.assertIsNone(m.correct(invalid, owner="owner", at=3))
        self.assertEqual(m.resolve(self.group, "morning", "room", at=3).value, "A")
        self.assertIsNotNone(m.correct(c, owner="owner", at=3))
        self.assertEqual(m.resolve(self.owner, "morning", "room", at=3).value, "B")

    def test_stop_lift_never_releases_previous_approvals(self):
        d = self._action()
        self.m.approve(d, actor="owner", at=2)
        self.m.stop()
        self.assertEqual(self.m.dispatch(d, at=3), "hold")
        with self.assertRaises(Conflict):
            self.m.approve(d, actor="owner", at=4)
        self.open().resume()
        self.assertEqual(self.m.dispatch(d, at=5), "hold")
        self.assertEqual(self.m.deliveries(), [])

    def test_revoked_while_ranking_is_not_returned(self):
        self.m.record(
            Entry("count", "semantic", "id", "units", "47", "meter", "owner", "crew", 1)
        )
        self.m.record(
            Entry(
                "note",
                "episodic",
                "id",
                "note",
                "scuffed",
                "inspection",
                "owner",
                "crew",
                1,
            )
        )
        second = self.open()

        def delayed(q, texts):
            second.withdraw("inspection")
            return [1.0]

        with self.assertRaises(Conflict):
            self.m.recall(
                self.owner, "id", "label", at=2, required=["units"], dense=delayed
            )

    def test_stale_derived_write_cannot_persist(self):
        self._action()
        self.m.withdraw("schedule")
        with self.assertRaises(Conflict):
            self.m.record(
                Entry(
                    "copy",
                    "working",
                    "morning",
                    "note",
                    "A",
                    "summary",
                    "owner",
                    "crew",
                    4,
                    support=("morning",),
                )
            )

    def test_returning_to_prior_consensus_needs_new_publication(self):
        from dataclasses import replace

        m = self.m
        key = ("crew", "buyer", "terms")
        one = Entry(
            "l1", "semantic", "buyer", "terms", "cash", "report", "worker", "crew", 1
        )
        m.learn(one)
        m.learn(
            replace(one, id="two", source="register", speaker="erp"),
            company_record=True,
        )
        m.publish(
            *key, actor="owner", expected=m.knowledge(self.owner, *key, at=2), at=2
        )
        m.learn(replace(one, id="three", source="other", value="credit"))
        self.assertIsNone(m.knowledge(View("worker"), *key, at=3))
        m.withdraw("other")
        self.assertIsNone(m.knowledge(View("worker"), *key, at=3))

    def test_same_id_tamper_and_simultaneous_edits(self):
        from concurrent.futures import ThreadPoolExecutor
        from dataclasses import replace
        from threading import Barrier

        m = self.m
        e = Entry(
            "basis", "semantic", "case", "date", "Fri", "mail", "owner", "crew", 1
        )
        m.record(e)
        with self.assertRaises(Conflict):
            m.record(replace(e, value="Sun"))
        barrier = Barrier(2, timeout=10)

        def edit(day):
            db = Memory(self.box, self.path)
            try:
                prior = db.resolve(self.owner, "case", "date", at=1)
                barrier.wait()
                db.record(replace(e, id=day, value=day, replaces=prior.id, start=2))
                return "saved"
            except Conflict:
                return "stale"
            finally:
                db.close()

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(edit, ["Mon", "Tue"])), ["saved", "stale"])

    def test_atomic_batch_and_search(self):
        from dataclasses import replace

        e = Entry(
            "a", "episodic", "x", "message", "pack now", "register", "clerk", "crew", 1
        )
        with self.assertRaises(Conflict):
            self.m.record_batch([e, replace(e, value="conflict")])
        self.assertIsNone(self.m.resolve(self.group, "x", "message", at=2))
        self.m.record_batch(
            [
                e,
                replace(e, id="b", subject="y", value="pack later"),
                replace(e, id="c", space="owner", private=True, value="pack before"),
            ]
        )
        pool = self.m.episodes(self.group, at=2)
        self.assertEqual([x.value for x in pool], ["pack now", "pack later"])
        self.assertEqual(self.m.episodes(self.group, at=2, subject="x"), [e])

    def test_live_plan_graph_resumes_independently_of_interruption(self):
        from dataclasses import replace

        m = self.m
        link = Entry(
            "plan",
            "semantic",
            "today",
            "priority",
            "ticket",
            "plan",
            "owner",
            "owner",
            1,
            link=True,
            private=True,
        )
        step = Entry(
            "task",
            "working",
            "ticket",
            "next",
            "finish inspection",
            "desk",
            "owner",
            "owner",
            1,
            private=True,
        )
        m.record_batch(
            [
                link,
                step,
                replace(step, id="other", subject="backup", value="resume backup"),
            ]
        )
        m.record(
            replace(
                link,
                id="old-note",
                kind="episodic",
                subject="side",
                field="chat",
                link=False,
                value="backup urgent",
            )
        )
        info = m.recall(
            self.owner, "today", "what next", at=2, via=("priority",), required=["next"]
        )
        self.assertEqual(info.evidence[-1].value, "finish inspection")
        m.record(
            replace(link, id="reordered", start=3, value="backup", replaces="plan")
        )
        after = self.open().recall(
            self.owner, "today", "what next", at=3, via=("priority",), required=["next"]
        )
        self.assertEqual(after.evidence[-1].value, "resume backup")
        self.assertEqual(m.resolve(self.owner, "ticket", "next", at=4), step)
        self.assertFalse(
            m.recall(
                self.group,
                "today",
                "what next",
                at=4,
                via=("priority",),
                required=["next"],
            ).complete
        )

    def test_controller_rechecks_relevant_evidence_only(self):
        m = self.m
        m.record_batch(
            [
                Entry(
                    "a", "semantic", "job", "name", "case", "desk", "owner", "crew", 1
                ),
                Entry(
                    "b",
                    "episodic",
                    "job",
                    "log",
                    "finish",
                    "register",
                    "owner",
                    "crew",
                    2,
                ),
            ]
        )
        second = self.open()

        def interrupted(q, texts):
            second.record(
                Entry(
                    "x",
                    "working",
                    "other",
                    "todo",
                    "pending",
                    "desk",
                    "owner",
                    "crew",
                    1,
                )
            )
            return [1.0]

        self.assertTrue(
            m.recall(
                self.owner, "job", "request", at=3, required=["name"], dense=interrupted
            ).complete
        )

    def test_procedure_withdrawal_holds_dependent_action(self):
        m = self.m
        m.record_batch(
            [
                Entry(
                    "e",
                    "semantic",
                    "invoice",
                    "balance",
                    "unpaid",
                    "ledger",
                    "owner",
                    "crew",
                    1,
                ),
                Entry(
                    "p",
                    "procedural",
                    "invoice",
                    "reminder",
                    "Prepare a draft",
                    "policy",
                    "owner",
                    "crew",
                    1,
                    until=7,
                ),
            ]
        )
        d = m.prepare(
            self.group,
            "pay",
            "notice",
            [("invoice", "balance")],
            procedure=("invoice", "reminder"),
            at=2,
            expires=100,
        )
        m.approve(d, actor="owner", at=3)
        self.assertEqual(m.dispatch(d, at=7), "hold")
        self.assertFalse(m.deliveries())


@unittest.skipUnless(os.getenv("MEMORY_TEST_PG") == "1", "isolated PostgreSQL opt-in")
class PostgresTests(CoreTests):
    postgres = True
