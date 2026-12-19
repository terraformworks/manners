# Discreet

Memory for AI agents. Discreet keeps the evidence behind everything an agent remembers, makes a correction govern the next decision, and gives each reader only what they may see. It is general: for one person's assistant or for a whole company.

Part of Manners by Terraform Works: independent tools that work well together.

**Status, 18 Dec 2026:** research, a reviewed design and an offline prototype tested on invented data. Nothing runs in production. No licence has been chosen yet.

## Why evidence first

Our own experiments and the research behind Discreet found three things ([details](docs/LEARNINGS.md)):

- **Summaries lose what nobody predicted.** Short handoff notes answered 86–88 of 300 unexpected follow-ups correctly. Full evidence answered 296.
- **Retrieval can hide the one fact that matters.** In 116 of 180 paired cases, the top four keyword results were identical even though the right answer differed.
- **Retrieved is not used.** In a published study, accuracy fell from 98.3% to 32.7% when outdated facts sat lower in the results.

So Discreet keeps enough evidence to answer a question nobody predicted. At the moment of use it rebuilds just what this reader may use for this decision. When something changes, it invalidates what depended on it and leaves unrelated work alone.

## Try it

Use Python 3.12 or later. SQLite needs no third-party packages. Start at the root of the Manners repository.

```sh
cd discreet
python3 -m discreet                    # a personal assistant and a company, on two disposable databases
python3 -m discreet.tour               # three isolated installations through one interface
python3 -m unittest discover -s tests  # skips the PostgreSQL tests by default
```

To run the same tests on SQLite and PostgreSQL, see [the engine guide](docs/ENGINE.md#exercise-both-stores).

## How it is built

- **Evidence now, intelligence later.** Three layers: memory foundations, memory intelligence, then each application's own intelligence. We can postpone intelligence. We can't always postpone keeping the evidence it will need.
- **One engine, one store per installation.** Each person or company gets its own database. There is no shared cloud memory where their data could meet.
- **The host is trusted, the model is not.** The host supplies identity, audience, time, source and approvals. A model's proposal never widens what a reader can see.
- **The index stays fresh.** New records are readable as soon as they commit. Routine compaction runs every few hours, and a major change (a correction, a standing procedure, the end of a lesson) refreshes its subjects at once.

## What is where

| Path | What it is |
|---|---|
| `discreet/` | The engine prototype, in Python |
| `tests/`, `test_both.py` | Tests on SQLite, and on PostgreSQL 16 when available |
| `docs/ENGINE.md` | How to use the prototype: recall, evidence, corrections, refresh, department memory |
| `docs/ARCHITECTURE.md` | The index milestone and the roadmap |
| `docs/design/` | The full design: [overview](docs/design/DESIGN.md), [contract](docs/design/CONTRACT.md), [first slice](docs/design/FIRST-SLICE.md) |
| `docs/LEARNINGS.md` | What we learned about agent memory |
| `docs/EXPERIMENTS.md` | Our experiments on handoff notes and retrieval |
| `research/` | [Where agent memory breaks](research/REPORT.md): 379 tools and 115 chapters |
| `benchmarks/replay/` | 150 paired fictional cases: does a correction survive the next job? |
| `benchmarks/retrieval/` | An eight-case retrieval exercise |
| `examples/embed.swift` | Optional macOS sentence vectors for the retrieval comparison |

## Honest limits

- The Python interface assumes a trusted caller. Don't expose it directly to a model or a network.
- No identity verification, storage encryption, connectors, learned extraction, physical deletion or real message delivery yet. Withdrawal is logical only.
- Every result so far comes from invented data and one model family.
