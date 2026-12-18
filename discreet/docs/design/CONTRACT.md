# Minimum memory contract

**Discreet design · Codex synthesis, 13 Dec 2026 · revision 2 after ten review rounds · proposed, unbuilt.** [Design](DESIGN.md) · [Contract](CONTRACT.md) · [First slice](FIRST-SLICE.md)

## Storage choice

The prototype supports SQLite and PostgreSQL. For SQLite, use one database per installation, one trusted writer, WAL and full synchronous durability. Each installation keeps its own store and keys. Keep operational work and its history in the same database. State the backup and restore guarantees, including the acknowledged loss window and stricter handling for stops and refusals.

Test queue lag on backfill, peak interactive edits and backup recovery. If the SQLite writer cannot serve corrections during import with bounded delays, compare PostgreSQL on the same workload before rollout.

Use relational links for lineage. Start with direct references, typed lookups and local text search. Treat semantic retrieval as an optional candidate source to test on mixed-language and paraphrased requests. Do not add an independent graph, vector or queue service to the first slice. They would add more places for an acknowledged restriction to lag.

## Six logical records

These are internal roles. Map them onto existing product records where possible. The additional controls below take precedence over earlier proposal wording. Each identifier belongs to its installation. Record effective times with the source zone, precision and an exclusive end. Unknown time stays unknown.

| Record | Required content |
|---|---|
| Source version | Connector or channel, upstream identity and version, event kind, occurrence and capture times, actor, speaker uncertainty, subject, voice, payload reference, purpose, audience, retention |
| Claim version | Subject, typed field, value, applicability, valid interval, commit revision and time, state, predecessor, authority, confirming act |
| Support | Claim field, precise source version and span, dependency group, original lineage, permitted use |
| Dependency | Consumer version and exact input version, permission revision, rule or instruction version, search coverage and processing version where relevant |
| Current control | Per-field heads and revision counters, access and membership versions, source health and coverage, suppression markers and contiguous indexing progress |
| Pending work | Unique operation and input-version key, lease, retry state and completion result for rebuilds, cleanup and rechecks |

The record of live work, such as a company case, remains the authority for action state. A summary, an AI suggestion and a delivery receipt are different record kinds. No number of copied suggestions establishes an independent fact.

## Internal calls and failure semantics

| Call | Inputs | Output or failure |
|---|---|---|
| `apply` | Verified origin, operation ID, subject, field, expected revision, evidence spans, effective scope, change | Committed revision and affected decisions. Replay the same operation idempotently. Reject an operation ID reused with different content. |
| `resolve` | Verified caller, purpose, destination, work ID, field, effective time, knowledge cutoff, minimum revision | Current permitted support with provenance, or a typed missing, disputed, stale, restricted or unavailable result. Never serve a snapshot below the required revision. |
| `assemble` | Same scope, request, live work revision, required fields, token allowance | Bounded claims with evidence, applicable exclusions, missing fields and private dependency references for revalidation. |
| `validate` | Prepared output, exact recipient and content digest, authority, expected revisions, proofs, approval ID | Permit one authorized transition, require a fresh decision, or hold. The product's existing sender owns dispatch. |
| `withdraw` | Authorized subject or source, reason, request ID, affected scope | Block access or use first, register durable cleanup and report separate progress for live removal and physical erasure. |

Caller, scope, origin and approvals come from trusted product code. The model may propose a subject and quote. It cannot manufacture a pass, attest its own inference, widen a grant or set an effect to delivered.

### Write path

