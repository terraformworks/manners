# Conflicting updates

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Agent Memory (agent-memory)

Git-versioned Markdown sections supply budgeted recall, and proposed edits retain the file or section state they target.

In v0.6.1 deleting a targeted section makes that proposal’s rebase fail with unresolvable drift, even when force is enabled.

[Tool](https://github.com/xChuCx/agent-memory) · [Code](https://github.com/xChuCx/agent-memory/blob/45f80b7240302709bad1b1b8e3479e4ba51fa55b/internal/memory/rebase_test.go#L165-L180) · 2026-09-23

## CROW LLM Wiki

Journals incoming agent memory and files it into linked Markdown notes with supporting passages for recall.

Upgrading a 1.x wiki to 2.0.2 creates no update links between notes already filed in 1.x. Reindexing makes old notes searchable. Only new filings can add update links to them.

[Tool](https://github.com/crow-hq/llm-wiki-v2/blob/61077a3196a30ddc09bde1e8084be2775f0e2a12/README.md#L24-L36) · [Documented](https://github.com/crow-hq/llm-wiki-v2/blob/61077a3196a30ddc09bde1e8084be2775f0e2a12/docs/upgrading.md#L58-L71) · 2026-12-11

## graph-memory/graphmemory

Stores editable project notes linked to tasks, skills, documents and code for search and traversal.

In 1.9.5, omitting the expected version from a note update leaves the submitted fields unguarded. A stale client can overwrite a newer value for one of those fields.

[Tool](https://github.com/graph-memory/graphmemory/blob/132c84bf9d95edaf1eb5f7cd2f632307d0a97fe7/docs/concepts-knowledge.md) · [Code](https://github.com/graph-memory/graphmemory/blob/132c84bf9d95edaf1eb5f7cd2f632307d0a97fe7/src/graphs/knowledge.ts#L126-L151) · 2026-03-31

## Khala

Agent notes become scoped Markdown records with Git history and permission-filtered recall.

In v0.4.0 agent-wide undo skips a record if its current blob differs from the last targeted blob or its own intervening history contains a commit outside the target set. The targeted change can remain in the record.

[Tool](https://github.com/shuiandy/khala) · [Code](https://github.com/shuiandy/khala/blob/aba5a5fc4c13ac55549f3b931d96a01e9d3749a5/khala/undo.py#L25-L64) · 2026-10-09

## kscscafe Agent Memory Server

SQLite persists facts, procedures and episodes for long-lived agent personas.

In the 8 August 2026 snapshot, automatic promotion of an eligible non-Codex proposal can overwrite an existing key without checking its established owner. The value changes while the owner label stays.

[Tool](https://github.com/kscscafe/agent-memory-server) · [Code](https://github.com/kscscafe/agent-memory-server/blob/b2cdaf8ef492d38e6ec808bb026878d9abac2c12/pending_approver.py#L38-L96) · 2026-08-08

## Letta Code

Persists editable agent context in Git-backed MemFS and can synchronize attached shared memory repositories.

In 0.34.98, overlapping uncommitted edits can block an incoming fast-forward. The live memory checkout keeps the local edit and the incoming memory remains absent until synchronization succeeds.

[Tool](https://github.com/letta-ai/letta-code/blob/17026e2fb2f4b04127477230577a0d5ad11e155d/README.md#L19-L24) · [Code](https://github.com/letta-ai/letta-code/blob/17026e2fb2f4b04127477230577a0d5ad11e155d/src/agent/memory-sync.ts#L341-L362) · 2026-12-08

## Letta V1 shared memory blocks

Attaches a persistent mutable block to several agents and renders its contents into their context.

In the legacy V1 API, concurrent full rewrites of a shared block are last-writer-wins. A later rewrite can replace another agent's update.

[Tool](https://docs.letta.com/v1-sdk/memory/memory-blocks) · [Documented](https://docs.letta.com/v1-sdk/memory/shared-memory#concurrency) · undated

## Mainline

Persists Git-linked decisions and intent records that coding agents read at startup and during preflight.

In 0.6.1, team preflight can block when a still-proposed intent on the same branch names a different commit and overlaps files in the current work.

[Tool](https://github.com/mainline-org/mainline/blob/49372d1b8d8200b1bf18c46f31955f15eb19c124/README.md#L74-L99) · [Code](https://github.com/mainline-org/mainline/blob/49372d1b8d8200b1bf18c46f31955f15eb19c124/internal/engine/preflight.go#L295-L380) · 2026-12-11

## Mastra Memory

Persists observations and resource-scoped working memory that multiple threads can use.

In Memory 1.39.1 with PostgreSQL, concurrent thread-scoped Observers overwrote one resource-scoped JSON document. The reporter retained both edits in zero of ten concurrent runs and five of five sequential runs. No released fix was verified.

[Tool](https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/packages/memory/src/processors/observational-memory/working-memory-extractor.ts#L38) · [Reported](https://github.com/mastra-ai/mastra/issues/28993) · 2026-10-30

## memd

Persists scoped notes in local or Git-backed directories for agent search and linked recall.

At 113798b, a connector work-branch merge keeps the connector side of conflicting hunks. If an upstream correction overlaps a connector edit, a successful flush can leave older wording on that connector branch.

[Tool](https://github.com/debkosh/memd) · [Code](https://github.com/debkosh/memd/blob/113798b2e3e9912a70dd896bf3db0d07c6c600d7/server/internal/storage/git.go#L376-L397) · 2026-12-07

## Memnest MCP

Stores graph memories, embeddings and conflict decisions for later recall and review.

In 0.32.0, submitting unrelated review groups as one keep-separate list records verdicts across groups and can suppress future flags for unreviewed pairs. The explicit pair input records only nominated pairs.

[Tool](https://github.com/arunkumars-mf/memnest-mcp/blob/3eeb9127aa1e8f3a278dc54bc2bb03ea05b64de5/README.md#L156-L205) · [Documented](https://github.com/arunkumars-mf/memnest-mcp/blob/3eeb9127aa1e8f3a278dc54bc2bb03ea05b64de5/src/memnest_mcp/server.py#L4221-L4250) · 2026-09-16

## Memoro 2

Stores conversation transcripts and reminder state on the phone for later voice recall and scheduled reminders.

Using authored ground-truth transcripts, the study team reported correct final reminder state in three of five cases where commitments changed across conversations.

[Tool](https://arxiv.org/html/2611.41402v1) · [Reported](https://arxiv.org/html/2611.41402v1#S4.SS4) · 2026-11-30

## Mnemoverse

Authored memories persist in private domains or shared rooms for ranked recall.

MCP 0.18.0 exposes atomic supersession outside shared rooms. A room write with a nonempty supersedes list is rejected, so a separately written correction can remain alongside the original.

[Tool](https://mnemoverse.com/docs/api/reference) · [Documented](https://mnemoverse.com/docs/changelog#_0-18-0-2026-11-13) · 2026-11-13

## Nomi.ai

Uses editable Mind Map summaries and associations alongside detailed memories in later conversation.

Editing a Mind Map entry leaves the underlying memories unchanged. Locking the corrected entry prevents automatic edits to the map and leaves any conflicting detailed memory in place.

[Tool](https://nomi.ai/updates/mind-map-2-0-bringing-nomi-memory-into-view/) · [Documented](https://wiki.nomi.ai/index.php?title=Correcting_Mistakes_And_Editing_Mind_Map_Entries&oldid=989) · 2026-08-23

## notionmemory

Notion stores agent memories and local BM25 proposes candidates for live verification.

If marking a previously active page superseded fails after creating its replacement, v1.6.2 returns the new memory ID and a supersession error. Both pages can remain eligible for recall.

[Tool](https://github.com/legojeon/notionmemory) · [Code](https://github.com/legojeon/notionmemory/blob/60a48f2a568bd817a1081e6813c64ddfe9e85dc6/notionmemory/skills/memory/store.py#L143-L224) · 2026-09-17

## Pydantic AI

Applications serialize typed requests and responses and supply the saved history on later agent runs.

Historically, dynamic system-prompt reevaluation could mutate shared history and send another concurrent run's prompt. Version 2.55.0 fixed this path on 2026-10-09. The patch excluded suspended-run resumption.

[Tool](https://pydantic.dev/docs/ai/core-concepts/message-history/) · [Reported](https://github.com/pydantic/pydantic-ai/issues/9622) · 2026-10-02

## Semantic Memory MCP

Editable SQLite notes supply vector chunks and full-text entries whose ranks are fused during recall.

In v1.0.8 a metadata-only edit can restore old text if another connection commits a text correction after the edit reads the row and before it writes. Its write skips reindexing, so search indexes can retain the correction.

[Tool](https://github.com/Michael-Logies/semantic-memory-mcp) · [Code](https://github.com/Michael-Logies/semantic-memory-mcp/blob/45d47df085cada501e35123496a48b3e875fdcef/memory_server.py#L895-L925) · 2026-12-12
