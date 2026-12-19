# Audience and permissions

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## AfterRay

AfterRay stores local computer history and supplies timelines, summaries and scoped evidence reads to agents.

In 0.0.11 source, an expired CLI evidence grant still permits locators and summaries. Evidence reads deny the agent original screenshots, OCR, accessibility trees and audio.

[Tool](https://github.com/loro-dev/afterray/blob/8345e829baea21600feb4f3c8029436524e4cf79/README.md#L23-L69) · [Code](https://github.com/loro-dev/afterray/blob/8345e829baea21600feb4f3c8029436524e4cf79/crates/afterray-protocol/src/cli_access.rs#L19-L100) · 2026-08-28

## Agent Memory for .NET

Stores attributed facts, preferences and supersession records in Neo4j for temporal and owner-scoped recall.

At revision 3f5c257, the default SingleTenant mode resolves operations without an owner to global reads and shared writes. StrictMultiTenant rejects missing owner scope on covered tenant-facing operations.

[Tool](https://github.com/joslat/agent-memory-dotnet) · [Documented](https://github.com/joslat/agent-memory-dotnet/blob/3f5c257453d9c49b8afa92f0c38147a7deff5c2c/docs/getting-started.md#L293-L327) · 2026-11-29

## AgentMemory (npm)

Coding observations and decisions persist for later recall alongside optional editable working-memory slots.

In v0.9.35, when slots are enabled and repositories share one store, the repositories can read or replace the same project slot. Its key includes the label and omits repository identity.

[Tool](https://github.com/rohitg00/agentmemory) · [Code](https://github.com/rohitg00/agentmemory/blob/4b592eab3d5134cc42641a0750b33eac8aa69834/src/functions/slots.ts#L100-L335) · 2026-12-06

## AI Call Studio Caller Memory

Builds returning-contact briefs from saved call outcomes, summaries, captured details, and outstanding callbacks.

Team and agent caller-memory overrides survive changes to the workspace default. An enabled override can keep recall active after the workspace default is set to off.

[Tool](https://aicallstudio.com/docs/contacts/caller-memory) · [Documented](https://aicallstudio.com/docs/contacts/caller-memory) · 2026-12-03

## ai-memory

Compiles lifecycle observations into a Git-backed Markdown wiki for indexed retrieval and cross-agent handoffs.

With ai-memory 3.7.4 and Hermes Agent 1.0.1 in resident gateway mode, the reported hook supplied the gateway directory instead of the conversation's project directory. Captured memories were filed under the wrong project. The issue remains open.

[Tool](https://github.com/akitaonrails/ai-memory/blob/c1966f80cb8f4d8766d8dbb8e97d9a5c29c1e9e0/docs/ARCHITECTURE.md#L15-L23) · [Reported](https://github.com/akitaonrails/ai-memory/issues/2827) · 2026-12-11

## Alexa+ Remember This

Creates, updates, and retrieves durable notes through conversation.

A saved Remember This note is accessible to anyone using a supported Alexa-enabled device signed into the same Amazon account.

[Tool](https://www.aboutamazon.com/news/devices/new-alexa-top-features) · [Documented](https://digprjsurvey.amazon.com/csad/help/node/TyCw3gp8fy2WzKtWxi) · undated

## AnythingLLM

Stores editable global and workspace memories for selection in later context.

In versions 1.13.0 through 1.16.1, automatic workspace extraction in multi-user deployments could overwrite another user's saved memory. Version 1.16.2 enforces owner and workspace scope on updates.

[Tool](https://docs.anythingllm.com/features/memories) · [Reported](https://github.com/Mintplex-Labs/anything-llm/security/advisories/GHSA-p9pc-ccw4-fxc5) · 2026-09-21

## AtomicMemory

Persists extracted facts or verbatim entries for correction and scoped hybrid retrieval.

MCP 0.1.6 verbatim ingestion drops a supplied thread from its outgoing request. The 9 December adapter still sends user scope alone. The recorded request lacked the session ID used for thread-scoped recall.

[Tool](https://github.com/atomicstrata/atomicmemory/blob/a82e24fb9bab92ef7dad22aaff39fe4748ec1e3d/packages/core/README.md#L17-L45) · [Reported](https://github.com/atomicstrata/atomicmemory/issues/81) · 2026-10-12

## Character.AI

Stores Story Memory, pinned messages, and subscriber Facts, with an explicit option to copy Facts into a new chat.

In the May 2026 release, subscribers can copy Facts when starting a new chat. Choosing to start fresh leaves the old chat's Facts out of the new one.

[Tool](https://blog.character.ai/memory/) · [Documented](https://blog.character.ai/memory/) · 2026-05-21

## Claude-Mem

Stores observations, prompts, and summaries for project-scoped context and agent recall.

Before 17.3.2, setup could import linked-worktree prompts under a key omitted by scoped recall. The 9 Dec fix aligns new imports with live capture. It leaves earlier misfiled rows in place.

[Tool](https://github.com/thedotmack/claude-mem/blob/bf7a07ddbd38d2de7eb9844bb12d33e60540ee21/README.md) · [Reported](https://github.com/thedotmack/claude-mem/pull/6941) · 2026-12-09

## CrewAI

Unified memory stores scoped observations with embeddings and metadata for ranked recall.

When consolidation updates an existing private record, the replacement loses its source and privacy flag. It can then pass the private-record recall filter for another source. Version 1.15.52 retains this behavior.

[Tool](https://docs.crewai.com/v1.15.52/en/concepts/memory) · [Reported](https://github.com/crewAIInc/crewAI/issues/8866) · 2026-10-31

## Databricks Agent Memory

The service persists actor-scoped text for lexical and semantic recall, with optional distillation from conversation history.

Each search selects one actor. In the managed beta, store READ permits reads across actors, and store WRITE permits reads and writes across actors.

[Tool](https://docs.databricks.com/aws/en/agents/agent-memory/managed-memory) · [Documented](https://docs.databricks.com/aws/en/agents/agent-memory/store-permissions) · 2026-11-23

## Devin Personal Memory

Persists personal lessons and preferences in a Git-backed Markdown drive with a startup index and on-demand reads.

Automation-started sessions skip personal memory reads and writes. A correction learned in an interactive session does not reach an automation through this personal store.

[Tool](https://docs.devin.ai/product-guides/memory) · [Documented](https://docs.devin.ai/product-guides/memory) · undated

## Dify

An embedded Agent V2 participant can restore its persisted session on later turns in the same Chatflow conversation.

Historically, an embedded Agent App on 1.16.1 could miss its previous Chatflow turn. Version 1.17.1 shipped conversation-scoped continuity and participant-version pinning on 2026-09-10. Default Chatflow enablement followed in 1.21.0.

[Tool](https://github.com/langgenius/dify) · [Reported](https://github.com/langgenius/dify/issues/41734) · 2026-09-03

## Dock

Agents retain lessons for later work and can look up saved notes.

From desktop 0.0.160, a confirmed Chief of Staff can edit another agent's lessons under the same owner. That role cannot delete the other agent's lesson.

[Tool](https://trydock.ai/changelog/2026-09-18-chief-of-staff-across-your-agents) · [Documented](https://trydock.ai/changelog/2026-09-18-chief-of-staff-across-your-agents) · 2026-09-18

## dot-opencode/memory

Git-backed Markdown facts persist in workspace, group and project stores and are recalled through indexes and linked files.

In v0.2.3 a fresh worktree lacks memory links. Default initialization under a different basename can bind it to a separate project store, leaving the original project facts outside that worktree’s recall.

[Tool](https://github.com/dot-opencode/memory) · [Documented](https://github.com/dot-opencode/memory/blob/0ed84769db0ee20be9b357c49efa7d00a9c4cec8/README.md#L274-L284) · 2026-12-12

## Dust Agent Memory

An enabled Dust agent saves private entries for each user and reuses them in that user's later conversations with the agent.

A run without an end-user identity cannot read or write Agent Memory. A userless API-key run therefore cannot use entries saved from the user's chats.

[Tool](https://docs.dust.tt/docs/user-documentation/agents/tools/agent-memory) · [Documented](https://docs.dust.tt/docs/user-documentation/agents/tools/agent-memory#limits) · 2026-12-07

## Engram

SQLite retains observations and summaries, with topic keys for revision and scope filters for full-text recall.

In v3.7.2 and the 10 Dec 2026 snapshot, enrolled cloud sync and local project export include project-associated observations labeled personal. Recipients with access to the sync target can receive them.

[Tool](https://github.com/Gentleman-Programming/engram) · [Documented](https://github.com/Gentleman-Programming/engram/blob/2b5772c73db00d5c6292fdbf69a76c48af7a9214/docs/TEAM-USAGE.md#L20-L37) · 2026-12-10

## Fieldy

Stores conversation transcripts and summaries for later search and conversation-scoped AI Chat.

Guide revision 3.2 says making a shared conversation private disables its URL. Sharing it again reactivates the same URL, restoring transcript and summary access to anyone who kept it.

[Tool](https://www.fieldy.ai/guides/fieldy-app) · [Documented](https://www.fieldy.ai/guides/fieldy-app#controlling-access) · 2026-08

## Glean Assistant

Stores user-saved facts and learned work preferences for later Assistant chats.

Glean agents do not read Assistant memories by default. A preference saved in Assistant can be absent when an agent workflow runs.

[Tool](https://docs.glean.com/user-guide/assistant/memory-personalization) · [Documented](https://docs.glean.com/user-guide/assistant/memory-personalization#will-glean-use-memory-in-agent-conversations) · 2026-12-01

## Grok Build Memory

Persists workspace and global Markdown notes and consolidates captured observations into topical memory for later sessions.

The 29 September source documents that switching memory off during a session leaves its files and saved settings intact. A new session can read the same notes when its effective configuration enables memory.

[Tool](https://grok.com/news/grok-build-memory) · [Documented](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/13-memory.md#L69-L86) · 2026-09-29

## HiMem

Persistent episodes and notes support hybrid recall and optional note updates from retrieved evidence.

At 0cd4a25, search with only agent or run identifiers in filters fails before retrieval. The helper counts only an explicit user ID argument, although the error names agent and run IDs as alternatives.

[Tool](https://github.com/jojopdq/HiMem) · [Code](https://github.com/jojopdq/HiMem/blob/0cd4a2500f91a0353178c9e380e491c99a0ad61f/himem/memory/utils.py#L91-L108) · 2026-01-10

## Hyperspell

Stores connected work context and agent work summaries for later retrieval under Hyperspell's visibility rules.

Shared imports do not inherit upstream access lists. Without an applicable filter, a document restricted at its source can become retrievable by other organization members' agents.

[Tool](https://docs.hyperspell.com/core/permissions) · [Documented](https://docs.hyperspell.com/core/permissions#shared-and-personal-data) · undated

## Insieme.AI

Insieme.AI extracts categorized memories from standard conversations by default and uses them to personalize later replies.

Policy 2.6.0 keeps Roleplay transcripts separate and extracts no memories or summaries from them. Roleplay can still use saved facts from standard conversations as read-only context.

[Tool](https://www.insieme.ai/privacy) · [Documented](https://www.insieme.ai/privacy) · 2026-12-01

## Jamy AI

Ask Jamy retrieves answers across saved meeting records, call transcripts and reports.

On 30 November 2026 a verified purchaser reported losing Pro access and being unable to export previous meetings during a shutdown notice. Scope beyond that account and later recovery remain unverified.

[Tool](https://www.jamy.ai/product/ask-jamy/) · [Reported](https://appsumo.com/products/jamy/reviews/jamy-is-shutting-down-with-only-7-days-404682/) · 2026-11-30

## JiuwenMemory

Extracts and stores scoped agent memories for later lexical, vector and document retrieval.

In v0.2.2, configurable privacy redaction covers inline text and code. Document edits and filesystem watchers fall outside that feature, so material entering through those paths does not receive its redaction.

[Tool](https://github.com/openJiuwen-ai/agent-memory) · [Documented](https://github.com/openJiuwen-ai/agent-memory/releases/tag/v0.2.2) · 2026-12-04

## Khoj

Persists embedded user memories and supplies recent or semantically relevant records to later chats.

In 2.0.0-beta.28 with memory enabled, default-agent recall filters by user alone and can include a qualifying memory saved by a custom agent for that user. Custom-agent recall also filters by agent.

[Tool](https://github.com/khoj-ai/khoj/blob/9258f57dceab19d52a1a0bdac54eb38576c29187/src/khoj/routers/api_chat.py#L969-L975) · [Code](https://github.com/khoj-ai/khoj/blob/9258f57dceab19d52a1a0bdac54eb38576c29187/src/khoj/database/adapters/__init__.py#L2289-L2348) · 2026-03-26

## Krisp

Krisp AI Chat answers about saved meetings and retains prior conversations within their meeting, folder, or list context.

An eligible cross-account import copies the processed meeting, including its transcript and recording. The prior AI Chat history stays in the source account and cannot be resumed from the imported meeting.

[Tool](https://help.krisp.ai/hc/en-us/articles/18440374735644-Get-meeting-insights-with-Krisp-AI-Chat) · [Documented](https://help.krisp.ai/hc/en-us/articles/31867251762332-Import-meetings-from-another-Krisp-account) · 2026-11-17

## Luzia

Luzia saves preferences and supplies saved memories to its reply models for later conversations.

In December 2025, Elcano told Italy’s competition authority that accumulated WhatsApp interactions could not transfer to other channels. The later access order addressed WhatsApp availability. Memory transfer remains unverified.

[Tool](https://www.luzia.com/en/politica-de-privacidad-app) · [Reported](https://www.agcm.it/dotcmsdoc/bollettini/2025/50-25.pdf#page=167) · 2025-12-29

## Memory MCP Server (reasoning traces)

Stores reasoning traces and selected conclusions in SQLite and recalls related memories when a task begins.

In the 1.4.1 project fixture, workspace affinity is a preference. On a shared database, a stronger match from another workspace can rank ahead of a local memory during automatic task recall.

[Tool](https://github.com/ngquocnhat9317/memory-mcp-server/blob/6920b6e7c216b809507f24a32d8d8b28b68b0c0e/README.md#L109-L159) · [Reported](https://github.com/ngquocnhat9317/memory-mcp-server/blob/6920b6e7c216b809507f24a32d8d8b28b68b0c0e/src/__tests__/wave3b-recall-scoping.test.ts#L178-L200) · 2026-11-16

## Model Studio Memory Store

Managed Agents reuse mounted versioned files or Bailian facts, skills and profiles across sessions.

Archiving a built-in store prevents writes and new mounts. Existing session mounts become read-only and can still retrieve its contents.

[Tool](https://help.aliyun.com/en/model-studio/managed-agents-memory-store) · [Documented](https://help.aliyun.com/en/model-studio/managed-agents-memory-store) · undated

## Neo4j Agent Memory

Stores conversations, entities, preferences and reasoning traces for vector and graph retrieval.

In Python SDK 0.8.0 on Bolt, identical name-and-type pairs can share an entity node across users in the same graph even with user-scoped candidate resolution enabled.

[Tool](https://pypi.org/project/neo4j-agent-memory/0.8.0/) · [Documented](https://github.com/neo4j-labs/agent-memory/blob/f5dfb798a5cea3ebdead6325d9a25e352d1d545a/CHANGELOG.md#L437-L451) · 2026-10-22

## NeuroMCP

Captures coding activity in local logs and consolidates it into project wiki memory for later recall.

In 0.30.1, consolidation could file work under the starting repository when the work happened elsewhere. A maintainer reported a release missing from its project page. Version 0.30.2 fixes attribution with the updated capture hook.

[Tool](https://github.com/AdelElo13/neuromcp/blob/890181d2a60b8ca0de7d0e4d6e42432ca7c0e577/README.md) · [Reported](https://github.com/AdelElo13/neuromcp/blob/890181d2a60b8ca0de7d0e4d6e42432ca7c0e577/CHANGELOG.md#L6-L32) · 2026-10-15

## Notta

Notta Brain searches saved meeting records and workspace library files and can focus on selected sources.

Changing workspace sharing applies to newly uploaded library PDFs. Existing PDFs keep their prior access settings and lack per-file permission controls, so earlier shared PDFs remain available under their original rules.

[Tool](https://www.notta.ai/en/features/notta-brain) · [Documented](https://support.notta.ai/hc/en-us/articles/46061654550939-Upload-and-Analyze-Files-with-Notta-Brain) · 2026-09-18

## Nysa

Stores source-linked facts from team communications for later agent retrieval under the caller’s access rules.

Deploying new visibility rules leaves previously stored facts under their earlier rules until reprocessing. Changes to source participants can separately remove participant access.

[Tool](https://usenysa.com/) · [Documented](https://docs.usenysa.com/guides/access/#fact-visibility) · undated

## Otter

Stores conversations that AI Chat uses for later questions, including shared meetings the user can access.

When the owner’s Basic-plan limits archive a shared conversation, recipients lose access even on paid plans. The conversation remains in the owner’s account.

[Tool](https://help.otter.ai/hc/en-us/articles/19682180167575-Otter-AI-Chat-Overview) · [Documented](https://help.otter.ai/hc/en-us/articles/26011568967447-What-happens-to-my-conversations-if-I-cancel-downgrade-or-change-my-Otter-plan) · 2026-11-11

## Poke

Keeps agent memory on the account shared by its linked messaging channels.

An account merge carries over memory from the selected account only. Memories saved solely on the other account are unavailable through the merged account.

[Tool](https://poke.com/docs/merging-accounts) · [Documented](https://poke.com/docs/merging-accounts) · undated

## Qoder Desktop

Qoder reuses device-local preferences and repository memories and can sync eligible records to an account.

Enabling sync on a shared computer can upload eligible memories created by another account into the current account. Disabling sync leaves existing cloud copies.

[Tool](https://docs.qoder.com/qoder/memory) · [Documented](https://docs.qoder.com/qoder/memory#sync-memories-across-devices) · undated

## Qwen Code

Qwen Code saves private project topics and a Markdown index for later sessions.

Since 0.29.0, Qwen-created task worktrees share the originating store by default. A directly opened linked checkout selects memory by its own path. In local-memory mode, Qwen uses the current checkout’s memory directory. [Memory path selection](https://github.com/QwenLM/qwen-code/blob/fc37258906ff171d75e5af59450fbe77aab8a988/packages/core/src/memory/paths.ts#L132-L142)

[Tool](https://github.com/QwenLM/qwen-code/blob/fc37258906ff171d75e5af59450fbe77aab8a988/docs/users/features/memory.md#L96) · [Documented](https://github.com/QwenLM/qwen-code/blob/fc37258906ff171d75e5af59450fbe77aab8a988/docs/users/features/memory.md#L96) · 2026-12-12

## Sana from Workday

Meeting Agent stores recordings, transcripts, and summaries that Sana can use for questions across meetings.

Sana applies the sharing preference when the meeting is recorded. Tightening the preference affects future recordings and leaves previously authorized viewers able to access meetings already shared with them.

[Tool](https://intercom-help.eu/workday-sana/en/articles/695316-meeting-agent) · [Documented](https://intercom-help.eu/workday-sana/en/articles/695316-meeting-agent) · 2026-12-10

## Sessions MCP

Archived transcripts and approved repository, group and workflow memories support agent recall and Git-aware handoffs.

In v1.35.2, a missing or malformed group map omits approved group memories without an error. Repository and workflow matches can still return.

[Tool](https://github.com/nicknisi/sessions/blob/6d8468696114bb204b4caa049d9b6c1551bd3da6/README.md) · [Code](https://github.com/nicknisi/sessions/blob/6d8468696114bb204b4caa049d9b6c1551bd3da6/src/memory/group.test.ts#L218-L275) · 2026-12-02

## tl;dv

Ask tl;dv answers from selected saved meetings and keeps conversations in AI Reports.

In the filtered Meetings library, Select All initially includes the first 24 visible matches, self-reported. Older matching meetings remain outside the answer scope until loaded and selected.

[Tool](https://support.tldv.io/en/articles/9207514-how-to-use-ask-tl-dv-ai) · [Documented](https://support.tldv.io/en/articles/9207514-how-to-use-ask-tl-dv-ai) · 2025-11-24

## Twilio Conversation Memory

Stores identity-linked traits, observations, and summaries for retrieval through the Recall API.

An email-only follow-up can create a second profile if the address was never linked to the earlier SMS profile. The agent then starts without that SMS history.

[Tool](https://www.twilio.com/docs/conversations/memory) · [Documented](https://www.twilio.com/docs/conversations/memory/identity-resolution#proactive-profile-hydration) · undated

## Vainplex Cortex

Stores workspace threads and decisions for startup context and pre-compaction carryover.

In npm v0.5.1, later agents with separate workspaces could miss their bootstrap file because the hook reused the first workspace. npm v0.5.3 resolves the workspace per event.

[Tool](https://raw.githubusercontent.com/alberthild/vainplex-openclaw/250cb631ebe305c5ad268b0ae5faeab28b3130d9/packages/openclaw-cortex/README.md) · [Reported](https://github.com/alberthild/vainplex-openclaw/issues/15) · 2026-03-19

## Vexillon MIRA

MIRA saves atomic facts for semantic recall through explicit requests and optional automatic extraction.

In 0.399.0 source, a recognized non-recording request skips fact, graph and wiki extraction. The turn still enters working history and can inform later turns in the same conversation.

[Tool](https://github.com/Vexillon-ai/MIRA/blob/dad571d1ba286b6cdf21012a5be2f1136e105478/mira-docs/features.md#L61-L66) · [Code](https://github.com/Vexillon-ai/MIRA/blob/dad571d1ba286b6cdf21012a5be2f1136e105478/src/agent/core.rs#L2262-L2323) · 2026-12-09

## Voiceflow Agent Memory

Keeps eligible custom variables under a runtime user identity for later prompts, conditions, and tools.

With Remember callers across calls off, each phone call receives a fresh runtime identity, so eligible variables from earlier calls do not carry over.

[Tool](https://www.voiceflow.com/docs/documentation/build/agent-memory) · [Documented](https://www.voiceflow.com/docs/documentation/build/voice#returning-callers) · 2026-12-09

## ZeroClaw

Consolidates conversation turns into durable memory and retrieves relevant entries for later prompts.

In 0.9.0 SQLite, session-scoped keyword recall with no query vector excludes matching global Core entries. A saved fact outside the session can therefore be absent from that recall.

[Tool](https://github.com/zeroclaw-labs/zeroclaw/blob/6c78ba59bce6a3d5079cf0c0310488770e264ad4/crates/zeroclaw-memory/src/consolidation.rs#L103-L139) · [Code](https://github.com/zeroclaw-labs/zeroclaw/blob/6c78ba59bce6a3d5079cf0c0310488770e264ad4/crates/zeroclaw-memory/src/sqlite.rs#L1304-L1324) · 2026-11-12