1. Resolve stable object identity. A shared display name is insufficient. Verify the actor can issue this kind of change and that the evidence belongs to the authorized turn. In a personal installation, validate the complete assertion, independently bound target, first-hand spans and exposure. See additional controls 01 and 10. In a company installation, distinguish a source revision, a dispute, a published learning and an approved rule.
2. In a personal installation, stage the change on the active attempt. Mark exposure before any untrusted material reaches the turn. Serialize exposure and finalization on the same turn revision. In the winning outcome transaction verify epoch, attempt, turn revision, exact spans, cumulative exposure and any required approval again. A cancelled attempt discards its proposed write. A later tool return cannot enter a finalized turn.
3. In a short transaction, lock the affected heads in stable order on PostgreSQL or serialize through the single SQLite writer. Compare expected field revisions. Merge compatible independent patches. A stale same-field patch needs a fresh decision. Retain legitimate conflicting testimony as disputed.
4. Append new versions, close only overlapping intervals, advance affected heads and invalidate dependent current results. A return from A to B to A is three occurrences. A later correction about yesterday changes the answer for yesterday as known now. It leaves the answer as known yesterday reproducible where still permitted.
5. Persist a durable rebuild request and advance an ingestion cursor only with the corresponding records. Block stale reads immediately by checking the heads and withdrawal controls, even before every dependent row is visited. Acknowledge after commit and applicable durability checks. Make the revision visible to every eligible next read.
6. Rebuild outside the transaction. Register every covered source, subject and time range, even an empty range. A capture, edit, coverage change or withdrawal advances the affected range revision. At publication atomically compare the range revisions as well as all source, authority and processing revisions. Discard obsolete results. A failed index must not revive a retired fact, and a failed worker must not erase the original.

### Reads and memory budget

Resolve current access at source before ranking, including history, summaries, saved model sessions and caches. Historical requests still use today's permissions and erasure state. A personal installation keeps each fact at least as private as its most private source. A company installation requires every source within a joint support group. A different independent group can justify a newly computed field within its own audience. Never strip a citation from restricted prose to make it public.

Keep restriction reasons inside trusted code. Except for explicit product cases such as an owner unlocking a chat, make hidden-source and absent-source outcomes observationally equivalent to the model and caller, including counts, suggestions and citations.

1. Resolve the work and the exact field under discussion. Load the required product rules and confirmed standing instructions outside the search quota. The current job’s unresolved inputs have priority over a prediction of the next question.
2. Read governing facts and exclusions by key in one consistent snapshot. Include open obligations, proof of prior actions and known blockers. Load the plan for priority questions and scheduling only. Bind plan revisions to selection, never to unrelated execution or delivery. Inspect edits since the last checkpoint. If necessary, ask a targeted clarification.
3. Search only eligible candidates. Merge indexed matches with eligible recent revisions after the last contiguous watermark. Check negative findings against the searched scope, interval and coverage. A missing index, expired sync cursor or known capture gap cannot prove absence.
4. Rank evidence that completes an answer before redundant matches. Use exact identity and applicability first, then text relevance, with stable tie breaking by source revision. Add the correction, counterevidence and exceptions even if an older record scores higher. For an unexpected question, reopen permitted sources for the newly required fields.
5. Trial a 4,096-token retrieval allowance in evaluation only. Compare with smaller budgets and full authorized evidence. First subtract instructions, required conversation, tools and output reserve from the engine window. Use the smaller of the remaining capacity and this allowance. If mandatory inputs do not fit, use a permitted capable engine under existing selection rules or hold. Never silently truncate. If required evidence does not fit, split the decision or hold it. A forecast cannot evict an active obligation. Never omit a governing exception to fit.
6. Validate the reader's proposed claims against the permitted references, state, speaker and date. Verify operational claims separately. A reference check alone cannot establish semantic support. Expose uncertainty and keep consequential ambiguous actions pending. A restricted response must not reveal the existence of a private correction. Preserve a personal installation's owner-only locked-chat response.

If optional lookup is slow, a personal assistant can continue with its own conversation and say what could not be checked. If required instructions or grant state are unavailable, block dependent conclusions and effects. A company installation stops reads and actions when the scope check is unavailable.

### Before anything leaves

An input can change after preparation, while approval waits, or after the last local check. Record the dependencies actually read, plus relevant field and range revisions for missed additions. Include audience, purpose, rule versions, output digest, destination and current work revision. Revalidate before exposing a result to a model, persisting a shared artifact and releasing a draft.

