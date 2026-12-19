# Failed or delayed writes

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Agentra AgenticMemory

Stores typed events and revision edges in a local graph file for search, traversal and supersession resolution.

At revision 9d20fc4, if two CLI add processes load the same graph before either writes, the later full-file rewrite can lose the earlier addition. MCP session save uses a separate lock path.

[Tool](https://github.com/agentralabs/agentic-memory) · [Code](https://github.com/agentralabs/agentic-memory/blob/9d20fc4af3dea32ea9b2f28e490459cdb63c6e28/crates/agentic-memory/src/cli/commands.rs#L84-L109) · 2026-10-02

## AgentScope

The middleware stores Markdown notes and an index that it reads to build later agent context.

In reported 2.0.8 and 2.0.14.dev0 runs, first-use initialization could empty a shared index after another session saved it. An 11 Dec comment reported a local exclusive-create fix awaiting review. No public pull request or release containing it was verified on 12 Dec.

[Tool](https://github.com/agentscope-ai/docs/blob/main/en/versions/2.0.4/building-blocks/long-term-memory.mdx) · [Reported](https://github.com/agentscope-ai/agentscope/issues/4693) · 2026-12-10

## Alibaba Cloud Milvus Agent Memory Service

Extracts facts, events and profiles asynchronously and recalls scoped memories through keyword and vector search with reranking.

The Mem0-compatible add operation can accept messages while their conversation segment is still open. Extraction waits for a segment boundary, so an immediate search can return nothing.

[Tool](https://help.aliyun.com/en/milvus/user-guide/what-is-an-agent-memory-service) · [Documented](https://help.aliyun.com/en/milvus/user-guide/fast-implementation-of-agent-memory-management) · undated

## Astor Wiki Memory

Versions claims in Markdown and uses a SQLite index for bounded evidence recall.

In v0.2.0, a Wiki write can report stored with an index refresh warning. If the previous index remains readable, indexed recall can still reflect the earlier revision.

[Tool](https://github.com/h104651/openclaw-plugin-wiki-memory/blob/6b951f076f2da032f2b6f2ef5bdd0b4a2a37b954/README.md#L25-L51) · [Code](https://github.com/h104651/openclaw-plugin-wiki-memory/blob/6b951f076f2da032f2b6f2ef5bdd0b4a2a37b954/index.js#L348-L373) · 2026-10-22

## Augment Code Memory Review

The Augment IDE agent proposes workspace memories that can be approved and saved for later sessions.

Augment self-reported that unnecessary or low-quality notes could enter memory and previously had to be audited in the memory file. Memory Review added approval, editing and discard in VS Code 0.542.0 and JetBrains 0.280.0. The release did not measure recall improvement.

[Tool](https://www.augmentcode.com/changelog/memory-review) · [Reported](https://www.augmentcode.com/changelog/memory-review) · 2025-09-08

## B12

Stores coding lessons and checkpoints in SQLite for keyword and vector recall across agent hosts.

In 11.84.0, the mid-session checkpoint writer omitted vectors, so its records were searchable by keyword only. The 9 November main fix attempts to embed newly inserted checkpoint rows and adds session-start backfill for missing vectors. No fixed release tag was verified.

[Tool](https://github.com/dorukardahan/B12/blob/fad7cc1301f3585d88309a67a75ebf69e5ff6116/README.md#L174-L209) · [Reported](https://github.com/dorukardahan/B12/blob/fad7cc1301f3585d88309a67a75ebf69e5ff6116/CHANGELOG.md#L17-L26) · 2026-11-09

## BAI Lab MemoryOS

Conversation segments persist in mid-term memory and selected material becomes long-term knowledge and profile entries.

In the inspected Chroma variant, restarting with a saved nonempty heap reloads list entries. Adding a new mid-term session to that heap raises a type error after the Chroma write and before the metadata save. The repair remained open.

[Tool](https://github.com/BAI-LAB/MemoryOS/tree/587ed7755c7aed179965792830ff1b5ad9a6fa92) · [Reported](https://github.com/BAI-LAB/MemoryOS/pull/81) · 2026-11-27

## BeeAI Framework

The optional TypeScript adapter stores messages in Dakera and injects relevant recalled messages into the local context.

In TypeScript 0.1.31 with Dakera persistence enabled, a store error is logged after the message enters local context. The call can complete without retrying the failed write, leaving later remote recall without that message.

[Tool](https://github.com/i-am-bee/beeai-framework/releases/tag/typescript_v0.1.31) · [Code](https://github.com/i-am-bee/beeai-framework/blob/81e2211fad1885f2bc208139176955c841a210b7/typescript/src/memory/dakeraMemory.ts#L181-L214) · 2026-09-28

## ByteRover CLI V3

Curates project facts into a persistent context tree for later agent lookup.

On Linux CLI 3.16.1, a generated category outside the accepted set caused the fact write to fail. The task and CLI reported success with no facts added. V4 behavior is unverified.

[Tool](https://github.com/campfirein/byterover-cli/releases/tag/v3.16.1) · [Reported](https://github.com/campfirein/byterover-cli/issues/767) · 2026-08-07

## CHOIR

Saves reviewed Slack-derived updates in GitHub Markdown and searches the indexed documents for later answers.

Before the 1 Oct 2026 fix in commit 51e25df, an OAuth-mode restart could leave search working while Apply failed because the workspace file list was empty. The fix loads the list from the mirror.

[Tool](https://github.com/wooogler/choir/tree/51e25dfffb943ba71a24729f630f70fc9763caa5) · [Reported](https://github.com/wooogler/choir/commit/51e25dfffb943ba71a24729f630f70fc9763caa5) · 2026-10-01

## Clarify CRM

Retains emails and meeting records that feed deal summaries and later answers from Rep.

Emails and meetings involving a person linked to multiple deals trigger summary updates on none of those deals, including closed deals. While Summaries is enabled, a deal comment triggers a catch-up.

[Tool](https://docs.clarify.ai/en/articles/13058854-rep-sales-agent) · [Documented](https://docs.clarify.ai/en/articles/12503499-intelligence-settings) · 2026-11-11

## Claude Code Auto Memory

Claude Code saves local project memory in Markdown topic files and automatically loads their index at session start.

A 26 November macOS CLI report with Auto Memory enabled describes full index rewrites leaving only the newest pointer. Earlier topic files survived and lost their startup references. The issue remains open.

[Tool](https://code.claude.com/docs/en/memory) · [Reported](https://github.com/anthropics/claude-code/issues/112411) · 2026-11-26

## Codex local memories

Extracts eligible prior chats in the background and consolidates them into memory files for later Codex sessions.

In a 17 May Windows report on CLI 0.130.0, raw extraction succeeded while consolidation stayed pending and produced no summary for later sessions. The issue remains open. Recurrence on 0.177.3 is unverified.

[Tool](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/memories/README.md) · [Reported](https://github.com/openai/codex/issues/23129) · 2026-05-17

## Convo Memory

Builds contact summaries from eligible calendar-linked recordings and supplies them to later briefs and live call assistance.

A calendar event with five or more invitees contributes nothing to contact memory, even if fewer people attend. Its recording and transcript remain in call history.

[Tool](https://www.itsconvo.com/help-center/convo-memory) · [Documented](https://www.itsconvo.com/help-center/convo-memory) · 2026-09-24

## Copilot Studio Customer Conversation Memory

Retains conversation summaries, open intents, and configured customer fields for later contact-center interactions.

In newest-value mode, a correction that yields no extracted replacement leaves the old field available to later interactions while the prior value remains within the retention window.

[Tool](https://learn.microsoft.com/en-us/microsoft-copilot-studio/agents-experience/memory-overview-customer-conversation) · [Documented](https://learn.microsoft.com/en-us/microsoft-copilot-studio/faqs-memory-customer-conversation) · 2026-11-17

## CortexReach memory-lancedb-pro

Stores scoped text, vectors, and retrieval metadata in LanceDB for hybrid recall.

In the reported 6 Nov 1.1.0-beta.11 checkout, duplicate IDs aborted search-text backfill. The 19 Nov source fix preserves distinct rows. The December source retains the same version label.

[Tool](https://github.com/CortexReach/memory-lancedb-pro/blob/3ef87d96c3743b7afc8fcd0944f2dacb1b5e6488/README.md) · [Reported](https://github.com/CortexReach/memory-lancedb-pro/pull/1032) · 2026-11-19

## Couchbase Agent Memory

Stores user-scoped message and fact blocks with embeddings for search within and across sessions.

Ending a session leaves its blocks searchable and prevents in-place updates, so a later correction cannot edit the original block.

[Tool](https://docs.couchbase.com/agent-mem/current/about-agent-mem.html) · [Documented](https://docs.couchbase.com/agent-mem/current/about-agent-mem.html#session) · undated

## Dayflow

Dayflow turns screen observations into dated activity cards that populate a timeline and supply context to chat.

With Codex CLI in 2.7.2, a new segment after a capture gap could soft-delete an earlier card without replacing it. The fix shipped in 2.7.3 on 21 October 2026. The reporter observed preservation after updating across 2.7.4 and 2.7.5.

[Tool](https://github.com/JerryZLiu/Dayflow/blob/b9480f410eaa9f69627605c97b7983154ea00810/Dayflow/Dayflow/Core/AI/ChatToolExecutor.swift#L130-L163) · [Reported](https://github.com/JerryZLiu/Dayflow/issues/399) · 2026-10-21

## Ensue Memory Network

Persists named values and descriptions for exact-key reads and optional semantic retrieval.

An update preserves the description and leaves embedding regeneration off by default. For a memory embedded from its value, exact-key reads can return the new value while the vector still represents the old one.

[Tool](https://www.ensueto.com/docs/core-concepts/store/) · [Documented](https://www.ensueto.com/docs/api/#update_memory) · undated

## Fathom

Fathom saves transcripts and recaps that Account-Wide Ask searches or analyzes within the user's access scope.

In a 10 November 2026 Business-trial Google Meet test, the initial recap omitted a corrected filing deadline from its cash-flow section even though the transcript captured it.

[Tool](https://help.fathom.video/en/articles/10390017) · [Measured](https://www.testnotes.com.au/fathom-review) · 2026-11-10

## Gemini CLI Auto Memory

Turns eligible transcripts into proposed Markdown memories and skills that can become active after approval.

In v0.73.0, startup extraction excludes the current session and prior sessions with fewer than ten user messages or less than three hours of inactivity. Excluded sessions produce no automatic proposal.

[Tool](https://github.com/google-gemini/gemini-cli) · [Documented](https://github.com/google-gemini/gemini-cli/blob/749d4f22852febf6f7e56cc5005ec052b6faffb2/docs/cli/auto-memory.md#L64-L150) · 2026-12-08

## gmem (git-mcp-memory)

Git stores Markdown memories and SQLite holds a rebuildable embedding index for project recall.

After a successful push and failed SQLite upsert, v0.1.3 reports Indexed as true alongside a warning. Search retries indexing and can fail while the index error persists.

[Tool](https://github.com/tomohiro-owada/gmem) · [Code](https://github.com/tomohiro-owada/gmem/blob/27f9268bbee376b8c7985202b8094bc5f04b56b5/internal/gmem/service.go#L76-L146) · 2026-07-13

## Google Antigravity /learn

Antigravity saves approved lessons as reusable rules or skills for later work.

Before CLI 1.5.8, repeated appends could exceed the rule size limit and silently omit rule endings on later turns. The November 13 release added size checks before proposing rule updates.

[Tool](https://antigravity.google/docs/commands/learn/) · [Reported](https://antigravity.google/docs/changelog/#rel-cli-1.5.8) · 2026-11-13

## HeLa-Mem

Persists an episodic graph and semantic knowledge for recall and strengthens links between co-activated episodes.

At 68f19b3, insertion uses the remaining node count as an ID. After applied forgetting leaves a gap, insertion overwrites a surviving episode if that ID is still occupied.

[Tool](https://github.com/ReinerBRO/HeLa-Mem) · [Code](https://github.com/ReinerBRO/HeLa-Mem/blob/68f19b3fac8c6156570d5aeb3a7a3e8f3ba7cb04/hela_mem/hebbian_memory.py#L68-L110) · 2026-07-31

## Hivemind Skillify

Skillify turns traces into reusable skill files and stores local provenance separately.

In 0.7.167, interrupting the direct manifest write after truncation can leave invalid JSON. The reader then returns no manifest, leaving installed skills without readable local provenance.

[Tool](https://github.com/activeloopai/hivemind/blob/438796a1f243f075a45cf5ca5f0c19d8cb72432f/docs/SKILLIFY.md) · [Code](https://github.com/activeloopai/hivemind/blob/438796a1f243f075a45cf5ca5f0c19d8cb72432f/src/skillify/local-manifest.ts#L72-L90) · 2026-11-11

## HKUDS nanobot

nanobot archives conversation summaries and consolidates them into resident memory and a wiki for later recall.

In 0.5.0 source build a7c06ad, WebUI users reported unanswered turns when automatic archive input exceeded budget and the provider lacked pre-request compaction. The tracking issue remains open.

[Tool](https://github.com/HKUDS/nanobot/blob/a4099985d72691187856c6d556182bbe11b9ec3d/docs/memory.md#L7-L33) · [Reported](https://github.com/HKUDS/nanobot/issues/7177) · 2026-12-12

## IC Sovereign Persistent Memory

Synchronizes local memory to an Internet Computer vault and injects readable matches into later agent context.

In v2.0.1 differential sync, a previously unsynced file can miss upload when its category exists and its timestamp is at or before the vault-wide update time.

[Tool](https://github.com/TheAmSpeed/openclaw-ic-sovereign-persistent-memory/blob/e7e01d858d1ec3fda3e7ed147b8ff02ba421429b/README.md#L30-L43) · [Code](https://github.com/TheAmSpeed/openclaw-ic-sovereign-persistent-memory/blob/e7e01d858d1ec3fda3e7ed147b8ff02ba421429b/sync.ts#L47-L86) · 2026-02-23

## Interlatch

Archived conversations yield searchable project lessons for agent recall and optional team sharing.

In affected releases before v0.29.19, retiring an already shared lesson locally could leave it active on the team hub. The fix resends the changed archive on the next successful push.

[Tool](https://github.com/Chatixia-AI/interlatch) · [Reported](https://github.com/Chatixia-AI/interlatch/releases/tag/v0.29.19) · 2026-12-03

## LangMem

Extracts and edits namespaced memories in a configured LangGraph store for later recall.

In 0.0.30, concurrent automatic edits to the same record can both succeed while the later whole-record write erases an earlier compatible edit. The serialization proposal was open.

[Tool](https://github.com/langchain-ai/langmem) · [Reported](https://github.com/langchain-ai/langmem/issues/227) · 2026-12-01

## Layla

Keeps per-character source turns, summaries and relationships on-device and recalls selected memories in later chats.

The default collector after installation of the Long Term Memory mini-app is English-only. Non-English conversations can produce poor saved summaries even though the original turns are retained.

[Tool](https://help.layla-network.ai/ai-chatbot-with-long-term-memory/) · [Documented](https://help.layla-network.ai/ai-chatbot-with-long-term-memory/#method-1-built-in-auto-collect-fast-and-automatic) · 2026-11-28

## LlamaIndex

Applications can serialize and restore an agent chat buffer to replay prior turns.

In Core 0.14.25 with Workflows 2.24.0, reusing a workflow Context can send new turns to its deserialized buffer. Saving the original caller-owned buffer then omits those turns.

[Tool](https://developers.llamaindex.ai/python/framework/module_guides/deploying/agents/memory/) · [Reported](https://github.com/run-llama/llama_index/issues/24036) · 2026-11-06

## LongMemory

Imported connector records persist as project memory and feed code graph and conflict views.

A partial connector sync could advance the cursor while live code graph and conflict views missed records already stored. V2.1.3 fixed this by recording applied items before returning the source error.

[Tool](https://github.com/CaviraOSS/LongMemory) · [Reported](https://github.com/CaviraOSS/LongMemory/blob/18d0a7851ea95a9bc5c7fc5723fd98e3e2d5da64/CHANGELOG.md#L96-L101) · 2026-12-10

## MAGI

Stores project memories, embeddings and links for hybrid retrieval and pattern reads.

In 0.4.0, a similar record from another project could suppress a write to the current project. Version 0.4.1 added project-scoped lookup and rejected foreign-project matches for deduplication.

[Tool](https://github.com/j33pguy/magi/blob/de7681dec87b0b3a6008ff48e0c0400498865a9e/README.md#L49-L96) · [Reported](https://github.com/j33pguy/magi/pull/144) · 2026-04-08

## mem9

Stores direct and extracted memories and exposes keyword, vector and hybrid recall.

In build `5af03a6` with TiDB client-side embeddings, an update containing only tags or metadata can clear the vector while leaving keyword recall available. The 4 Dec main snapshot still loads the record without its vector and overwrites that column on update. [December reader](https://github.com/mem9-ai/mem9/blob/a8ca42e00dda434914260ffaa78061a048e65acc/server/internal/repository/tidb/memory.go#L996-L1027) · [December writer](https://github.com/mem9-ai/mem9/blob/a8ca42e00dda434914260ffaa78061a048e65acc/server/internal/repository/tidb/memory.go#L126-L139)

[Tool](https://github.com/mem9-ai/mem9) · [Reported](https://github.com/mem9-ai/mem9/issues/469) · 2026-08-27

## Memanto

Stores typed semantic memories with historical versions and retirement policies for agent recall.

In hosted client 0.3.3, batch saves containing native Python dates or datetimes could fail serialization before transmission. Version 0.3.4 converts those values before encoding the request.

[Tool](https://github.com/moorcheh-ai/memanto/blob/eedc2d0a2b11f48d794db8273e782fd72655912a/README.md#L120-L140) · [Reported](https://github.com/moorcheh-ai/memanto/releases/tag/v0.3.4) · 2026-12-10

## Memharness

SQLite retains time-aware facts, source references and revisions for ranked current and historical agent recall.

Published MCP v0.1.2 calls nearDuplicates before inserting a fact, but its pinned core v0.1.0 lacks that method. The maintainer reported failed writes. The v0.1.3 source repair merged on 26 Jun 2026 and was absent from npm on 12 Dec 2026.

[Tool](https://github.com/las7/memharness) · [Reported](https://github.com/las7/memharness/pull/4) · 2026-06-26

## MemKernel

Persists tiered project memories and checkpoints for startup recovery, compaction handoffs, and later recall.

In 0.5.0, a PreCompact event without a summary could write a placeholder that hid the real handoff. Version 0.6.0 stops writing blank placeholders and recovers the agent checkpoint separately from the saved host summary.

[Tool](https://github.com/gosha70/memkernel/blob/461f680267bd8fac9cdd891a8727b6677a9563ac/src/memkernel/lifecycle.py#L127-L224) · [Reported](https://github.com/gosha70/memkernel/pull/73) · 2026-10-30

## Memorix

Stores project observations and curated memories in SQLite, with an optional semantic index.

The 1.11.0 key generator can leave distinct non-Latin titles with the same surviving key, causing an upsert to overwrite an observation. Version 1.11.1 retains Unicode letters and nonspacing or spacing combining marks, except variation selectors. Existing keys stay in place. Writing the same title again can create a separate record if its generated key changes.

[Tool](https://github.com/AVIDS2/memorix/blob/e60ccd744e78bb457c211df386cfa01a00a02e9a/README.md#L66-L92) · [Reported](https://github.com/AVIDS2/memorix/pull/434) · 2026-12-11

## Memory-R2

Uses trained extraction and management roles to update an external memory store that a separate answer model reads.

The evaluators reported that default construction caps truncated about 12% of calls and dropped whole operation blocks on LongMemEval-S at 352896d. They raised both caps to 4096 tokens in their harness.

[Tool](https://github.com/ahmedehabb/Memory-R2) · [Reported](https://arxiv.org/html/2610.34073v1#A2.SS3.SSS0.Px3.p6.1) · 2026-10-25

## Memoryweb

Stores domain knowledge as persistent nodes and typed edges for text, vector, and graph recall.

In 1.61.2, backfill could fail against localhost when only OLLAMA_HOST pointed to remote Ollama. The same resolver was present in 1.64.0. Version 1.65.0 fixed host resolution.

[Tool](https://github.com/corbym/memoryweb/blob/399c8d21e51a2f687b76a73f3c0bfa67744d6bf6/docs/user-guide.md) · [Reported](https://github.com/corbym/memoryweb/issues/39) · 2026-11-03

## Memvid

Persists agent memories in portable files with append-only frames and text and vector indexes.

With a supplied embedder, Python SDK 2.0.160 can omit a short batch-written record’s vector when no child frame is created. Semantic-only recall missed the record after reopening. The reporter’s patch was local.

[Tool](https://github.com/memvid/memvid/blob/e6bd9f7b9c38cd8d5370fa0fc936ac1dcd751813/README.md#L57-L80) · [Reported](https://github.com/memvid/memvid/issues/264) · 2026-11-11

## memX

Stores source chunks and compiles structured facts and relationships for later evidence retrieval.

In the 26 May maintainer fixture, failed compilation during a correction leaves the old fact active in storage. Recall surfaces the newer source and suppresses the stale fact.

[Tool](https://github.com/NeoLi00/memX/blob/159b9dab0ba948cd715bf570cffd04f345815ccd/ARCHITECTURE.md) · [Reported](https://github.com/NeoLi00/memX/blob/159b9dab0ba948cd715bf570cffd04f345815ccd/tests/lifecycle-regressions.test.mjs#L1852-L1873) · 2026-05-26

## Meta AI conversation memory

Saves selected details from direct chats to personalize future replies on supported Meta AI surfaces.

The January 2025 US and Canada mobile rollout of Memory Boost excluded group-chat disclosures from its personal memory write path.

[Tool](https://about.fb.com/news/2025/01/building-toward-a-smarter-more-personalized-assistant/) · [Documented](https://about.fb.com/news/2025/01/building-toward-a-smarter-more-personalized-assistant/) · 2025-01-27

## MIRIX

Typed memories persist in a database, with optional provenance graph indexing for episodic and semantic records.

In the 7 December 0.1.0 revision, episodic REST PATCH passes an unsupported user argument after user lookup succeeds. The handler returns HTTP 404 before the update runs, leaving the existing record unchanged.

[Tool](https://github.com/Mirix-AI/MIRIX/blob/df4dacd7f8f5f27404da806c9aadbb5bd3514454/README.md) · [Code](https://github.com/Mirix-AI/MIRIX/blob/df4dacd7f8f5f27404da806c9aadbb5bd3514454/mirix/server/rest_api.py#L6234-L6255) · 2026-12-07

## Mistral Vibe Knowledge

Knowledge topics store details for later work. Mistral migrates earlier Chat Memories into a topic.

In [legacy Chat](https://docs.mistral.ai/vibe/chat-legacy/memories), disabling memory leaves saved entries in place. In Work Web Knowledge, correcting a saved entry requires asking the model in chat. The interface provides no direct text editor for an individual entry.

[Tool](https://docs.mistral.ai/resources/release-notes/2026-09-22-agentic-knowledge-base) · [Documented](https://docs.mistral.ai/vibe/work/web/knowledge) · 2026-09-22 release, guides undated

## MongoDB Atlas Agent Engine Memory

Stores raw turns and extracts embedded facts, episodes, procedures, and terminology from conversation snapshots for later recall.

Preview snapshot extraction skips a lone trailing user message with no assistant reply, so a recorded correction can remain in raw history without entering long-term memory.

[Tool](https://www.mongodb.com/docs/agentengine/add-features/memory-types/) · [Documented](https://www.mongodb.com/docs/agentengine/add-features/memory-extraction/#turn-recording-and-session-snapshots) · undated

## NanoFlow Engram

Stores structured facts in SQLite and semantic entries in LanceDB for combined recall.

In the 1.0.0 source, an embedding or vector-write failure after a SQLite commit still reports a save to both backends. Retrying the same input can return a duplicate without repairing the missing vector.

[Tool](https://github.com/NanoFlow-io/engram/blob/c778d4ec925a185413c1908269aa16dcc95a8a5d/README.md) · [Code](https://github.com/NanoFlow-io/engram/blob/c778d4ec925a185413c1908269aa16dcc95a8a5d/src/index.ts#L1041-L1087) · 2026-06-08

## Nemori

Buffered messages become PostgreSQL episodes and semantic memories with Qdrant vector recall.

In the inspected 0.2.0 revision, forcing a flush with one pending message under the default two-message minimum returns no episode and deletes the message from the buffer.

[Tool](https://github.com/nemori-ai/nemori/tree/d2a6dff6e5481214a0be6a2d10147feccfc16244) · [Code](https://github.com/nemori-ai/nemori/blob/d2a6dff6e5481214a0be6a2d10147feccfc16244/nemori/core/memory_system.py#L85-L161) · 2026-04-16

## Nexus Memory

Stores agent memories in a shared Qdrant collection for capture hooks and MCP recall.

In engine 0.22.18, Claude Code capture could report success when Qdrant acknowledged but later rejected a write. The wait-for-result repair is documented under 0.22.19 and verified in tag 0.22.20.

[Tool](https://github.com/Neboy72/nexus-memory/blob/52f6857b4b8b4deb7e1f7643a2d6d30efe02e974/README.md#L33-L42) · [Reported](https://github.com/Neboy72/nexus-memory/blob/b7e44f3dba69c7a9977cf0ff8af61867a54c4bbb/CHANGELOG.md#L1804-L1822) · 2026-10-10

## OPC

Extracts transcript lessons into PostgreSQL for vector recall and creates persistent handoffs.

In tagged 0.8.0, a database status-write exception could leave an exited extraction child tracked, repeating finalization on later polls. The 26 June main repair retires the child and retries the status write separately. No fixed release tag was verified.

[Tool](https://github.com/stephenfeather/opc/blob/9c54dcff00263a39a3fe6d3bd0b2ef0fc007afcd/README.md#L43-L67) · [Code](https://github.com/stephenfeather/opc/blob/a1de55f8290452ce298369faee3a27a7e80b5c66/scripts/core/memory_daemon.py#L988-L1048) · 2026-06-26

## OpenAI Agents SDK

Client-managed sessions load prior conversation items and append new items to the configured backend.

Historically, concurrent first writes through SQLAlchemySession could race on lazy table creation or insertion of the parent session row. The SQLite report showed failed writes. Version 0.13.0 shipped both fixes on 2026-03-23.

[Tool](https://openai.github.io/openai-agents-python/sessions/) · [Reported](https://github.com/openai/openai-agents-python/issues/2722) · 2026-03-19

## OpenShart OpenClaw adapter

Stores encrypted memory fragments and reconstructs them through agent recall tools.

In the archived 0.1.0 adapter source, configuring a storage path without selecting SQLite leaves successful writes in process memory. Those writes would be lost at restart.

[Tool](https://github.com/bcharleson/openshart/blob/e844cae1b27e662efacaa7adcedfe225c53d7fe7/src/openclaw-plugin.ts#L108-L134) · [Code](https://github.com/bcharleson/openshart/blob/e844cae1b27e662efacaa7adcedfe225c53d7fe7/src/openclaw-plugin.ts#L108-L134) · 2026-10-19

## Palinode

Typed Markdown records retain Git history and support indexed recall, diffs and rollback.

In v0.22.0 and v0.23.0 a background cross-reference scan could overwrite a Markdown save made during the scan. The maintainer reported lost edits in October. v0.24.0 added a re-read and bounded retry on 10 Nov 2026. In v0.27.0 the final comparison and write are still separate, so a direct save after that comparison could be overwritten. This remaining window is a code inference. [v0.27.0 source](https://github.com/phasespace-labs/palinode/blob/8038d1b9daeff0bce6037f6a6c7333378679f199/palinode/core/cross_refs.py#L303-L335)

[Tool](https://github.com/phasespace-labs/palinode) · [Reported](https://github.com/phasespace-labs/palinode/issues/255) · 2026-10-19

## Papr Memory

Saved messages and documents can produce durable vector memories and schema-controlled graph records for retrieval.

The November contract audit found that the TypeScript SDK permits omitting memory type while OpenAPI requires it. A client that validates against that schema can reject the request. Hosted rejection remains unverified.

[Tool](https://github.com/Papr-ai/memory-opensource) · [Reported](https://github.com/Papr-ai/memory-opensource/issues/45) · 2026-11-22

## Pensieve screen history

Pensieve indexes recorded screenshots and extracted text and exposes source-linked archive search to agents.

On a reported Windows 0.37.0 installation, initialization stopped when a SQLite migration tried to add an existing column. The reporter described a local bypass. The issue remains open without a verified release fix.

[Tool](https://github.com/arkohut/pensieve/blob/3e55c66edc871c0960b5dcc2315b62da558d17d8/README.md#L306-L316) · [Reported](https://github.com/arkohut/pensieve/issues/102) · 2026-10-13

## Persistent Memory Hub

Keyed SQLite notes retain embeddings and metadata for semantic recall, keyword search and tag-filtered listing.

In the 20 Jun 2026 snapshot, saving replacement content to an existing key without metadata writes an empty metadata object. The note loses its old tags and drops out of listings filtered by them.

[Tool](https://github.com/praneshnikhar/PersistentMemory) · [Code](https://github.com/praneshnikhar/PersistentMemory/blob/5ab54c61065441892927793c2f3c5ae9e6a0210d/memory_store.py#L19-L42) · 2026-06-20

## Prism Coder

Persists project handoffs and session ledgers for subsequent agent sessions through local or cloud storage.

In 20.21.19, a rejected Supabase handoff write could report an update while later reads still had the old handoff. Version 20.21.20 returns the write error.

[Tool](https://github.com/dcostenco/prism-coder/blob/889ac9e0aae476fda3a9e2bee264531de4ebff76/docs/ARCHITECTURE.md#L298-L315) · [Reported](https://github.com/dcostenco/prism-coder/blob/889ac9e0aae476fda3a9e2bee264531de4ebff76/CHANGELOG.md#L327-L332) · 2026-10-08

## ProjectMem

Persists repository issues, attempts, fixes and decisions for agent briefs and file prechecks.

In CLI 0.3.7, a fix without an issue identifier follows the shared active marker. If another session changed the marker, the fix can close that session’s issue.

[Tool](https://github.com/riponcm/projectmem/blob/ed4b5713731ddf622be80c452a4814415ad1a210/README.md) · [Code](https://github.com/riponcm/projectmem/blob/ed4b5713731ddf622be80c452a4814415ad1a210/src/projectmem/commands/fix.py#L22-L68) · 2026-11-28

## Question Base

Stores approved answers extracted from Slack discussions for reuse in later questions.

Resolving a thread in Support mode triggers extraction. The proposed answer becomes a reusable saved FAQ only after an editor saves it.

[Tool](https://www.questionbase.com/resources/docs/how-does-knowledge-capture-work-in-question-base) · [Documented](https://www.questionbase.com/resources/docs/how-does-knowledge-capture-work-in-question-base) · 2025-12-09

## Read AI

Ask Read uses saved meeting reports and accessible connected sources for cited answers and retains chats when history is enabled.

In a 2 November 2026 Enterprise-trial Google Meet test, renaming a speaker updated the transcript. After reload, the on-screen recap still attributed the action to an unnamed participant.

[Tool](https://support.read.ai/hc/en-us/articles/39009378777875-Using-Ask-Read-to-search-your-meetings-and-connected-apps) · [Reported](https://www.testnotes.com.au/read-ai-review) · 2026-11-02

## Reference Knowledge Graph Memory Server

Stores JSONL entities, observations and relationships for text and graph queries.

In the 12 September comparison on macOS and APFS, package 2026.8.31 retained one of 20 acknowledged overlapping writes across two processes sharing a file. Serial writes retained all 20. Package 1.0.0 added cross-process locking.

[Tool](https://github.com/modelcontextprotocol/servers/blob/172e0d52ae4add9ce7bbade3bfa842fce34157ce/src/memory/README.md) · [Measured](https://github.com/modelcontextprotocol/servers/issues/4797) · 2026-09-12

## Retell Contact Memory

Rewrites a contact brief after eligible phone or SMS conversations and supplies it to later agents with memory reading enabled.

A failed or empty generation leaves the previous contact brief unchanged, so a later agent with memory reading enabled can receive the value from before a caller's correction.

[Tool](https://www.retellai.com/changelog/conversation-memory) · [Documented](https://docs.retellai.com/features/contact-memory.md) · undated

## RisuAI

HypaMemory V3 stores chat summaries and selects relevant summaries for later generations.

In the 9 November 2026 report, rebuilding a large backlog of HypaMemory V3 summaries exceeded Voyage’s batch token limit despite meeting the client’s input-count limit. The request was rejected and similarity search failed.

[Tool](https://github.com/kwaroran/RisuAI) · [Reported](https://github.com/kwaroran/RisuAI/issues/1730) · 2026-11-09

## Rowboat

Connector records feed a persistent Markdown knowledge graph used by agents in later work.

On Windows 1.0.3, a user reported repeat graph note jobs and provider charges when Outlook sync rewrote near-unchanged threads. The issue and proposed fix were open on 12 Dec.

[Tool](https://github.com/rowboatlabs/rowboat) · [Reported](https://github.com/rowboatlabs/rowboat/issues/1239) · 2026-10-26

## Sentry Failure Manager

Saves verified recovery lessons in a playbook and retrieves applicable lessons during later failures.

In 0.11.0, a configured persistence path does not load an existing playbook. A new runner can overwrite that snapshot on its next save unless it explicitly loads the prior lessons.

[Tool](https://github.com/nuglifeleoji/Sentry/blob/c7b47e035c705a4d1d90a6d32f5ef62bd671051a/docs/playbook-and-logging.md) · [Documented](https://github.com/nuglifeleoji/Sentry/blob/c7b47e035c705a4d1d90a6d32f5ef62bd671051a/docs/playbook-and-logging.md#L13-L43) · 2026-11-20

## SkillsVote

Publishes new or revised skill files into a working library for later agent tasks.

At 55ea783, publishing an edit removes the working skill directory before copying its replacement. An interrupted copy can leave the skill absent or incomplete even though a backup exists.

[Tool](https://github.com/MemTensor/skills-vote/blob/55ea783d1818457e21ed12138309d8da7e58ceb8/docs/experiment.md) · [Code](https://github.com/MemTensor/skills-vote/blob/55ea783d1818457e21ed12138309d8da7e58ceb8/src/skills_vote/evolve/codex.py#L279-L320) · 2026-08-05

## Skyvern

Persists workflow script revisions and reloads their stored files for later execution.

On the branch reported 8 November, editing an existing script artifact could return before the overwrite finished, leaving the prior bytes available to an immediate read. Skyvern awaited the write in v1.0.58.

[Tool](https://github.com/Skyvern-AI/skyvern/blob/beee47a8dda82e2675f148e1e2455124e1f2ba99/skyvern/services/script_service.py#L465-L528) · [Reported](https://github.com/Skyvern-AI/skyvern/commit/f4578e29506d8f95c1c4a585ebbd9be0f510f589) · 2026-11-15

## THUIR MemCraft

Persists conversation records in a JSONL backend and retrieves them by BM25 for later agent context.

In plugin v0.1.0 with agent_end capture, the next eligible prompt clears the pending turn before async storage. A failure before persistence is logged without restoring the buffer, so the turn can be absent from server recall.

[Tool](https://github.com/THUIR/MemCraft/blob/e4bea0950e0e90af3e4f7175029adaf2b115046a/README.md#L55-L68) · [Code](https://github.com/THUIR/MemCraft/blob/e4bea0950e0e90af3e4f7175029adaf2b115046a/memcraft-openclaw-plugin/index.js#L284-L313) · 2026-03-18

## Tigerless agent-memory

Persists Markdown memories with provenance and validity and retrieves file references through a local ranked index.

At the November pin, automatically named fact writes sharing a subject across projects can remove the first project’s Markdown file. Both writes report success, and rebuilding the index leaves the first project’s recall empty.

[Tool](https://github.com/tigerless-labs/agent-memory/blob/2648ba02d3c0364f9787f0e8fb49f69f47d2e3f7/README.md#L16-L27) · [Reported](https://github.com/tigerless-labs/agent-memory/issues/140) · 2026-12-04

## Upfirst Contact Memory

Retains learned call details and manual contact notes for later calls and eligible text replies.

Text replies can use call memory. A correction supplied only by text does not update contact memory for later calls or text replies.

[Tool](https://help.upfirst.ai/en/articles/14007816-how-to-manage-your-contacts) · [Documented](https://help.upfirst.ai/en/articles/14007816-how-to-manage-your-contacts) · 2026-11-05

## Vocallie Call Memory

Builds rolling CRM contact history from eligible call summaries and supplies it on later matched calls.

Once the monthly AI analysis allowance is exhausted, calls are still logged and transcribed. They add no update to Call Memory.

[Tool](https://docs.vocallie.com/agents/call-memory) · [Documented](https://docs.vocallie.com/account/plans#ai-call-analysis) · undated

## VoltAgent

VoltAgent buffers conversation messages for storage and reloads saved history on later invocations.

Core 2.11.1 drains the pending batch before writing. Its standard memory manager catches storage errors, so a failed message can be omitted while later writes proceed. A rejection that reaches the queue stops the loop and can also strand the unattempted remainder. [Queue](https://github.com/VoltAgent/voltagent/blob/7fa718a9b599cd27b5a7184ef4caacb8812e7bb1/packages/core/src/agent/memory-persist-queue.ts#L88-L135) · [Memory manager](https://github.com/VoltAgent/voltagent/blob/7fa718a9b599cd27b5a7184ef4caacb8812e7bb1/packages/core/src/memory/manager/memory-manager.ts#L167-L205)

[Tool](https://voltagent.dev/docs/agents/memory/overview/) · [Reported](https://github.com/VoltAgent/voltagent/issues/1425) · 2026-09-28

## Wato

Agents retrieve reviewed team Markdown and submit proposed memory changes through MCP.

Editing a Notion page leaves reviewed MCP memory unchanged. The documented inbound path requires a manual import of the selected page. It creates a proposal that enters reviewed memory after approval.

[Tool](https://docs.watolabs.com/docs/getting-started) · [Documented](https://docs.watolabs.com/docs/notion-sync) · undated

## YantrikDB MCP

Stores typed memories and relationships for semantic recall, corrections and conflict handling through MCP.

With 0.8.0 and 0.8.1 over SSE, a user reported unreadable SQLite after overlapping lifespans during reconnect or shutdown. Version 0.8.3 moved ownership to one database handle per process.

[Tool](https://github.com/yantrikos/yantrikdb-mcp/blob/3a3d7b0724a389acb978d0af4f33c0903de2856c/README.md) · [Reported](https://github.com/yantrikos/yantrikdb-mcp/issues/11) · 2026-05-19
