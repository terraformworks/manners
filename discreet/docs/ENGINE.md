# Discreet engine · offline prototype

Codex · 16 Dec 2026 IST · [Architecture and roadmap](ARCHITECTURE.md) · [Design](design/DESIGN.md)

This Python package exercises one memory contract in disposable databases. The bundled demo uses invented data. Nothing runs this prototype in production. All sends terminate in a local test table. Use only fictional records. The host supplies trusted identity, audience, time, source, task and approval metadata.

## Try it

Use Python 3.12 or later. SQLite needs no third-party packages. From the Manners repository root, run `cd discreet` first. All commands in this guide assume that directory.

```sh
python3 -m discreet
python3 -m discreet.tour
python3 -m unittest discover -s tests
```

The demo opens two separate databases. The personal assistant closes and reopens its database between writing a private correction and rechecking a pending announcement. The owner sees B, the group gets no room, the morning send is held and the independent afternoon send is recorded. Resolving today's priority follows a typed edge to a ticket. It recovers the reading and the condition from the inspection even after restart.

The company exercises department memory. Its four team results represent one statement, independent corroboration, explicit publication and loss of corroboration. Only the third exposes the value to a sibling. The second scenario withdraws the mailbox after approval. It preserves an independently supported balance and holds the obsolete draft.

The tour uses three isolated stores. A private venue change removes the old group answer, withdrawing a mailbox narrows the invoice fields, and a fictional learner can follow two different connections from the same idea. A stranger sees an empty index.

## Discover and reopen evidence

```python
from contextlib import closing
from discreet import Entry, Memory, View

with closing(Memory("practice", ":memory:")) as db:
    person = View("owner")
    db.record(
        Entry(
            "result",
            "episodic",
            "inspection",
            "condition",
            "label scuffed",
            "checklist",
            "owner",
            "owner",
            1,
            private=True,
        )
    )
    topic = db.index(person, at=2, limit=1).topics[0]
    packet = db.recall(
        person, topic.subject, "what changed?", required=["condition"], at=2
    )
    print(db.evidence(person, packet.evidence[0].id, at=2))
    db.withdraw("checklist")
    assert not db.index(person, at=2).topics
    assert not db.evidence(person, "result", at=2)
```

- `index(view, at=…, focus=…, offset=…, limit=…)` returns visible subject names, memory kinds, fields, relationship names and the latest effective start. It prioritizes a requested subject, then active work and recent changes. Pages are independent snapshots. Restart pagination if the underlying set changes. The response excludes values, speaker names, hidden totals and superseded IDs. Recheck the view on every call.
- `related(view, subject, relation, at=…)` returns all eligible links. `recall(..., via=...)` still requires a unique next step at each hop. `evidence(view, entry_id, at=…)` opens currently permitted support in commit order. Missing and unauthorized references both yield an empty tuple. A retained topic is a hint, never an access grant.
- Use `record_batch(entries, major=True)` for the end of a lesson or another important event. The commit makes all affected entries immediately discoverable, even with no maintenance task. Corrections, current work and procedures get compact headers inline. A major batch additionally compacts up to 32 older pending rows per affected subject. Ordinary writes are visible from the original record until compacted. Always replay the original input for idempotent retries, since reader outputs redact predecessor IDs.
- Department reports use the separate `knowledge` call. The host application can explicitly compose that response after its own audience checks. The general topic index never imports team learning rows.

## Periodic refresh

`python3 -m discreet.maintenance PATH_TO_EXISTING_SQLITE_FILE BOX_NAME` runs in the foreground. It drains pending work on startup, sleeps two hours between cycles and releases the writer lock between 256-row batches. Use `--once` for one drain or `--interval SECONDS` to change cadence. This package does not install a service. For a hosted worker call `maintain(db, stop_event.wait)` from `discreet.maintenance` with a dedicated connection. For a host that schedules its own ticks, `refresh_index()` compacts up to 256 rows aged at least two hours, including future-skewed queue timestamps. `force=True` skips the age test. `rebuild_index()` repairs all pointers and headers for one installation in one transaction and is intended for offline use.

## Exercise both stores

Install the optional `postgres` dependency or `psycopg[binary]` in an isolated environment. Put PostgreSQL 16 tools `initdb`, `postgres` and `pg_ctl` on PATH. Run as a regular user on a Unix host. No existing database is required.

```sh
python3 test_both.py
```