Record the earliest relevant time boundary, including future rule starts, exception ends, evidence freshness and grant expiry. At every exposure and release check trusted time as well as revision IDs. Recompute the decision at a crossed boundary even when no record changed. Uncertain time blocks dependent work.

Keep one logical occurrence ID across every draft revision and retry. An unresolved prior handoff blocks release of its replacement even with a new digest or approval. Reconcile it first or obtain an explicit human resolution of possible prior delivery.

At dispatch, serialize competing changes and the local claim to send. Compare all relevant revisions and bind the exact authorization to one effect. Use the existing sender, current lease and delivery key. Immediately before handing the effect to the channel, recheck current STOP, permissions and the product's release conditions. A reservation is revocable. The existing sender uses one local coordinator for restrictions, corrections and the final irreversible channel handoff. Record the attempt durably before it can escape. Under the same fence, revalidate and initiate the handoff as one ordered operation. No worker may send later on the strength of a previous check. If the adapter queues locally, the coordinator must own that queue through the last cancellable point. A restriction that wins cancels the reservation. Record the winning order. Do not wait for a remote receipt inside the fence or hold a database transaction over network calls.

A correction that wins before release invalidates the old decision. Rebuild it. A correction after the channel has accepted the action cannot unsend it. Between irreversible local handoff and remote acceptance there is no general atomic guarantee. Treat an interrupted or indeterminate handoff as unresolved. Reconcile before retrying, and require human review if no reliable receipt is available. Never count a local queue entry as delivery.

In a company installation, keep the existing order of release checks. New evidence validity cannot bypass STOP, allowed recipient, rate limits, budget or human approval. In a personal installation, existing access, confirmation and proof requirements still apply.

### Withdrawal, retention and restore

A permission change restricts a reader. A supersession changes current truth. Publication withdrawal ends the use of a lesson. Erasure removes data under applicable retention rules. Track them separately. Invalidate stale prompts, caches, drafts and resumed jobs. Replace restricted model sessions before reuse. A new reader can use only surviving, newly authorized fields.

In a company installation, distinguish ending one watch from disconnecting a mailbox. On disconnect, immediately close the connection to use, block dependent work and register mandatory removal tasks in the same transaction. Track cleanup through dependent stores and retry across restarts. Pause on unknown connectivity. Recompute independent fields before resuming. Maintain content-free withdrawal state outside the restored snapshot where allowed. Serve nothing affected until that state and current grants reconcile. Start restored installations with dispatch disabled. Fence the old sender and reconcile independently durable STOP changes, consumed approvals, dispatch attempts, withdrawals and current grants. Where the intervening history cannot be established, mark pending deliveries indeterminate. Lifting STOP never releases held work automatically. Do not claim physical erasure from backups, external deliveries or model providers without evidence.

## Additional controls after ten review rounds

Codex adjudication, 13 Dec 2026. The reviewers were GPT-6.3 Astra, Claude Fable 5.2 and Gemini 4 Neon. Applicable to the offline design only. Any policy delta remains provisional.

### 01 · Verify the assertion before changing state

Neon and Fable found a transcription gap. Astra found a negation gap. Accept both risks. An exact quote proves origin, not meaning. Preserve the whole assertion, speaker, medium, target, negation, condition and time. Only a clear direct assertion may supersede. Check narrow typed commands against explicit fields in trusted code. When wording, speaker or interpretation is uncertain, stage a proposal. Confirm the rendered change bound to subject, prior revision, value, scope and expiry through the product’s existing verified channel. Never allow quoted, forwarded or meeting content to self-confirm.

Proposed safeguard for a personal installation: require a bound read-back confirmation for a machine-heard change before committing it. Preserve the prior head and hold only the dependent action when a credible correction is unresolved. A clear typed correction still commits with the winning turn. A denial of a move leaves the venue and prior draft intact. A misheard room never becomes confirmed. The other meeting continues.

### 02 · Resolve occurrences independently of arrival

