# Memory that survives the next decision

**Discreet design · Codex synthesis, 13 Dec 2026 · revision 2 after ten review rounds.** [Design](DESIGN.md) · [Contract](CONTRACT.md) · [First slice](FIRST-SLICE.md)

**Memory architecture proposal · 13 Dec 2026 IST · Codex synthesis of five independent architecture reviews.** GPT-6.3 Astra, Claude Fable 5.2 and Gemini 4 Neon then reviewed it in ten rounds. This is a proposal, and nothing in it is built beyond the offline prototype described in [ARCHITECTURE.md](../ARCHITECTURE.md).

## The central choice

Keep enough evidence to answer a question nobody predicted. At the moment of use, reconstruct just what this person can use for this decision. When something changes, invalidate what depended on it and preserve unrelated work.

**Share a contract and tests across personal and company installations.** Each installation keeps its own store, identities, keys, enforcement and release path. A shared cloud memory service would introduce a new place where personal and company data could meet. The first version needs no such service.

### Why this is the first design to try

In the [13 Dec Codex handoff study](../EXPERIMENTS.md), short notes answered 86–88 of 300 unexpected follow-ups correctly. Full evidence answered 296. Telling the writer the follow-up in advance raised that score to 291 but reduced correctness on the original action. This was a synthetic test with one model family. It establishes no improvement on a live product.

A concrete example is case 03-6C. The writer kept the rule about the order of fields but lost **47 units** and **scuffed label**. The next assistant knew how to format a ticket it could no longer fill. Under this proposal a handoff carries the inspection reference, the unresolved ticket and the governing rule revision. Before drafting, the reader reopens the permitted inspection. If the source cannot be read, the ticket remains incomplete.

## What holds what

| Question | Personal installation | Company installation |
|---|---|---|
| What was said or observed? | Masked originals and append-only records, with speaker and place | Company event log under retention policy, with source version and permitted purpose |
| What currently holds? | Evidence-backed beliefs and explicit standing instructions | Typed business fields, disputes, accepted learnings and approved rules |
| What work is live? | Promises, turn revisions, effects and proofs | Cases, pending drafts and delivery records |
| What helps find it? | Search, summaries, topic references | Search, field links and permitted projections inside the company installation |
| What may leave? | Access and release checks on the current turn decide | A scope check controls access. An approval check controls release. |

