"""Run a fictional personal assistant and a fictional company on two disposable SQLite databases."""

import json
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from . import Correction, Entry, Memory, View


def personal(path: str) -> dict[str, Any]:
    team = View("owner", "crew")
    with closing(Memory("personal", path)) as db:
        db.set_team("crew", "owner", ["member"])
        drafts = []
        for meeting in ("morning", "afternoon"):
            db.record(
                Entry(
                    meeting,
                    "semantic",
                    meeting,
                    "room",
                    "A",
                    "calendar",
                    "owner",
                    "crew",
                    1,
                )
            )
            d = db.prepare(
                team, meeting, "notice", [(meeting, "room")], at=2, expires=10
            )
            db.approve(d, actor="owner", at=2)
            drafts.append(d)
        db.correct(
            Correction(
                "move", "owner", "morning", "room", "morning", "morning room is B"
            ),
            owner="owner",
            at=3,
        )
        db.record_batch(
            [
                Entry(
                    "focus",
                    "semantic",
                    "today",
                    "priority",
                    "ticket",
                    "plan",
                    "owner",
                    "crew",
                    1,
                    link=True,
                ),
                Entry(
                    "work",
                    "working",
                    "ticket",
                    "next",
                    "finish the ticket",
                    "logbook",
                    "owner",
                    "crew",
                    1,
                ),
                Entry(
                    "measurement",
                    "episodic",
                    "ticket",
                    "reading",
                    "47 units",
                    "inspection",
                    "inspector",
                    "crew",
                    1,
                ),
                Entry(
                    "defect",
                    "episodic",
                    "ticket",
                    "condition",
                    "scuffed label",
                    "inspection",
                    "inspector",
                    "crew",
                    1,
                ),
                Entry(
                    "format",
                    "procedural",
                    "ticket",
                    "layout",
                    "reading first",
                    "card",
                    "owner",
                    "crew",
                    1,
                ),
            ]
        )
    # Reopen the database to ensure the entire example survives session loss.
    with closing(Memory("personal", path)) as reader:

        def room(view: View) -> str | None:
            row = reader.resolve(view, "morning", "room", at=4)
            return row.value if row else None

        packet = reader.recall(
            team,
            "today",
            "finish it",
            via=("priority",),
            required=["next", "reading", "condition"],
            procedure="layout",
            at=4,
        )
        return {
            "correction": {
                "private": room(View("owner")),
                "group": room(team),
                "old_send": reader.dispatch(drafts[0], at=4),
                "unrelated": reader.dispatch(drafts[1], at=4),
            },
            "evidence": [e.id for e in packet.evidence],
            "reopened": [e.value for e in packet.evidence if e.kind == "episodic"],
        }


def company(path: str) -> dict[str, Any]:
    with closing(Memory("company", path)) as db:
        db.set_team("accounts", "head", ["a", "b"])
        fields = ("accounts", "buyer", "terms")

        def sibling() -> str | None:
            statement = db.knowledge(View("b"), *fields, at=5)
            return statement.value if statement else None

        a = Entry(
            "report",
            "semantic",
            "buyer",
            "terms",
            "net 30",
            "visit",
            "a",
            "accounts",
            1,
        )
        db.learn(a)
        trace = [sibling()]
        db.learn(replace(a, id="second", speaker="b", source="call"))
        trace.append(sibling())
        fact = db.knowledge(View("head"), *fields, at=5)
        if not fact:
            raise RuntimeError("Missing corroborated fact")
        db.publish(*fields, actor="head", expected=fact, at=5)
        trace.append(sibling())
        db.withdraw("call")
        trace.append(sibling())

        db.record_batch(
            [
                Entry(
                    "balance",
                    "semantic",
                    "invoice",
                    "status",
                    "unpaid",
                    "ledger",
                    "system",
                    "accounts",
                    1,
                ),
                Entry(
                    "promise",
                    "semantic",
                    "invoice",
                    "promise",
                    "Friday",
                    "mail",
                    "buyer",
                    "accounts",
                    2,
                ),
            ]
        )
        team = View("a", "accounts")
        draft = db.prepare(
            team,
            "reminder",
            "notice",
            [("invoice", "status"), ("invoice", "promise")],
            at=6,
            expires=20,
        )
        db.approve(draft, actor="head", at=6)
        db.withdraw("mail")
        result = {}
        for field in ("status", "promise"):
            row = db.resolve(team, "invoice", field, at=7)
            result[field] = row.value if row else None
        result["old_send"] = db.dispatch(draft, at=7)
        return {"team": trace, "withdrawal": result}


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        print(
            json.dumps(
                {
                    "personal": personal(str(Path(tmp) / "personal.db")),
                    "company": company(str(Path(tmp) / "company.db")),
                },
                indent=2,
            )
        )