Neon and Fable found stale replacement by arrival. Astra found stale retraction. Accept both. Before field resolution, bind identities to installation, source object and occurrence. Never join on a name or identical text. Preserve identity mapping revisions so a split invalidates the affected assignments and triggers scoped recomputation.

Within one authoritative lineage use its version order, otherwise a trustworthy effective order for comparable assertions. Recompute affected half-open intervals. Keep late A before B as history. Retraction names exact occurrence and interval, never the current head by default. Missing predecessors wait behind a coverage fence. Unknown order or incompatible authorities cause a dispute. A newer authorized retroactive correction must explicitly target its affected period. Preserve the original recorded-time view. Replay A, retract A, reassert A in every delivery order including restart. The new A survives. Without reassertion, A is gone.

### 03 · Apply access to every exposure

Accept Neon’s routing and Fable’s historical-context findings. The scope check includes actor assurance, purpose, audience, source sensitivity, destination and permitted model route. Carry the most restrictive labels through derivation. Revalidate label and policy revisions before every exposure, including a larger engine, cached prompt or replay. A company installation treats unknown classification as sensitive. Use the proposed in-app step-up and permitted private route. Keep the separate external-agent boundary explicit and disable sensitive exports in the pilot pending policy review.

For an earlier public A privately corrected to B, suppress A as current even in the thread, summary and prior-session context. Do not disclose B, the reason, author or private source. Compare against the same public history with A withdrawn for an unspecified reason. Prior public knowledge cannot be erased from people. For never-public data retain the absent-source control. Astra’s aggregate example requires broader permissions than default. Keep aggregates subject to every contributing restriction. No aggregate declassification, subtraction queries over hidden rows or new publication exception in this slice.

### 04 · Fence missing rows and acknowledged retirements

Accept the three concurrency gaps as design requirements, not measured database bugs. Neon’s empty-range race and Astra’s delayed promotion require a common lock even for the first event. Materialize deterministic scope and effective-day guard rows before taking the snapshot, including empty days. Lock guards in stable order on mutation and publication. Bind workers to a consistent snapshot of content and guard revisions. Every visibility transition, including first confirmation, reclassification and identity changes, bumps the relevant guards with the write. Use a scope-wide guard for unknown or unbounded periods. Reject an obsolete blank summary, preserve an unrelated day.

For Fable’s restore case in a personal installation, propose extending its existing narrowing protections. Record a content-free, independently durable minimum generation for the retired field and its dependents before acknowledging a correction. Use a restore epoch to avoid revision reuse. If unavailable do not claim durable acceptance. Restored fields behind a marker stay unusable until recovered or reconfirmed. Missing or incomplete markers fence the affected scope. The acknowledged backup loss window can still lose replacement content. In a company installation, persistence of suppression metadata remains subject to permission.

### 05 · Prove coverage separately from truth

Neon and Astra identified incomplete positive evidence. Fable identified session compaction. Accept all three. For every decision, declare required fields, whether a value, a complete set or absence is required, and the authoritative scope and parts to cover. Trusted code returns per-field coverage (complete, partial, unknown) with cutoff, failure state and revisions. An empty or nonempty search result alone proves neither completeness nor absence. Reopen missing permitted parts, or label the limited answer and hold dependent completion. No generic waiver. Keep undisclosed IDs and counts private.

Treat prior session text and summaries as locators. Require current-packet support or a fresh authorized lookup for material claims. If compaction or session reuse breaks that binding, reconstruct the packet or hold. A verified 47-unit count can still be reported. A missing seal in an unprocessed attachment prevents an exhaustive list of defects. Test the same condition after compaction and after reindexing.

### 06 · Prevent lessons from widening silently

Accept Neon’s retired guidance and Astra’s semantic drift risks. In a company installation, a rule approval pins input definitions, units, connector mappings, scope, examples and near misses. Coaching and learned guidance reference applicable rule versions or an explicit nonoperational scope. Retiring the parent or changing field meaning suspends affected guidance and dependent automation until re-tested and reapproved. No fallback to a retired policy. Preserve unrelated work.

