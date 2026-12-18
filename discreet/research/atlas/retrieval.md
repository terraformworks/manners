# Search and ranking

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Agent Zero

Persists durable conversation facts and explicit saves in FAISS indexes for agent recall.

In 2.16, a custom provider returning an extra object around the embedding list can stop memory initialization. The decoder in that release expects a flat list. The repair merged to v3 source on 9 Dec.

[Tool](https://github.com/agent0ai/agent-zero/blob/2b0b3a416d80638379dc575798a4174ab4d3e1d9/plugins/_memory/README.md#L3-L35) · [Reported](https://github.com/agent0ai/agent-zero/pull/1973) · 2026-12-09

## AgentBrain for OpenClaw

Persists memories and reflected lessons and uses selected items to build later agent context.

The automatic prompt-build hook derives its recall query from at most the first 200 UTF-16 code units. Later text cannot directly guide that query in npm 0.9.0 or the inspected 0.10.0 source.

[Tool](https://github.com/LightHaru/agentbrain/blob/48178452951630e0ab0fcc45654346ca3848abc0/README.md) · [Code](https://github.com/LightHaru/agentbrain/blob/48178452951630e0ab0fcc45654346ca3848abc0/dist/plugin/entry.js#L502-L545) · 2026-08-13

## AgentMem OS

The store retains verbatim turns and validated temporal facts, with optional alias edges for cross-language graph retrieval.

In the 12 December 2026 snapshot, a Romanized-only query cannot seed the Indic-script alias fallback even when the resolver is enabled. Exact graph matches and other retrieval paths remain available.

[Tool](https://github.com/Sahith59/AgentMem-OS) · [Code](https://github.com/Sahith59/AgentMem-OS/blob/054dddc127b245e4b6b05a65c2761ed886d966d5/db/knowledge_graph.py#L702-L796) · 2026-12-12

## AutoGen AgentChat

The persistent Chroma adapter stores supplied memories and injects matches selected using the last context message.

Historically, AutoGen 0.5.1 could fail to import the Chroma adapter with ChromaDB 1.0.0 because IncludeEnum was absent. AutoGen 0.5.2 fixed the import on 2025-04-15.

[Tool](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/memory.html) · [Reported](https://github.com/microsoft/autogen/issues/6241) · 2025-04-08

## AutoMem

Stores memories and validity relationships in FalkorDB and vectors in Qdrant for current-state recall.

At the 23 November development pin, replacement traversal discards an expired intermediate before expanding it. A current successor behind that intermediate can still appear through another retrieval path.

[Tool](https://automem.ai/docs/overview/) · [Code](https://github.com/verygoodplugins/automem/blob/18569b4a1399c31dea3a8ec63c3082ab32f0dfb2/automem/api/recall.py#L572-L664) · 2026-11-23

## Basic Memory

Persists Markdown notes and typed links for indexed agent recall.

A Windows report says a plugin hook resolving 1.1.0 advanced the shared SQLite revision. The installed 1.0.0 MCP server then failed to start. The issue was open at check.

[Tool](https://github.com/basicmachines-co/basic-memory) · [Reported](https://github.com/basicmachines-co/basic-memory/issues/2276) · 2026-12-10

## ClawMem

Indexes local notes and observations and supplies selected passages to the agent's context.

In 0.42.0 with the tested deep profile, zero of ten LongMemEval-S questions received context. The gate withheld all context when no current candidate had support from a qualifying keyword lane. The 0.43.8 source retains the branch and was not replayed.

[Tool](https://github.com/yoloshii/ClawMem/blob/3c23948c306fcbca44fba6f3ba671944977c7140/README.md) · [Reported](https://github.com/yoloshii/ClawMem/issues/32) · 2026-10-05

## ClearFeed

Indexes selected Slack messages and their replies for reuse in later support answers.

After a successful index, a later indexing failure leaves previously indexed information eligible for answers.

[Tool](https://clearfeed.ai/blogs/transform-your-slack-channels-into-a-knowledge-base-for-efficient-automated-support) · [Documented](https://docs.clearfeed.ai/clearfeed-help-center/ai-and-knowledge/knowledge-sources/managing-knowledge-sources.md#status-insights) · undated

## Cognee

Builds graph and vector records from dataset documents and returns evidence and references through hybrid recall.

During default incremental update bursts in Cognee 1.6.2, evidence-only recall in one process returned mixed revisions on 284 of 12,010 scheduled reads. The study’s read/write lock and epoch validation each returned zero conflicts in that workload.

[Tool](https://github.com/topoteretes/cognee/releases/tag/v1.6.2) · [Measured](https://arxiv.org/html/2611.19264v2#S5.T5) · 2026-12-02

## ContextMux

Archives topic threads and decisions in SQLite for later selection into agent context.

At an 8,000-token budget, the 0.3.0 source delivered all labeled evidence turns for 90.1% of held-out LoCoMo questions, self-reported. The project reports that most misses involved lists spread across turns.

[Tool](https://github.com/Flotrpy/ContextMux/blob/6ddf613283b5a4582e6f8ae7657f5a28f82aa0d3/src/contextmux/archive.py#L13-L60) · [Reported](https://github.com/Flotrpy/ContextMux/blob/6ddf613283b5a4582e6f8ae7657f5a28f82aa0d3/README.md#L286-L308) · 2026-12-10

## Fin Memory for Service

Reuses recent messages, summaries, and explicitly shared facts for eligible Fin for Service contacts.

Teammates cannot directly inspect a contact's stored Fin Memory in the Inbox. The conversation log provides an event to confirm that Fin referenced memory.

[Tool](https://fin.ai/help/en/articles/16004462-fin-memory) · [Documented](https://fin.ai/help/en/articles/16004462-fin-memory) · 2026-12-07

## Gas Town Beads

Stores keyed project facts for explicit lookup and startup context injection.

In v1.4.0 with an injection cap enabled, alphabetical selection can omit later-sorting saved facts. Startup reports the omissions, and direct lookup can still retrieve the records.

[Tool](https://github.com/gastownhall/beads/blob/98652e20e06d6e1f5d20c54533dd5640119f6bc2/cmd/bd/prime.go) · [Code](https://github.com/gastownhall/beads/blob/98652e20e06d6e1f5d20c54533dd5640119f6bc2/cmd/bd/prime.go#L674-L738) · 2026-12-10

## Goldie MCP

Stores typed SQLite memories and embeddings and adds concept and facet links for grouped recall.

In 4.0.4, asynchronous graph harvest can leave new or backfilled memories without inferred concept links. A concept group can omit a memory that flat vector recall already finds.

[Tool](https://github.com/srfrog/goldie-mcp/blob/79f85d74a9dd8d049ded97d38c5ed8245c8a3a20/README.md#L15-L31) · [Documented](https://github.com/srfrog/goldie-mcp/blob/79f85d74a9dd8d049ded97d38c5ed8245c8a3a20/README.md#L15-L33) · 2026-09-28

## Graphiti

Stores episode-grounded graph edges with validity timestamps and retrieves fact edges through hybrid search.

On core 0.29.2 with FalkorDB, default search ranked the current fact first on 34.7 percent of 150 anchored queries. Putting non-invalidated hits first in the same results raised that to 83.3 percent.

[Tool](https://github.com/getzep/graphiti/releases/tag/v0.29.2) · [Measured](https://arxiv.org/html/2611.19752v1#A11.T20) · 2026-11-15

## Grok Chat memory

Uses remembered conversation details for later personalization and provides an editable memory summary.

On 27 August 2026, competing vendor Membase self-reported that Grok acknowledged a fact on a free account with Personalization enabled, then failed to recall it in a fresh chat minutes later. A durable write remained unverified.

[Tool](https://grok.com/product/grok/changelog#aug-15-2026) · [Reported](https://membase.com/blog/grok-memory-extension) · 2026-08-31

## ICM (Infinite Context Memory)

Topic memories and learned facts persist for lexical recall and optional embedding search.

In v0.11.6, when a v2 token budget excludes ranked candidates, MCP returns the selected hits without the engine's skipped count. The reply gives no indication of budget truncation.

[Tool](https://github.com/rtk-ai/icm) · [Code](https://github.com/rtk-ai/icm/blob/0c65d437df03dc362c333ed700f5eae59499b8fa/crates/icm-mcp/src/tools.rs#L1743-L1790) · 2026-11-25

## Interloom

Retains resolved cases and connected objects for agent retrieval of comparable work.

The vendor reports that older case search could return unrelated cases when no exact match existed. The August 2026 release replaced it with fuzzy matching. A matched post-change error rate was unverified.

[Tool](https://interloom.com/en/releases/#memory-rank) · [Reported](https://interloom.com/en/releases/#smarter-case-search) · 2026-08

## IronClaw Reborn native memory

Persists curated and thread-scoped filesystem memory and retrieves scoped snippets for later turns.

In Reborn 1.4.1, the bundled native ranker uses full-text search without vectors. A saved document outside curated standing memory can be missed when a paraphrase produces no text match.

[Tool](https://github.com/nearai/ironclaw/blob/b011eb3932a0e1ab8bbe833893599ca9ae4925c5/crates/extensions/packages/memory-native/README.md) · [Code](https://github.com/nearai/ironclaw/blob/b011eb3932a0e1ab8bbe833893599ca9ae4925c5/crates/extensions/packages/memory-native/src/service.rs#L565-L594) · 2026-09-29

## Jamie

Jamie saves meeting summaries and transcripts and retrieves them in cross-meeting chat.

MCP semantic search defaults to six months, self-reported. An older meeting can be omitted from default discovery while remaining available through direct record retrieval.

[Tool](https://docs.meetjamie.ai/agent/ask-jamie) · [Documented](https://docs.meetjamie.ai/integrations/mcp) · 2026-10-23

## Jcode

Jcode stores project and global memories locally and can recall relevant entries through Jev.

In v1.6.1, a transport error or invalid response in a later Jev batch fails the entire selection. Earlier scores from that selection supply no automatic recall.

[Tool](https://github.com/1jehuang/jcode/blob/7c3fedd4b64497c70308a0b9739f6fb218a4b807/docs/MEMORY_ARCHITECTURE.md#L98-L128) · [Code](https://github.com/1jehuang/jcode/blob/7c3fedd4b64497c70308a0b9739f6fb218a4b807/crates/jcode-base/src/memory_jev.rs#L224-L272) · 2026-12-11

## Junto Memory

Saves project learnings for semantic search and direct lookup by agents.

In 1.46.1, combining active status and a memory-type filter produced an invalid Chroma predicate. Affected scans could return no results with scan errors. Version 1.47.0 wraps the conditions and adds a recall regression.

[Tool](https://github.com/tlemmons/junto-memory/blob/27add105b19f1c33cc4b1c0f39f342f9d42bd709/src/shared_memory/tools/storage.py#L431-L606) · [Code](https://github.com/tlemmons/junto-memory/blob/71766cdd2e7bca86800ddf020d9818ce5efbdfe9/src/shared_memory/tools/query.py#L154-L169) · 2026-12-09

## Kindroid

Uses persistent fields, cascaded summaries, relevance-ranked long-term memories, and phrase-triggered journal entries.

In Kindroid V2, turning off a Kin’s long-term Memory Recall still permits eligible journal entries to match a user’s keyphrase. Rooms have their own Journal Recall switch, which starts off. [Room settings](https://kindroid.ai/v2/docs/rooms/)

[Tool](https://kindroid.ai/v2/docs/memory/) · [Documented](https://kindroid.ai/v2/docs/memory/#long-term-memory) · 2026-10-28

## LightMem

Topic summaries persist as memory entries that can be consolidated and retrieved for later answers.

On the evaluated LongMemEval-S subset with SPLADE-v3, answer accuracy was 71.6% for constructed memory and 78.8% for raw turns at top ten. At roughly 330 answering tokens per question, six LightMem entries scored 68.7% and three raw turns scored 64.0%. The gap did not reach the study’s corrected significance threshold.

[Tool](https://github.com/zjunlp/LightMem) · [Measured](https://arxiv.org/html/2607.29104v2#A2.T9) · 2026-10-17

## MAGMA

Stored events, embeddings and graph links support later retrieval through candidate selection, traversal and reranking.

On LongMemEval-S and PersonaMem-v2, supplying benchmark-identified units from MAGMA's store improved answer accuracy over ordinary retrieval. The comparison leaves the responsible retrieval step unresolved.

[Tool](https://github.com/FredJiang0324/MAGMA) · [Measured](https://arxiv.org/html/2610.34073v1#A3.F13) · 2026-10-25

## Mem0 Platform

The hosted API retains scoped facts and links superseded facts to their replacements for later reads.

The hosted v3 listing (`POST /v3/memories/`, SDK `get_all()`) includes superseded facts by default. `latest_only=true` excludes them. The SDK’s by-ID `get()` uses a separate v1 route.

[Tool](https://docs.mem0.ai/api-reference/memory/search-memories) · [Documented](https://docs.mem0.ai/api-reference/memory/get-memories) · 2026-12-04

## mem0ry4ai

Stores memories in Git-backed Markdown and retrieves them through a replaceable full-text index, hooks, and MCP.

In 0.22.0, the default plugin layout can miss the project brief triggered by the first tool call inside a nested project. Starting inside the project can still load its memories through the session-start path.

[Tool](https://github.com/cremenescu/mem0ry4ai/blob/f5b61eae8a91a833dce18f7b9678294bb1d5e551/README.md#L59-L98) · [Documented](https://github.com/cremenescu/mem0ry4ai/blob/f5b61eae8a91a833dce18f7b9678294bb1d5e551/README.md#L156-L163) · 2026-11-24

## MemForest

Persists canonical facts and derived temporal trees for recall through fact matching and tree browsing.

In the v4 self-reported audit, five of eleven wrong answers with missing support in the inspected context had support in storage. Answer labels came from archived runs and contexts came from sibling reruns.

[Tool](https://github.com/Concyclics/MemForest/blob/864fbdf20d304816aadddf293c75ccd4c56b6e67/README.md#L94-L112) · [Reported](https://arxiv.org/html/2605.23986v4#S8.T5) · 2026-11-23

## MemoFS

Persists Markdown notes and JSONL events for recall with source-file anchors.

At 81a3edd, a matching note can still be returned when its anchored file changes or disappears. Recall flags the note as stale and halves its score.

[Tool](https://github.com/0xbuffdev/memofs) · [Code](https://github.com/0xbuffdev/memofs/blob/81a3edd661f1738504f1d910e77c1830b22dc2a8/packages/core/src/memofs/local-strategy/recall.ts#L104-L152) · 2026-10-28

## Memory Fort

Hooks retain agent activity in a Markdown vault, and indexed curated pages supply automatic context and explicit recall.

In v0.14.0 the prompt hook claims its first-prompt marker before automatic search. A dashboard failure, timeout or too-short query can skip injection, and later prompts in that session do not retry this hook.

[Tool](https://github.com/GalaxyRuler/memory-fort) · [Code](https://github.com/GalaxyRuler/memory-fort/blob/956815d1183bd9b48203792f84241964e9b6ef49/src/hooks/prompt-submit.ts#L39-L154) · 2026-08-04

## MemTensor MemOS

Memory cubes retain text records for graph, keyword and vector retrieval.

In v2.0.36, the Neo4j Community full-text method always returns an empty list. TreeTextMemory’s keyword branch therefore supplies no candidates on that backend. Vector retrieval uses a separate method.

[Tool](https://github.com/MemTensor/MemOS/releases/tag/v2.0.36) · [Code](https://github.com/MemTensor/MemOS/blob/3a16e5fe3048a209f722806f4123fa2e533588fd/src/memos/graph_dbs/neo4j_community.py#L468-L486) · 2026-11-09

## MineDojo Voyager

Stores critic-approved skill code and retrieves it by indexed description for later tasks.

At 55e45a8, startup asserts that saved skill and Chroma entry counts match. A mismatch aborts initialization before skill recall.

[Tool](https://github.com/MineDojo/Voyager/blob/55e45a880755d0c8c66ca7fb5fe7962ac8974f89/voyager/agents/skill.py#L29-L50) · [Code](https://github.com/MineDojo/Voyager/blob/55e45a880755d0c8c66ca7fb5fe7962ac8974f89/voyager/agents/skill.py#L29-L50) · 2023-07-27

## Mneme (AgentGameLab)

Stores versioned SQLite memories for text and vector recall.

During the rollout reported on 10 December, startup vector backfill blocked HTTP health long enough for the supervisor to time out. Source revision 886574e serves health before backfill, so a healthy response can precede vector readiness.

[Tool](https://github.com/AgentGameLab/mneme/blob/886574e0911568ec8b34fd076c4a5e73b5c772b8/README.md) · [Reported](https://github.com/AgentGameLab/mneme/pull/52) · 2026-12-10

## NanoCo NanoClaw

Persists group memory in Markdown and loads its core index and memory definition into fresh provider context.

A 22 Nov report on commit 53099d2 found that a Claude cold start archived an oversized transcript without handing over the active task. The fresh agent had to reconstruct its working context.

[Tool](https://github.com/nanocoai/nanoclaw/blob/3307c3e033ef3489705dfa5075553b5452baa7d9/docs/memory.md#L21-L57) · [Reported](https://github.com/nanocoai/nanoclaw/issues/4540) · 2026-11-22

## OceanBase PowerContext

Stores revisioned memories linked to evidence and prepares scoped context through lexical and vector retrieval.

Gateway v1.6.2 leaves follow-up disambiguation off by default. A short follow-up that omits the subject can miss relevant memory when recall uses only the latest user text.

[Tool](https://github.com/oceanbase/powercontext) · [Documented](https://github.com/oceanbase/powercontext/releases/tag/powercontext-v1.6.2) · 2026-12-07

## Onyx Chat

Stores per-user memory files and injects their index and file list into chats with memory enabled.

The 12 December main revision renews a chat's one-hour snapshot on each cache hit. An index correction made elsewhere can remain absent from the active chat's injected context.

[Tool](https://github.com/onyx-dot-app/onyx/blob/b5db7b80dafd2e0fe2785ad6f35497ed2a55d496/backend/onyx/chat/process_message.py#L1094) · [Code](https://github.com/onyx-dot-app/onyx/blob/b5db7b80dafd2e0fe2785ad6f35497ed2a55d496/backend/onyx/db/memory.py#L109) · 2026-12-12

## Open WebUI

Stores editable User and Context notes and can preload relevant notes into later model requests.

In v0.14.0, the `/search` memory route requires a case-insensitive substring match in content or path for a nonempty query. A paraphrase lacking that substring misses through this route. The separate `/query` route searches by embedding. [Pinned routes](https://github.com/open-webui/open-webui/blob/f8e9e6cef585b4bb83029d717ac4bef47ddb2a28/backend/open_webui/routers/memories.py#L334-L411)

[Tool](https://docs.openwebui.com/features/memory/) · [Code](https://github.com/open-webui/open-webui/blob/f8e9e6cef585b4bb83029d717ac4bef47ddb2a28/backend/open_webui/utils/memory.py#L90-L130) · 2026-12-07

## OpenFang

Persists SQLite memory fragments for text matching and vector recall when embeddings are available.

A 16 Jun report on 0.6.9 found that the OpenAI embedding driver appended /v1 to a custom /v3 base URL. The resulting request could not obtain embeddings from that endpoint.

[Tool](https://github.com/RightNow-AI/openfang/blob/acf2587e46be174c10200489c9a2d23a39a98aeb/crates/openfang-memory/src/semantic.rs#L171-L229) · [Reported](https://github.com/RightNow-AI/openfang/issues/1251) · 2026-06-16

## OpenHands SDK

OpenHands loads opted-in Markdown indexes from user and project storage into later agent conversations.

In SDK 1.68.0, the combined indexes have a self-reported 6,000-character default budget. An over-budget tier loses earlier whole lines from automatic context while its file stays intact.

[Tool](https://docs.openhands.dev/sdk/guides/persistent-memory) · [Documented](https://github.com/OpenHands/software-agent-sdk/blob/ba2d18e0116df7274451156571d9e0f638a13594/openhands-sdk/openhands/sdk/context/memory.py#L34) · 2026-12-10

## Persistent Agent Memory

Typed agent memories persist with embeddings and support filtered recall and session handoffs.

In v0.1.0 SQLite applies category and tag filters after a global vector shortlist. A shortlist filled by ineligible records can yield an empty result even when eligible memories are stored.

[Tool](https://github.com/CytrexSGR/persistent-agent-memory) · [Code](https://github.com/CytrexSGR/persistent-agent-memory/blob/bb57cf99bf344d8df31f8870a327f166b48023b5/src/persistent_agent_memory/storage/sqlite_store.py#L89-L114) · 2026-04-05

## PersonalClaw

Persists local facts, episodes, and lessons for vector and keyword recall.

In 0.4.5, changing the bound embedding model excludes older vectors from semantic recall until each record is re-embedded. Affected records remain eligible for keyword recall.

[Tool](https://github.com/PersonalClaw/PersonalClaw/blob/cd2a0526585bf01a188b4a26f3477f765ff17a60/docs/architecture/knowledge-memory.md) · [Documented](https://github.com/PersonalClaw/PersonalClaw/blob/cd2a0526585bf01a188b4a26f3477f765ff17a60/docs/architecture/knowledge-memory.md#L587-L637) · 2026-12-11

## Redis Agent Memory Server V0

Keeps working sessions in Redis and extracts persistent records for hybrid recall.

An MCP search limit above 100 can return a successful empty result in V0. REST rejects the input. Server 0.15.2 contains the same catch, and the proposed MCP repair was open.

[Tool](https://github.com/redis/agent-memory-server/blob/843d2078830f7297882316efb1aae0fb7ae1481f/V0/README.md#L13-L35) · [Reported](https://github.com/redis/agent-memory-server/pull/371) · 2026-10-26

## Retrace for macOS

Retrace saves local frames and OCR and provides a history CLI with full-text, hybrid and optional semantic retrieval.

In 0.9.7, semantic-only retrieval requires the opt-in index and an available model. It provides no full-text fallback when those prerequisites are missing, even if the captured text is already searchable.

[Tool](https://github.com/haseab/retrace/blob/f2277bbc31b5c9462e197175447100f1c22a803d/README.md#L307-L324) · [Documented](https://github.com/haseab/retrace/blob/f2277bbc31b5c9462e197175447100f1c22a803d/README.md#L326-L344) · 2026-12-10

## River AI Lab Graph Memory MCP

Stores owner-scoped facts, versions, and typed relationships for hybrid search and graph traversal.

In 0.2.2, a fact with a TTL is omitted from default search and the brief’s recent-facts list even before expiry. Search can include living temporary facts explicitly.

[Tool](https://github.com/river-ai-lab/graph-memory-mcp/blob/24a807a70b16315af4f3be0fcf0ebe4e85abdfcd/docs/features.md#L5-L15) · [Documented](https://github.com/river-ai-lab/graph-memory-mcp/blob/24a807a70b16315af4f3be0fcf0ebe4e85abdfcd/docs/features.md#L73-L80) · 2026-10-28

## Serena Project Memories

Persists named project and global Markdown memories for agent listing, reading and editing.

In Serena 2.1.0 on CPython 3.13.0, a project-memory file named `..md` can abort listing because suffix removal attempts to use `.` as the filename. CPython 3.14.0 preserves the basename in this case. [3.13 stem](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/pathlib/_abc.py#L194-L234) · [3.13 name check](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/pathlib/_local.py#L346-L363) · [3.14 stem](https://github.com/python/cpython/blob/ebf955df7a89ed0c7968f79faec1de49f61ed7cb/Lib/pathlib/__init__.py#L433-L457)

[Tool](https://github.com/oraios/serena/blob/5e4f5cd173c7ff3eed37ee3f1de6c266b937c5dc/src/serena/memories/memory_manager.py#L202-L222) · [Code](https://github.com/oraios/serena/blob/5e4f5cd173c7ff3eed37ee3f1de6c266b937c5dc/src/serena/memories/memory_manager.py#L269-L279) · 2026-10-19

## SimpleMem

Compact dialogue facts persist for semantic, keyword and structured retrieval.

With SimpleMem 0.3.0 and LanceDB 0.37.1, reopening a memory table outside the first ten names could attempt duplicate creation and fail. The proposed pagination fix remained open at the check date.

[Tool](https://github.com/aiming-lab/SimpleMem) · [Reported](https://github.com/aiming-lab/SimpleMem/issues/85) · 2026-09-02

## Sipeed PicoClaw

PicoClaw loads curated Markdown memory and dated notes from the workspace into the agent prompt.

In v0.3.1 and the 19 August source, editing only a dated note leaves the ordinary warm prompt cache valid. Later turns can receive outdated notes until the cache rebuilds.

[Tool](https://github.com/sipeed/picoclaw/blob/bbf6893ca7afad27f1d00a0f5a45982a549c6ed6/pkg/agent/memory.go#L108-L155) · [Code](https://github.com/sipeed/picoclaw/blob/bbf6893ca7afad27f1d00a0f5a45982a549c6ed6/pkg/agent/context.go#L535-L543) · 2026-08-19

## SodaMem

Temporal facts, graph relations and source spans persist for lexical, dense and graph retrieval.

In the 18 August daemon report, retrying a Chroma schema mismatch cached a store with degraded vector recall. The same query returned 11 versus 22 citations, self-reported. Responses flagged degradation. The [18 August launcher fix](https://github.com/SodaMem/SodaMem/pull/20) addressed the interpreter mismatch. The degraded-store caching issue remained open on 12 December.

[Tool](https://github.com/SodaMem/SodaMem) · [Reported](https://github.com/SodaMem/SodaMem/issues/15) · 2026-08-18

## SwitchBot AI MindClip

Retains transcripts, summaries and extracted tasks for Ask AI and OpenAPI retrieval.

OpenAPI returns recording metadata and derived text. It provides neither audio files nor download links, so consumers of that interface cannot replay the recording through it.

[Tool](https://us.switch-bot.com/products/switchbot-ai-mindclip) · [Documented](https://support.switch-bot.com/hc/en-us/articles/42855829148823-AI-MindClip-OpenAPI-Introduction) · undated

## TED-H MCP Memory Server

Typed workspace memories persist in prepared SQLite databases, with local knowledge search and optional search against a populated Oracle backend.

In v0.1.0 memory_search covers knowledge items only. Decisions, resolved issues and questions are available through memory_list and memory_get and are excluded from search results.

[Tool](https://github.com/TED-H-com/mcp-memory-server) · [Documented](https://github.com/TED-H-com/mcp-memory-server/blob/e5c16357f87c68b968a2aa8c1ba84d229fe93065/README.md#L345-L363) · 2026-10-30

## TiMem

Persists dialogue-derived memories at several temporal levels for later retrieval.

At 7e05ffd, the local RealtimeDialogueService search method is a stub that returns an empty list for every query. The retrieval workflow and managed search use separate paths.

[Tool](https://github.com/TiMEM-AI/TiMEM) · [Code](https://github.com/TiMEM-AI/TiMEM/blob/7e05ffda855602a378d4f4a45a3e97e1d1ce4cb9/timem/core/realtime_dialogue_service.py#L229-L237) · 2026-10-26

## TinyHumans OpenHuman

OpenHuman records conversation and source material in scoped memory and supplies relevant recall packs to later turns.

In 0.64.20 source, automatic no-wait recall supplies an earlier completed pack or none. The current-turn option omits the pack when retrieval misses its deadline, even if the lookup later finishes.

[Tool](https://github.com/tinyhumansai/openhuman/blob/0c868ed3a1fc3c234993ebdca9a24ee5c25bd523/crates/openhuman-core/src/memory/README.md#L103-L178) · [Code](https://github.com/tinyhumansai/openhuman/blob/0c868ed3a1fc3c234993ebdca9a24ee5c25bd523/crates/openhuman-core/src/memory/lifecycle/prefetch.rs#L237-L325) · 2026-12-12

## Tokarix Memory Server

Stores typed project memories and weighted links for text, vector, and graph recall.

In source version 0.1.0, bootstrap recall omits plans and review-tagged decisions even when they remain stored. Standalone recall can include unmarked plans or opt into workflow artifacts.

[Tool](https://github.com/tokarix/memory-server/blob/1a9eeec43643be83def123c9d2abe279d6e10d21/README.md#L27-L50) · [Documented](https://github.com/tokarix/memory-server/blob/1a9eeec43643be83def123c9d2abe279d6e10d21/README.md#L49-L66) · 2026-10-29

## Weave MCP

Stores PostgreSQL notes, entities, and evidence-backed claims for hybrid recall and graph traversal.

At revision 93f2421, note results from different retrieval routes are concatenated after scores are merged. A note appearing in several routes can occupy multiple slots in the capped result and displace another match.

[Tool](https://github.com/Sidharth-Singh10/weave/blob/93f2421bee053eca2ec4ffeb6b91c7cf8c5fabea/mcp/README.md#L13-L35) · [Code](https://github.com/Sidharth-Singh10/weave/blob/93f2421bee053eca2ec4ffeb6b91c7cf8c5fabea/mcp/src/recall.rs#L118-L151) · 2026-11-12

## xMemory

Persists dialogue episodes and semantic groupings for hierarchical recall.

At 1a4f9dd, the adaptive LoCoMo reader falls back to ordinary search when its embedding client is absent or its semantic candidate pool is empty. This can bypass hierarchy traversal even when episodes exist.

[Tool](https://github.com/HU-xiaobai/xMemory) · [Code](https://github.com/HU-xiaobai/xMemory/blob/1a4f9dd8abd7f2da86bfe6afe4293a1ea1c63608/evaluation/locomo/xMemory_search_framework.py#L960-L1035) · 2026-10-13

## ZenBrain

Persists facts, episodes, procedures, and pinned memories through configurable storage adapters for coordinated recall.

Core 0.6.1 and MCP 0.3.2 could return empty recall when a competing connection held an exclusive lock on rollback-journal SQLite. Core 0.7.0 and MCP 0.3.3 surface the storage error.

[Tool](https://github.com/zensation-ai/zenbrain/blob/61e6c0247f31a6d50ee3705f31d940a05fdeb6a1/README.md#L235-L251) · [Reported](https://github.com/zensation-ai/zenbrain/releases/tag/v0.7.0) · 2026-11-23

## zuzu

zuzu stores personal notes for its texting assistant and makes eligible notes available to connected AI apps.

The MCP read tool omits lines saved by the requesting app. Another connected app can read those lines if they pass the other read filters.

[Tool](https://zuzu.ai/docs/mcp) · [Documented](https://zuzu.ai/docs/mcp) · 2026-12-05
