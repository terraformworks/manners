# Missing inputs

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## AstraMemory Local

Distills coding-agent transcripts into typed SQLite memories and retrieves them through hybrid search.

In v0.23.0, standalone stdio can recall and directly save memories. It lacks the HTTP listener and worker needed for automatic transcript capture and distillation, so a working connection can leave new transcripts unrecorded.

[Tool](https://github.com/astragenie/astramem-local) · [Documented](https://github.com/astragenie/astramem-local/blob/c50307812dfc37dcc9565761eb9c5c444d3f6a48/README.md#L144-L181) · 2026-11-06

## Avoma

Global Ask uses processed meeting transcripts, curated clips, and configured email and revenue sources, and retains prior chats.

If the attendee the Zoom bot joined through leaves while an invited teammate with Zoom connected is absent, only that teammate can bring it back. If the teammate misses the retry window, Avoma keeps only the portion already recorded.

[Tool](https://help.avoma.com/global-ask-avoma) · [Documented](https://help.avoma.com/zoom-recording-rules-and-limits) · undated

## Backboard Memory

Enabled requests derive or retrieve durable memories shared across threads for the same assistant.

Send Message defaults Lite memory to off. If neither Lite nor Pro memory is enabled, a reply can complete without recalling or saving assistant memory.

[Tool](https://docs.backboard.io/concepts/memory) · [Documented](https://docs.backboard.io/api-reference/threads/send-message) · undated

## CtrlB Recall

Captures coding transcripts as searchable blocks for cross-session recall and subsequent-action lookup.

In 0.3.0 and the 28 Nov source, Claude Code transcript backfill can hit its upload deadline and return ordinary counts with unread records. The command can report zero failed files and exit successfully while recall has only the uploaded portion.

[Tool](https://docs.ctrlb.ai/recall) · [Code](https://github.com/ctrlb-hq/ctrlb-agent/blob/1d4ff1af12e9393af03c9ab9aefb3e24ea65ce6d/lib/rows_claude.py#L570-L585) · [Backfill exit status](https://github.com/ctrlb-hq/ctrlb-agent/blob/1d4ff1af12e9393af03c9ab9aefb3e24ea65ce6d/bin/backfill.py#L142-L155) · 2026-11-28

## ECC Continuous Learning v2

Persists tool observations and derives scoped instincts that can become reusable skills.

With ECC 2.2.3 and source 4adeee6 on native Windows, the reported pre-observe hook timed out when startup overhead exhausted the margin above its inner deadline. Observation processing could be interrupted. The proposed timeout change remains open.

[Tool](https://github.com/affaan-m/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/continuous-learning-v2/SKILL.md#L79-L113) · [Reported](https://github.com/affaan-m/ECC/issues/4254) · 2026-12-09

## Fireflies

Stores meeting records and recaps that Global AskFred searches across past meetings.

The meeting bot creates no recap when a meeting ends below Fireflies’ self-reported three-minute threshold.

[Tool](https://guide.fireflies.ai/articles/1512776728) · [Documented](https://guide.fireflies.ai/articles/4708529470-why-fred-did-not-join-your-meeting-troubleshooting-guide) · 2026-11-27

## Gemini Memory Bank

Extracted facts persist under an immutable scope for later retrieval, and structured profiles support a separate lookup.

On LongMemEval Small with GPT-4o answering, Redis self-reported 42.4% task-averaged accuracy for its spring Vertex Memory Bank run. Redis attributed misses to extraction omitting one-off details, counts and dates.

[Tool](https://docs.cloud.google.com/gemini/platform/scale/memory-bank/fetch-memories) · [Reported](https://redis.io/resources/agent-memory-benchmark-report/) · 2026-09-21

## Grain

Ask Grain searches accessible meeting transcripts and notes and can update meeting records or personal settings.

During the resolved 4 November 2026 upstream incident, 142 local captures never started and 19 ended early, both self-reported. Affected meetings had no local recording or only a partial one.

[Tool](https://support.grain.com/en/articles/9189989-ask-grain-ai) · [Reported](https://www.grainstatus.com/incidents/h9d35spk8963) · 2026-11-04

## HeyMasha

HeyMasha remembers people, projects and preferences in its Telegram assistant and retrieves them by meaning for later replies.

Direct-model chat has no assistant memory or filing. Content entered there is unavailable as durable assistant memory after returning to normal mode.

[Tool](https://heymasha.com/features) · [Documented](https://heymasha.com/features) · undated

## Hippo Memory

Persists corrections and lessons in SQLite for pinned-rule injection and matching-note recall.

In 3.23.0, a labelled correction with its because clause in a later sentence could stay unpinned and miss standing-rule injection. Version 3.23.1 handles eligible later clauses. Reasonless labelled orders still do not pin.

[Tool](https://github.com/kitfunso/hippo-memory/blob/e54c39c63988c0a0e9ffe3b8c3eeab5385790243/README.md#L497-L527) · [Reported](https://github.com/kitfunso/hippo-memory/blob/d531e7e6a1af2dcd319151846023c59ab265fe43/CHANGELOG.md#L3-L9) · 2026-12-11

## Littlebird

Retains foreground desktop context and meeting transcripts for later chat and routines.

With team screen capture enabled, selecting Only allowed apps still permits capture from every app until an admin adds the first allowed app. App lists apply per platform.

[Tool](https://littlebird.ai/blog/what-does-littlebird-actually-see) · [Documented](https://docs.littlebird.ai/docs/team-data-controls/#screen-capture) · undated

## Looki L1

Retains uploaded audiovisual clips for later journal browsing, recaps and assistant queries.

In a July 2026 hands-on review, 91mobiles reported that AI mode sometimes missed moments the reviewer considered important. The tested firmware and miss rate were unspecified.

[Tool](https://www.looki.ai/products/looki-l1) · [Reported](https://www.91mobiles.com/reviews/looki-l1-review/amp/) · 2026-07-13

## memcp

SQLite stores coding-agent transcripts and tool history for later recall through MCP.

In the 1 August 2026 v0.1.0 source, importing a transcript whose identity is already stored skips the write. Additions or corrections under that identity stay absent from the indexed transcript.

[Tool](https://github.com/nnyannya-tech/memcp) · [Code](https://github.com/nnyannya-tech/memcp/blob/a58f8e627837e3a5636f46de9b02f13755e45339/src/memcp/ingest/pipeline.py#L20-L30) · 2026-08-01

## Moltis

Persists standing Markdown notes, searchable memory and eligible conversation exports for later agent use.

In 20261211.01, switching agent-authored memory writes off leaves default transcript export enabled. New or reset sessions can still cause eligible conversation history to be written into searchable memory storage.

[Tool](https://github.com/moltis-org/moltis/blob/dae3f4d451d9c7fbcebeb7d3e5e570fcde59e631/docs/src/memory-surfaces.md#L33-L77) · [Documented](https://github.com/moltis-org/moltis/blob/dae3f4d451d9c7fbcebeb7d3e5e570fcde59e631/docs/src/memory-surfaces.md#L79-L106) · 2026-12-11

## Notion Agent Memories

Keeps private memories and an About summary for later agent chats and lets authorized Notion MCP clients read or add memories.

Edits made only in pages, comments or connected apps do not automatically update saved memories through Notion Agent's chat-based capture.

[Tool](https://www.notion.com/help/view-your-notion-agent-memories) · [Documented](https://www.notion.com/help/view-your-notion-agent-memories#where-memories-come-from) · undated

## Nox for OpenClaw

Captures observations and recalls context from local Qdrant, fact records and checkpoints.

In the 22 September source, auto-capture can skip an eligible correction when the search output contains its opening 30 characters. A change later in the message can go unwritten.

[Tool](https://github.com/rockywuest/openclaw-memory-local/blob/2602ef9d050727e775859172cf0cf6da8006e1ca/README.md#L60-L78) · [Code](https://github.com/rockywuest/openclaw-memory-local/blob/2602ef9d050727e775859172cf0cf6da8006e1ca/plugins/nox-auto-capture/index.js#L169-L187) · 2026-09-22

## O-Mem

Persists episodes and persona information extracted from dialogue for later recall.

At 46e131a, repeated model-call, JSON parsing, or field-access exceptions make intake retry without an outer attempt limit. The affected message stays out of the working-memory queue while those errors continue.

[Tool](https://github.com/OPPO-PersonalAI/O-Mem) · [Code](https://github.com/OPPO-PersonalAI/O-Mem/blob/46e131ac39af55d456304c61dfb881717044528e/memory_chain/memory_manager.py#L60-L105) · 2025-12-11

## Plaud

Keeps recording files and related material that Ask Plaud uses to answer later questions.

Plaud reports that a paused device recording can end by itself when using Mobile App v4.0.x or later. The completed file contains audio from before the pause. Later audio needs a separate recording.

[Tool](https://support.plaud.ai/hc/en-us/articles/63429926029593-Ask-Plaud-Chat-and-Work-modes) · [Reported](https://support.plaud.ai/hc/en-us/articles/63429935065241-Recording-ends-after-tapping-pause) · 2026-12-11

## Proton Lumo

Stores custom and chat-derived memories to personalize later signed-in conversations.

At the 12 December 2026 client commit, Generate from chats skips project and Ghost conversations. Details mentioned only there are excluded from that command's input.

[Tool](https://proton.me/support/lumo-memory) · [Code](https://github.com/ProtonMail/WebClients/blob/644da7ea392dc3df851b1777c9a7cba40737a643/applications/lumo/src/app/util/memoryHelpers.ts#L129-L185) · 2026-12-12

## Rewind for Mac

The legacy Mac app stored screen and audio history locally for search, questions and meeting summaries.

The final Rewind update disabled new screen and audio capture from 19 December 2025. Ask Rewind gained no new recorded history through that build. Native replay of earlier Rewind archives remains unverified.

[Tool](https://web.archive.org/web/20240108105337/https://www.rewind.ai/) · [Documented](https://web.archive.org/web/20251206003259/https://www.limitless.ai/) · 2025-12-06

## Sentient OS

Selected sources become local Markdown knowledge for Sidekick and optional external recall.

The 13 Nov source rejected Notion responses without a content section. The 2 Dec main-branch repair accepts rows with properties and no body. Release 3.2.5 announces that repair. Both the 3.2.5 and 3.2.9 tags still point to the 13 Nov source. Their binaries are unverified.

[Tool](https://github.com/Sentient-OS-Labs/sentient-os) · [Code](https://github.com/Sentient-OS-Labs/sentient-os/blob/9e2f6c68d31ec03a6c45084a32f706c2731350d7/Sentient%20OS%20macOS/Sources/NotionSource.swift#L367-L387) · 2026-11-13

## sessionwiki

Archived coding conversations and file provenance support search, startup context and agent briefings.

Default summary mode in v0.34.33 keeps compact tool-call summaries for new archives. Once the native source disappears, output omitted during capture is unavailable from that archive.

[Tool](https://github.com/youdie006/sessionwiki/blob/430bbe7dc14b1966f6d194f7ba37dd396443c497/README.md) · [Documented](https://github.com/youdie006/sessionwiki/blob/430bbe7dc14b1966f6d194f7ba37dd396443c497/README.md#L226-L239) · 2026-12-09

## Spacebot

Persists typed memories and graph links for hybrid agent recall.

On v0.5.0, file ingestion repeatedly retried because completion never reached the ingest hook. The reporter confirmed the repair on a patched v0.5.0 build. It merged on 8 Aug 2026.

[Tool](https://docs.spacebot.sh/memory) · [Reported](https://github.com/spacedriveapp/spacebot/pull/612) · 2026-08-08

## SpecStory CLI

Local transcript Markdown and indexed history support search, agent handoffs and native resume.

In October 2026, CLI v2.16.0 skipped chats using Cursor 3.27.14's paged headers, leaving them out of local exports. CLI v2.16.1 contains the paged reader.

[Tool](https://github.com/specstoryai/getspecstory/tree/specstory-cli/v2.16.1/specstory-cli) · [Reported](https://github.com/specstoryai/getspecstory/issues/377) · 2026-10-26

## Synthflow Memory Groups

Summarizes eligible interactions by contact and supplies those summaries to later voice or messaging agents in the same group.

Attaching an agent to a Memory Group does not backfill that agent's earlier conversations. Those interactions remain absent from the group's memory.

[Tool](https://docs.synthflow.ai/memory) · [Documented](https://docs.synthflow.ai/memory#troubleshooting) · 2026-10-06

## Tactiq

Tactiq saves meeting transcripts for Ask AI and retains chats for later review or follow-up.

Tactiq self-reported that affected Google Meet sessions went untranscribed or unsaved on 12 February 2025. It shipped the fix in Chrome extension 3.1.2902 and closed the incident on 13 February. Recovery of affected transcripts is unverified.

[Tool](https://help.tactiq.io/en/articles/11536685-how-to-use-ask-ai-in-tactiq) · [Reported](https://status.tactiq.io/api/v2/incidents/4v99wc4jt9tj.json) · 2025-02-12