Fable’s instruction conflict requires an explicit product resolution. Preserve private owner words, separate the behavioral directive from its source. Apply audience-safe structural constraints in code across engines. A sensitive semantic instruction needs an owner-cleared projection for its intended audience. In its absence hold dependent behavior and resolve privately, without hinting at the source. This is a proposed clarification of the same-turn requirement for clear authorized instructions, not permission to disregard it. Test private rationale absent, group length constraint enforced, ordinary inquiry distinguished from a confirmed dispute.

### 07 · Carry obligation and exposure across jobs

Neon and Astra both demonstrated cross-job duplication. Adopt Astra’s narrower identity. Allocate the root commitment once, enforce a unique reservation per installation, commitment, recurrence instance and intended effect slot across all workers. Derive it from the originating authorized work, never text, recipient or job ID alone. Copied plans, retries, changed content or destination and restarted jobs retain that identity. Require explicit new intent for an independent occurrence. Race two jobs fulfilling one reminder and verify a separate identical request can still deliver.

Accept Fable’s checkpoint risk. Persist cumulative untrusted exposure and lineage on work and every derivative. A resume or copy inherits the union before any authorization check. A generic continue cannot cleanse it. Require the specific existing approval when applicable. A clean checkpoint remains clean.

### 08 · Fence recovery and bind proof to the attempt

Accept all three. Following an inbound gap, Fable’s backlog barrier holds affected releases until reliable catch-up through a recorded cutoff, or a trusted recovery procedure establishes safety. Process STOP first and revalidate. A stop the provider has not delivered cannot be guaranteed.

Neon’s crash case requires durable independent evidence of the reservation, spent approval, installation epoch and attempt before irreversible handoff. Fail closed if durability is unavailable or prohibited. Cancel unsent local buffers and disable blind adapter retries. Do not promise cancellation after irreversible handoff. Astra’s receipt rule binds each proof to the immutable attempt, destination, exact content and provider reference. A late A receipt can never close replacement B. Require reconciliation of all unresolved attempts. Human intervention acknowledges risk, it cannot prove nondelivery. Test crash, buffered STOP and late proof separately, plus a clean distinct send.

### 09 · Close deletion paths beyond the primary store

Accept Neon’s single-item restore, Fable’s regression fixture and Astra’s late staging write. On deletion, bump an authoritative withdrawal generation and fence old readers and writers immediately. Require a permitted minimal suppression record outside restorable snapshots for a restore-safe acknowledgement. Otherwise keep the affected source offline across restore and replay until a trusted exclusion boundary can be established. Check suppression on ingestion, replica reads, processing and backup. Retire dependent correction tests and queues. Guard every durable write including scratch, logs, staging and exports. Drain or fence obsolete leases and sweep again before certifying cleanup. Report backup expiration separately. Never claim that logical unavailability erased external copies.

Exercise an individual withdrawal while its mailbox stays linked. Resume a stalled worker after the sweep, restore an older backup, retry intake and run tidy-up. Require no suppressed text or regression input, no stale replica access and no re-import. Keep unrelated permitted work and tests alive.

### 10 · Gate the experiment on observable checks

All three reviewers rated the offline slice conditional and deployment on hold. Accept Neon and Fable’s warning that the proposer cannot certify its own intent parsing. Bind auto-commit to an independently resolved work reference, restricted affirmative grammar and a unique target. For negations, questions, quotes, ambiguous scope or conflicting targets do not auto-replace. Confirm the exact proposed change only where intent to change remains plausible. Known denials leave the current value untouched. Return a scoped commit receipt. Preserve the same-turn requirement for clear authorized instructions and measure false holds on ordinary clear language.

Accept Astra’s test control. Require an adversarial proposer, deterministic barriers and independent recorded order. A missed interleaving is invalid, never a pass. Kill the writer before cleanup in crash trials. Confirm that two workers actually saw the same outstanding commitment before releasing the barrier, then require one effect and a successful independent control.
