# Attribution and support

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## agent-longterm-context

SQLite retains an append-only event ledger and versioned state for lexical recall and startup injection of confirmed constraints.

In v0.9.3 a bank with no trusted user events can save a new item as confirmed without trusted provenance, even when verification is requested. This is an explicit compatibility case.

[Tool](https://github.com/kimseungdae/agent-longterm-context) · [Code](https://github.com/kimseungdae/agent-longterm-context/blob/b4316dda5ef3779a8a847052f89948989f2aedd4/test/provenance.test.mjs#L10-L27) · 2026-12-11

## Amazon Bee

Bee saves conversation transcripts, summaries, tasks and insights for later recall and assistance.

A 9 December 2026 Bee Eclipse hands-on review reported wrong speaker attribution for calls and voice notes in saved transcripts and summaries. The app build and error rate were unspecified.

[Tool](https://www.aboutamazon.com/news/devices/amazon-personal-ai-bee-frontier-bee-eclipse) · [Reported](https://www.engadget.com/2340613/bee-eclipse-review-ai-note-taker-with-room-to-improve/) · 2026-12-09

## Composal Sparks

Persistent agents retain managed memory, files, and conversation history across tasks.

V2 marketplace adoption creates a private copy of the listed memory. Listing edits leave earlier copies intact. Removing the listing disables its link while adopted agents retain their copied memory.

[Tool](https://composal.com/docs/persistent-agents) · [Documented](https://composal.com/docs/persistent-agents#marketplace) · undated

## Episodic Memory

Archived conversations, summaries and indexed exchanges support CLI and MCP recall.

In v1.6.0, the indexer could summarize the parent instead of the delegated work. The sync path already read the delegated transcript. The [22 November fix](https://github.com/obra/episodic-memory/pull/208) was untagged and leaves previously accepted summaries in place.

[Tool](https://github.com/obra/episodic-memory) · [Reported](https://github.com/obra/episodic-memory/issues/205) · 2026-11-07

## Fellow

Fellow stores meeting recordings, transcripts, and notes for Ask Fellow, and retains preferences across chats when Memories is enabled.

When multiple speakers share a microphone, matching names from past meetings requires workspace membership and enabled voice recognition. Unidentified external speakers can retain generic transcript labels.

[Tool](https://help.fellow.ai/en/articles/9077100-ask-fellow-your-ai-powered-meeting-assistant) · [Documented](https://help.fellow.ai/en/articles/10657637-speaker-identification-for-remote-hybrid-meetings) · 2026-10-07

## Guru Knowledge Agents

Keeps the source set of an existing chat and saves approved Operator Mode skill changes for later questions.

Disconnecting a source from a Knowledge Agent leaves it usable in an older thread that began while the source was connected.

[Tool](https://help.getguru.com/articles/8697127383-using-operator-mode-to-configure-your-knowledge-agent) · [Documented](https://help.getguru.com/articles/5787420448-best-practices-troubleshooting-missing-or-unexpected-ai-answers) · undated

## LiCoMemory

Stored dialogue chunks, entity relations and summaries supply temporally ranked evidence for answers.

At a844d99, the query result omits session IDs. The runner supplies an empty list, so the session-match evaluator returns zero even when chunks or summaries reach the answer model.

[Tool](https://github.com/EverM0re/LiCoMemory) · [Code](https://github.com/EverM0re/LiCoMemory/blob/a844d993f77f947f682a0a52ec2825f2950bc0b3/query/query_processor.py#L149-L189) · 2026-01-06

## MOOSEDev

Stores project decisions and constraints linked to code entities and returns them in dossiers.

In 0.15.0, mint leaves a moved entity unresolved when more than one successor matches. Its existing record links remain on the old entity until relinked.

[Tool](https://github.com/Trivyn/moosedev/blob/8d4f7cd84b994f732320eb2fe6b332e2bc8a818a/docs/reference.md#L20) · [Documented](https://github.com/Trivyn/moosedev/blob/8d4f7cd84b994f732320eb2fe6b332e2bc8a818a/docs/reference.md#L157-L169) · 2026-11-30

## MuseMemory

Persists coding-agent memories with source anchors for project context and recall.

In 3.6.0, the default write gate admits a memory when a changed symbol body makes its recorded hash stale. The anchor is marked drifted. Strict policy rejects the write.

[Tool](https://github.com/harshsinghmp/musememory/blob/0c9cd63af37384860a440ef5dbc947a44c6ff266/docs/agent-reference.md#L306-L329) · [Code](https://github.com/harshsinghmp/musememory/blob/0c9cd63af37384860a440ef5dbc947a44c6ff266/src/anchors/verify-write.ts#L120-L225) · 2026-12-01

## RedPlanetHQ CORE

Stores integration activity and source-linked episodes and statements for later agent retrieval.

In the 6 December revision, successful capture of an eyes reaction from someone other than the Slack message author stores an activity attributing the reaction to the author.

[Tool](https://github.com/RedPlanetHQ/core/blob/5092791c8da1c6082fca0c66fd5e7b624fff43a7/docs/memory/how-core-ingests.mdx#L6) · [Code](https://github.com/RedPlanetHQ/core/blob/5092791c8da1c6082fca0c66fd5e7b624fff43a7/integrations/slack/src/create-activity.ts#L95) · 2026-12-06