The runner creates a temporary database with a private Unix socket and no TCP listener. It clears inherited PG settings, starts the server, runs the same behavior tests on both backends, and shuts it down. For a long system temp path, set MEMORY_TMP to a short, private writable directory. The optional tests require explicit fixture opt-in. Development checks use `ruff check .`, `ruff format --check .` and `mypy discreet tests test_both.py`.

## How the pilot works

- **Time and evidence.** Each immutable entry belongs to an installation. A source identifies the original evidence. A speaker can differ from the subject. The effective interval starts at `start` and excludes `until`. The database assigns a separate knowledge revision. An explicit successor retires the previous occurrence at the effective start, even if the current reader cannot see the new value. A reassertion gets a fresh ID. Out-of-order replacements, stale edits and ambiguous single-value reads fail for reconciliation.
- **Four memory types.** Working entries represent unfinished work, episodic entries hold observations, semantic entries describe facts or typed edges, and procedural entries give scoped guidance with a fallback. The application names the required fields and the applicable procedure. Only already-authorized material belongs in `record` or `record_batch`.
- **Retrieval.** `recall` follows up to three explicit permitted relationships and reserves space for the path, procedure and required fields. It searches remaining eligible text with BM25 and, when supplied, a trusted local similarity callback. Rank fusion uses one-based reciprocal ranks with constant 60. It rechecks relevant evidence after scoring. Missing coverage of a required field is explicit. Completeness is relative to requested fields. It does not establish that a connector captured everything.
- **Correction.** `correct` accepts a verified, unmarked, typed owner input in the narrow form `morning room is B`, bound to a visible predecessor, exact subject and field. Other inputs need interpretation or confirmation by the host. It does not parse arbitrary conversation. An actual integration must bind turns, origin and exposure outside model control.
- **Ownership.** `learn` takes an already-classified private entry or a minimized work statement. A single work report goes directly to department memory and stays attributed. A trusted company record or two distinct people with independent evidence can support a fact. Disagreement produces a dispute. The current head can publish the exact corroborated version. Team members cannot inspect its private supporting reports. A handover changes who reads the department. This tests one department boundary. Full recursive propagation, offboarding, automatically classifying private content and employee autonomy remain open.
- **Withdrawal.** Each derived entry requires every listed parent to be usable. Blocking one source hides descendants, including cached summaries modeled as entries. Rebuild independent fields from fresh evidence. Raw stored bytes are retained in this test store. It offers logical withdrawal only.
- **Simulated release.** Approvals bind exact content, acting identity, team membership generation, procedure, destination, versions, expiry and logical slot. One atomic write per slot records a simulated handoff. An uncertain outcome blocks retry. STOP clears pending approvals. Use the same trusted slot for all retries of one commitment. Reading the test oracle is privileged.

## Compare retrieval locally

The [replay kit](../benchmarks/replay/README.md) supplies the synthetic pairs. Set CASES to its `cases.jsonl`. On macOS the optional Swift helper uses the installed English NaturalLanguage sentence model. It receives only unique input texts and queries, with no answer key. Keep generated files outside the repository.

```sh
CASES=benchmarks/replay/cases.jsonl
WORK=$(mktemp -d)
mkdir -p "$WORK"
python3 -m discreet.evaluate "$CASES" --export-text "$WORK/texts.json"
swift -O examples/embed.swift < "$WORK/texts.json" > "$WORK/vectors.json"
python3 -m discreet.evaluate "$CASES" --vectors "$WORK/vectors.json"
python3 -m discreet.evaluate "$CASES" --vectors "$WORK/vectors.json" --all-files
```

Each arm of each pair loads its five fictional files into a fresh SQLite installation. The correct file is provided in the scoped run. The all-files run omits that routing information. The query text and record budget remain fixed. Scoring compares the one differing record between the two histories only after ranking. The evaluator compares top-k candidate lists, using stable document order for ties and filling remaining slots for a fixed budget. It does not test graph inference, downstream action quality or deployed performance.

## Boundaries

The in-process Python interface assumes a trusted caller. It is unsuitable for direct model or network exposure. Use separate installations per user or company. This reference implementation scans metadata for a whole directory, decodes pending rows as needed, serializes writers within a box and accepts host-supplied timestamps. Scoped reads fetch only the subject and its dependency closure. It does not implement identity verification, source masking, storage encryption, real-time connector grants, model routing, learned entity extraction, background vector generation, physical deletion, independently durable recovery barriers, real channel delivery, or the full approval system. It is not ready for production use.