**Panel verdict, 13 Dec.** All three additional reviewers require evidence that trusted checks can reject a wrong proposal before relying on the offline experiment. Live deployment remains on hold. The amendments in the [contract](CONTRACT.md#additional-controls-after-ten-review-rounds) govern this revision.

## Five operations

1. **Capture.** Record the source event once, its author, the person it concerns, where it came from, who may use it, effective time and when it arrived. Preserve the difference between a direct statement, a quote, a machine transcript and an inference. A duplicate delivery is harmless. A real reassertion after a reversal is a new occurrence.
2. **Correct.** Resolve the affected subject, field, audience, situation and time. Commit an authorized change, retire the overlapping old value, advance its revision, block stale derivatives and queue rebuilding together. Acknowledge after commit. An indexer can be offline during this operation. A suggestion from an untrusted source stays a proposal. If two subjects fit, ask which one before changing either.
3. **Resume.** An unfinished job carries references to its request, governing instructions, active commitments, open questions, evidence revisions, checkpoint and confirmed effects. Retain separate work identities across interruptions. A summary can locate the work. Completion comes from its operational record and receipt.
4. **Read.** Resolve actor, request, purpose and intended recipients first. Check scope before selecting candidates. Read current work, required instructions, rules, corrections and exceptions by identity. Search for missing supporting evidence. Build a short packet of claims, references, dates, outstanding conflicts and coverage. If a required fact is missing, retrieve that source or identify the gap.
5. **Release.** Revalidate the exact intended action and its dependencies against current permissions, evidence and approval at the last controlled boundary. If anything material changed, withhold that version, reconsider it and request fresh approval when required. A missing receipt after dispatch requires reconciliation. Never assume a retry is safe.

[Implementation contract, concurrency and failure behavior](CONTRACT.md) · [Proposed first test and release gates](FIRST-SLICE.md)

## Personal installation · what it means to learn once

**Owner correction.** In the pilot, a trusted parser binds a direct assertion to an unambiguous subject independently of any model proposal. Stage the complete evidence and publish it with the winning turn outcome. A plausible but uncertain change waits for a scoped read-back. A clear denial leaves the existing fact intact. A cancelled attempt cannot commit a change. Keep the existing additional approval check if the turn has read untrusted material. Preserve any explicit boundary such as this call, this project or until Friday. When an exception expires the underlying rule can apply again. An instruction never widens access.

**Current focus.** Add a dated ordering of selected work to the record of live work. Reference existing promises where they exist. A plan item can remain an unscheduled reference to the owner's message. Mentioning a task creates no new commitment. A direct reply selects its subject. Without a direct link, resolve only a single compatible active subject or ask. A question about something else leaves the selected plan intact. Changing priority alone does not stop independent authorized work.

**Cross-channel continuity.** In the owner's permitted direct contexts, use the same work identity and current instruction revision regardless of engine. Retain conversation and topic boundaries. Never copy private source text to another audience to enforce a preference. A coding worker still gets only its authorized task and named inputs. If those inputs change, the controller holds affected output and creates a fresh scoped assignment when safe.

**Example.** A meeting is announced in Room A. The owner privately corrects it to B. A is retired for everyone. Only the owner can use B in the permitted context. A group asking about the room gets no current location and no hint of the private source. A pending reminder using A stops. An afternoon meeting that independently uses A stays unchanged.

## Company installation · who can teach the company

**Prototype update, 18 Dec 2026.** The [engine](../ENGINE.md#how-the-pilot-works) accepts reports that the host has already classified. A person’s work report enters department memory as an attributed claim visible only to the head. Sharing a corroborated fact with the team requires the head to publish it. The engine does not classify conversations automatically. The per-report confirmation step below was part of the 13 Dec proposal only.

Keep **evidence, guidance, authority and approval** separate. A clerk can report a payment promise. An accounting record can establish the balance. A team lead can accept a lesson. None of these events by itself approves an outgoing message.

| Change | Proposed effect |
|---|---|
| A boss corrects a single case | Update the case and preserve the reason. Explicitly extended coaching may guide future drafts. Anything that changes operational outcomes goes through rule approval. |
| A person offers a team learning | Confirm the exact wording and audience, check that it is shareable, then obtain the receiving head's acceptance. The private conversation stays private. |
| A learning is accepted | It may guide investigation or explain a draft. It cannot by itself decide a release, change a right or override a rule. |
| An authorized person approves a rule | Record its trigger, applicable work, evidence requirements, outcome, exceptions, expiry and superseded version. Exercise a matching and an excluded case before activation. Code evaluates it. |
| Sources disagree | Use the approved field-specific authority and effective interval. If this cannot resolve the issue, hold only work depending on that field and route it to the designated human. |
| A role or source is withdrawn | Block new reads immediately. Invalidate dependent work. Rebuild supported fields from independent permitted sources. Reassignment carries eligible company work, never private conversations. |

**Close the coaching loophole.** Regardless of where a suggestion was typed, changing eligibility, timing, routing, escalation or required proof requires an approved rule. Otherwise a supervisor could silently disable future reminders without ever reaching release approval.

**Example.** The ledger supports an unpaid balance. An email supports a promise to pay Friday. A human approves a reminder containing both. If the mailbox disconnects before dispatch, its date can no longer support the draft. The invoice remains unpaid. The old approval cannot authorize the replacement. Losing network connectivity alone pauses affected work without initiating erasure.

## Open design questions

These are working defaults for offline evaluation. There is no approval request to start live work.

- **A change of focus reorders work.** Only a stop, explicit pause, changed dependency or existing safety rule suspends an independent job.
- **A team lesson is advisory.** Publishing it and approving a binding rule are distinct decisions. A person with both rights may do both in one deliberate interaction.
- **Sole support withdrawn means suspend the lesson.** Continuing requires independent permitted evidence and renewed publication. A human may independently attest a new fact when authorized. A copy or a prior approval alone does not create independent support.

## Panel record

The five reviews covered continuity in a personal installation, authority in a company installation, storage and consistency, retrieval and learning, and safety and evaluation.

Five challenges to the initial draft followed the first memos. See [repairs](FIRST-SLICE.md#counterexamples-from-the-second-review) for the resulting tests. The five Codex architects worked independently on 13 Dec 2026. This synthesis selects a smaller first cut than the combined suggestions. Automated rule induction, a separate graph database, new model training and a universal numeric context budget are deferred. The issue to prove first is whether a changed fact governs the next eligible decision while leaving its near miss alone.
