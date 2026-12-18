# Discreet architecture · index milestone

Codex, 16 Dec 2026. The scope is one engine with a separate installation for each person or company that uses it. This milestone concerns shared capabilities. It contains no application-specific policy and no live data. Only synthetic fixtures are in scope.

## Decision

A directory rebuilt only on a timer needs an additional path to prevent stale entries during a delay. Recomputing it from every text at each read made the pilot simple but forced unrelated work through the decoder. Use transactional subject and dependency pointers with a rebuildable, value-free directory. New entries without a compact header remain queryable immediately. Start with two hours as a configurable maximum delay for routine compaction when the worker runs. An explicit major batch flushes its subjects immediately. Corrections and standing procedures take that path automatically. Refresh is local, single-writer and idempotent. No separate hosted database or generative service.

```text
trusted host / one installation
  record -> validate evidence -> atomic log + subject and support pointers
        |                           |                     |
        |                unprojected tail         compact headers
        |                           |                     |
        +-- major commit or scheduled maintenance ---------+
                                    |
  view + effective time -> current scope and evidence -> ordered topics
      missing or hidden -> same empty result               |
      no visible topics -> empty page                      |
      read failure -> exception, no absence claim          |
                                          choose topic / follow typed links
                                          required fields + optional search
                                          recheck evidence -> packet or hold
```

## Boundaries and timing

Only the host determines identity, destination, routing, permissions, effective time and major events. The installation owns the index. No cached per-reader answers. Hidden rows never contribute returned metadata, document frequencies or ranking. Head-only reports and publications retain their separate department interface. The general directory never exposes a private contribution as a topic in someone else's space. Time of validity and revision known at a past cutoff are independent from maintenance time. A directory timestamp is no proof of source freshness.

A scoped lookup starts with the subject, follows dependencies recursively across subjects and includes superseding records before applying visibility. All are read in one transaction. Each explicit graph hop must be visible. An unrelated subject stays out of the candidate set. The second read after scoring must repeat the same checks. A change to required evidence invalidates the packet. Unknown evidence remains unknown.

| Event or failure | Behavior and check |
|---|---|
| Write then refresh | New committed rows are available immediately. The worker may compact them. |
| Refresh then write | Late input remains in the live tail. A new correction cannot be displaced by a worker. |
| Partial batch or failed refresh | Transaction rolls back. No ghost topics. Retry the operation. |
| Older pilot database | Backfill transactionally. Idempotent reopen leaves visible results unchanged. |
| Grant, withdrawal or interval transition | Read current controls even when revisions and cached headers agree. No stale fallback. |
| Lost original or ambiguous support | Omit unsupported evidence. Conflicts keep the existing explicit error. |
| Invalid input or unavailable database | Reject invalid arguments. Propagate storage errors. Never silently widen scope. |

## Proof and next steps

Use real SQLite and local PostgreSQL for lifecycle tests, including cross-topic chains and concurrent reads. Compare indexed and unindexed results on synthetic data. Measure decoded payloads, keep the existing action and approval tests, and exercise the same API with three isolated examples. Defer semantic extraction, policy-specific inference, credentialed connectors, live effects, physical erasure and restoration until independently proven. Future retrieval experiments will compare calibrated ranking and complete evidence on unseen tasks.

## Implementation and rollout

Codex, 16 Dec 2026. This is the first offline milestone. No product layer, account access or rollout is implied.

1. **Now · index and evidence.** Each committed record gets a subject locator. Dependency arcs point from derivative to parent and from predecessor to successor. The latter lets a hidden correction suppress an old answer in a different subject's evidence chain. These traversal arcs are distinct from user-facing semantic relations. Use one database snapshot per read, with a fresh scoped read after optional ranking. Ingest and maintain through the same trusted writer. Compilation of compact headers removes body and speaker from the projection. The unprojected tail is still visible. A backward clock jump cannot make new data invisible.
2. **Next · lifetime and purpose.** Keep business validity distinct from authorized retention. Design typed, versioned optional bodies, allowed uses, origin, evidence and access dependencies. Before processing real data, demonstrate that revoked grants block derived reads and queued jobs, including restore, and verify actual purge through every copy. Test consent as a required dependency wherever a product demands it. Product policy stays outside the engine.
3. **Next · evidence quality.** Compare exact graph paths with lexical, dense and hybrid retrieval at the same evidence budget on novel cases and paraphrases. Measure whether all necessary evidence survives, as well as whether the later action follows the correction and leaves its near miss alone. Include the cost and time of ingest and reconstruction. Keep prediction separate from demonstrated knowledge.
4. **Later · learning.** Record proposals separately from confirmed facts. Evaluate transfer, expiry, rollback and contrary evidence on unseen tasks before using learned procedures. Each application decides how to authorize adoption.
5. **Integration gate.** First compare isolated adapters with the same replay contract and synthetic histories. A stale or unauthorized disclosure, lost withdrawal or duplicate delivery stops integration. This suite alone cannot establish production safety.

### Freshness contract

Record IDs and source IDs are installation-local. The coverage marker tracks the log revision through which routes have committed. A mismatch triggers a full authoritative read, with backfill under the writer lock on opening or writing. Normal refresh cannot overtake a correction. The index is a local derivative, without a separate replica. Its coverage check assumes transactional integrity and does not detect arbitrary manual deletion of individual internal edges. A manual rebuild is required after such corruption. Running older binaries concurrently is unsupported.

Queue time controls compaction only. Visibility uses the requested effective time and current access on every read. No change to grants, source blocks or clock alone needs a new embedding or scheduled pass for exclusion. The dictionary of subjects is derived inside trusted code. It has no user-facing stale-data timestamp, ranking history or generated prose. An empty result makes no claim about whether someone learned a concept. A topic can expose multiple relations of one kind. A proposed connection or confidence estimate cannot establish mastery.

### What stays outside the engine

A personal assistant can use the index to resume unfinished work. A company can keep separate head-only department evidence and human-controlled publication. A learning app could use subject links as a private overlay on a separately versioned concept map. Publishing a map, inferring mastery, verifying a parent, age-specific rules and jurisdiction-specific retention belong to the application, not the engine. The sample uses fictional records only. No example shares a database with another.
