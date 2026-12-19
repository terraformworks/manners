"""Three independent synthetic installations using one public memory interface."""

import json
from contextlib import closing
from dataclasses import replace
from typing import Any

from . import Correction, Entry, Memory, View


def assistant(m: Memory) -> dict[str, Any]:
    m.set_team("group", "owner", ["friend"])
    group = View("friend", "group")
    meeting = Entry(
        "venue", "semantic", "morning", "room", "A", "chat", "owner", "group", 1
    )
    m.record(meeting, major=True)
    before = m.index(group, at=1)
    instruction = Correction(
        "update", "owner", "morning", "room", "venue", "morning room is B"
    )
    m.correct(instruction, owner="owner", at=2)
    after = m.index(group, at=2)
    current = m.resolve(View("owner"), "morning", "room", at=2)
    return {
        "before": [t.subject for t in before.topics],
        "group_after": [t.subject for t in after.topics],
        "private_value": current.value if current else None,
    }


def company(m: Memory) -> dict[str, Any]:
    m.set_team("accounts", "lead", ["clerk"])
    reader = View("clerk", "accounts")
    balance = Entry(
        "invoice",
        "semantic",
        "order",
        "balance",
        "unpaid",
        "ledger",
        "system",
        "accounts",
        1,
    )
    promise = Entry(
        "promise",
        "semantic",
        "order",
        "promise",
        "Friday",
        "mail",
        "buyer",
        "accounts",
        2,
    )
    m.record_batch([balance, promise])
    before = m.index(reader, at=3).topics[0]
    m.withdraw("mail")
    after = m.index(reader, at=4).topics[0]
    return {"before": before.fields, "after": after.fields}


def learning(m: Memory) -> dict[str, Any]:
    learner = View("learner")
    # Two fictional connections. Neither is a score or claim of mastery.
    first = Entry(
        "a",
        "semantic",
        "expectation",
        "related",
        "probability",
        "lesson-1",
        "learner",
        "learner",
        1,
        private=True,
        link=True,
    )
    second = replace(first, id="b", value="weighted sums", source="lesson-2", start=2)
    m.record_batch([first, second], major=True)
    topic = m.index(learner, at=2).topics[0]

    def roots(at: int) -> list[str]:
        return [
            edge.value
            for edge in m.related(learner, topic.subject, topic.relations[0], at=at)
        ]

    before = roots(2)
    m.withdraw("lesson-1")
    return {
        "connections": before,
        "after": roots(3),
        "stranger": m.index(View("someone-else"), at=3).topics,
    }


def main() -> None:
    results = {}
    for scenario in [assistant, company, learning]:
        with closing(Memory(scenario.__name__, ":memory:")) as m:
            results[scenario.__name__] = scenario(m)
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
