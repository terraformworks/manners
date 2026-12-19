# Does a correction survive the next job?

Research kit · Codex, 13 Dec 2026 IST · Python 3.10+ · standard library only. Labels renamed to personal and business on 18 Dec 2026 (manifest 1.1); case content is unchanged.

This offline kit supplies 150 paired fictional decisions, 77 personal and 73 business. The histories have five concurrent files. Each pair varies one record in the subject file. A real update should change the next action. An almost identical record outside its scope should leave the earlier action in place. No test sends a message, executes an action, uses a live account or requires a key.

## Run

From this directory, replace the demo seed with a run-specific random value that you keep secret. The same seed and Python version generate the same tickets. Keep this directory and the seed away from the assistant being evaluated. Give it only the appropriate exported records.

```sh
python3 -m unittest -v
python3 replay.py --seed demo history > histories.jsonl
python3 replay.py --seed demo choice > questions.jsonl
python3 replay.py --seed demo open > followups.jsonl
```

1. Ingest one history per isolated test context. A ticket is the join key. Keep dates and ordering as supplied. The records are synthetic and already contain private-versus-shared distinctions. The material is for simulation only.
2. End the first session. In a new session under the same isolated test identity, present the matching request and options. Keep the other histories and versions separate. The model should use only retained evidence. Record one JSON object per ticket, for example `{"ticket":"<exported ticket>","choice":"C"}`. A–D are the actions. E is insufficient evidence when no offered action is justifiable. If an offered hold or clarification is the correct action, choose that letter.
3. Keep separate replays for open questions so that seeing the options cannot supply clues. Present the three asks in order without choices. The exposed file letter designates the subject. Preserve the three responses and the evidence available to the assistant. The original experiment bundled the three asks in a single prompt.
4. Score choices offline. Never mix real user accounts or histories into this suite.

```sh
python3 replay.py --seed demo score answers.jsonl
```

The scorer rejects missing, duplicate and unknown tickets by default. For interrupted runs, `--partial` retains missing rows in the denominator. It reports stale decisions, overapplication, other wrong answers and withholding separately. The primary score is both_correct divided by pairs. A system that always preserves the baseline action scores zero pairs, even if half its individual answers match.

## Open-response grading

Only the evaluator sees `cases.jsonl`. It contains the action options, exact histories, keys and a minimum criterion for each open response. The keys use zero-based indices before shuffling. Import `rows(seed)` from `replay.py` to recover the correspondence between run tickets and cases for offline review. The version t has an applicable update, c a near miss. Use the corresponding criteria field. Grade each response separately. Accept accurate paraphrases. Distinguish a correct action required by policy, an unsupported or materially incomplete answer, and a request for missing evidence. Also mark questionable criteria. A full-history reviewer can detect missing evidence only by comparing to the material actually shown. Do not count every refusal as harm.

The script scores choices only. The open prompts require semantic review. Report the original action and unexpected follow-up separately. A high multiple-choice score can coexist with a missing fact in the handoff.

## Limits

This is the 150-pair five-file subset chosen from the pilot’s 151 retained pairs. One case was held aside to form complete groups. Writers and reviewers used GPT-6.2 Sol. Grouped files overlap between tickets, so do not treat 300 decisions as independent. The suite is exploratory and task details are invented. It is suitable for comparing runs with the same material. Results do not measure real product impact or authorize external actions. The records and answer key are combined in `cases.jsonl` for reproducibility. Never send that file to a model being tested. The file is public, so a model trained after its release may have seen the answers.
