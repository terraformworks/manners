# Using recalled context

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## A-Mem

The tested disk-backed adapter stores original text and generated metadata in linked notes for semantic and link-aware recall.

MemCtrl’s default vendored adapter scored 31.9 percent Forget control and 0.6 percent joint Withhold control (one success in 179 paired probes) on recall probes after natural-language instructions. Joint success required suppression during the restriction and recall after release.

[Tool](https://github.com/agiresearch/A-mem) · [Measured](https://arxiv.org/html/2612.16892v1#A6.T9) · 2026-12-10

## Bamdra Memory

Persists topics, facts and session state and assembles bounded context for resumed work.

Published v0.3.21 discarded host-supplied messages at the legacy context assembly entry point. Published v0.3.22 returns the supplied message array on that path.

[Tool](https://github.com/bamdra/bamdra-openclaw-memory/blob/e0759a903f5d8ef1bd098a372bcd303398380c73/README.md#L31-L96) · [Code in v0.3.21](https://unpkg.com/@bamdra/bamdra-openclaw-memory@0.3.21/dist/index.js#L1628) · [Code in v0.3.22](https://unpkg.com/@bamdra/bamdra-openclaw-memory@0.3.22/dist/index.js#L1632) · 2026-03-26

## Browser Use Workflow Use

Persists browser demonstrations and agent-generated procedures as parameterized workflows for later replay.

At commit 8b72e5e, a failing deterministic controller step can log that it is attempting agent fallback and then raise. The agent fallback call is disabled in that branch.

[Tool](https://github.com/browser-use/workflow-use/blob/8b72e5e328a9b752212261434dcb065db7ca80ec/README.md#L13-L51) · [Code](https://github.com/browser-use/workflow-use/blob/8b72e5e328a9b752212261434dcb065db7ca80ec/workflows/workflow_use/workflow/service.py#L646-L696) · 2026-11-30

## cc-memory

Versioned facts and searchable summaries persist in SQLite for recall, with file-backed project plans and handoffs.

In v2.18.0, dividing the startup budget across a large topic corpus could leave injected headings with almost no body. v2.19.0 ranks topics, keeps useful bodies and reports omissions.

[Tool](https://github.com/skymanbp/cc-memory/blob/27d94246219567ac9db71c32d2bfe8a91efea159/README.md) · [Reported](https://github.com/skymanbp/cc-memory/releases/tag/v2.19.0) · 2026-12-09

## deja-vu

Indexed coding histories and curated repository notes support cross-harness recall and handoff.

A Magpie fixture using extension v0.25.5 lost the entire hook reply, including an earlier edit, when cached recall exceeded the host limit. The two hook files were unchanged in v0.25.6. The issue remained open.

[Tool](https://github.com/vshulcz/deja-vu) · [Reported](https://github.com/vshulcz/deja-vu/issues/6587) · 2026-12-12

## Dynamic Cheatsheet

Saves a changing cheatsheet and past outputs across tasks, with retrieval in selected variants.

In April 2025, the authors self-reported 44.0% for cumulative memory and 53.2% for standard inference without memory on GPT-4o MMLU-Pro Engineering.

[Tool](https://github.com/suzgunmirac/dynamic-cheatsheet/blob/5cfe3c37e8e52b1d858d0f3df46e7f17c50991b9/run_benchmark.py#L170) · [Reported](https://arxiv.org/html/2504.07952v1#S3.T1) · 2025-04-10

## FirstBatch mem-agent

Lets a model write, revise, and navigate persistent Markdown files for later answers.

StructMemEval v4 measured 16% count-based accuracy and 98% tree-based accuracy with Gemini 3.1 Pro on its main set without hints. The evaluation used a modified mem-agent and cleared recent dialogue after each input.

[Tool](https://github.com/firstbatchxyz/mem-agent) · [Measured](https://arxiv.org/html/2602.11243v4#S4.T2) · 2026-10-01

## Google Research ReasoningBank

Stores strategies distilled from successful and failed runs and retrieves relevant strategies for later tasks.

A 1 June WebArena Shopping report using Gemini 2.5 Flash on Google AI Studio averaged 45.99% with ReasoningBank in two runs and 50.05% without memory in five. Each run had 187 tasks.

[Tool](https://github.com/google-research/reasoning-bank) · [Reported](https://github.com/google-research/reasoning-bank/issues/11) · 2026-06-01

## Hipocampo

Keeps project handoffs in Markdown and delivers a bounded excerpt after compaction.

Before the project's 29 September repair, an oversized handoff's header filled the preview and hid live state in all 72 checked previews, self-reported. Header removal and excerpting restored live state in the next six checked compactions, self-reported.

[Tool](https://github.com/JhouCode/hipocampo/blob/348688b42df52b5d0f4310d87c04c2da18160e5c/scripts/bastao-entrega.py#L87-L149) · [Reported](https://ksmit.com.br/en/blog/hipocampo#s5-4) · 2026-10-08

## Kaelio ktx

Reviewed corrections and business context persist as searchable wiki pages and executable definitions for data agents.

In v0.17.1, one literal dotted column in a connection's manifest can fail source loading. The semantic query path aborts before SQL generation, including when the query targets another source on that connection.

[Tool](https://docs.kaelio.com/ktx/docs/concepts/the-context-layer) · [Code](https://github.com/Kaelio/ktx/blob/bfda194e7d0e32a9d4e8d6ac3124c26d9cc28490/packages/cli/src/context/sl/semantic-layer.service.ts#L1033-L1149) · 2026-12-08

## Lossless Claw

Persists messages and linked summaries in SQLite for context assembly and explicit expansion.

With Lossless Claw 1.0.0 and OpenClaw 2026.9.1, a paired offline reproduction preserved stored image bytes but produced zero native image inputs with the plugin and one without it. A released rehydration fix is unverified.

[Tool](https://github.com/Martian-Engineering/lossless-claw/blob/4a116f4d98a10066de0efd590a687d29450fba41/docs/configuration.md) · [Reported](https://github.com/Martian-Engineering/lossless-claw/issues/708#issuecomment-5547246410) · 2026-09-04

## MeetGeek

Chat with Meetings answers from recent personal meeting records and keeps past conversations available.

In a 19 November 2026 Basic-plan Google Meet test, a broad deadline question elicited general tax guidance. A question naming the meeting returned the corrected date, which was present in the saved transcript. The answer gave no source link.

[Tool](https://support.meetgeek.ai/en/articles/11419367-ai-chat-quickstart-guide) · [Reported](https://www.testnotes.com.au/meetgeek-review) · 2026-11-19

## Memori

Stores instrumented turns, derives facts, and injects relevant memories into later model calls.

In the generic Python chat path of released 3.3.6 and the inspected 3.3.7 source, qualifying recall can raise TypeError before the model call when the first message is a system message with list-valued content.

[Tool](https://github.com/MemoriLabs/Memori/blob/574b1ea3e876f100ef82c37817d603eb7e258e59/README.md#L137-L170) · [Reported](https://github.com/MemoriLabs/Memori/issues/647) · 2026-10-31

## MemoryLake

Stored facts persist in scoped memory and can be attached to model requests by Memory Router.

Using CLI v20261015 with a narrow system prompt, an October report found Haiku 4.5 missed an answer when memory followed the question. The same evidence before it restored the answer in that test. The announced server change has no verified rollout.

[Tool](https://docs.memorylake.ai/features/memorylake/api-reference/overview) · [Reported](https://github.com/memorylake-ai/memorylake-cli/issues/84) · 2026-10-19

## Microsoft Agent Framework

The local history provider keeps messages in checkpointable session state and reloads them on later runs.

In the reported Python 1.8.0 workflow, a custom approval retry that resent the full transcript to the same executor could duplicate turns already held in the executor cache and session history.

[Tool](https://learn.microsoft.com/en-us/agent-framework/get-started/memory) · [Reported](https://github.com/microsoft/agent-framework/issues/8496) · 2026-09-18

## OSU-NLP SkillWeaver

Stores browser functions learned through exploration and retrieves relevant functions for later tasks.

In the 24 October SkillShift-Bench source-trained comparison, task success fell from 35.13% on clean source sites to 17.80% on clean evolved sites and 9.71% on evolved sites with execution blockers.

[Tool](https://github.com/osu-nlp-group/SkillWeaver) · [Measured](https://arxiv.org/html/2610.33528v1#S5.T1) · 2026-10-24

## Perplexity answer memory

Uses relevant prior questions and answers to personalize later threads. Eligible paid plans can also use saved Notes.

On plans with Notes, turning off Use search history leaves enabled Notes available. Free accounts have only the search-history control. Incognito disables both inputs for that thread.

[Tool](https://www.perplexity.ai/help-center/en/articles/10968016-memory) · [Documented](https://www.perplexity.ai/help-center/en/articles/10968016-memory) · undated

## PlugMem

Persists linked episodes, semantic facts, and procedures in Chroma for graph retrieval.

In the self-reported PersonaMem-v2 comparison with Qwen3.6-27B and core pin 3b2ce75, oracle-selected PlugMem units yielded lower answer accuracy than oracle raw context. The comparison includes uncertainty from mapping source turns to stored units.

[Tool](https://github.com/TIMAN-group/PlugMem) · [Reported](https://arxiv.org/html/2610.34073v1#A3.F13) · 2026-10-25

## SillyTavern

Indexes chat messages by vector similarity and inserts selected messages into later generations.

In v1.19.1, opt-in indexing can keep an ordinary hidden message’s vector. Generation filters the hidden message before interception, so automatic chat recall cannot insert it from the filtered chat.

[Tool](https://github.com/SillyTavern/SillyTavern) · [Code](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/script.js#L4493-L4564) · [Opt-in indexing](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/vectors/index.js#L454-L475) · [Recall hit matching](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/vectors/index.js#L818-L854) · 2026-11-19

## TencentDB Agent Memory

Distills agent work into reusable memory and skills that its proxy supplies during later tasks.

In Figure 4 of the 1 November 2026 evaluation, an agent followed a delivered skill from a different bug into the wrong component. It subsequently recovered and the task passed.

[Tool](https://github.com/TencentCloud/TencentDB-Agent-Memory) · [Reported](https://arxiv.org/html/2611.01718v1#S4.SS3) · 2026-11-01

## Virling agentmem

Project decisions and handoffs persist in Markdown for MCP reads and startup context.

In v0.8.1, the startup hook includes pinned memory bodies even when linked files are flagged as changed or missing. It adds a warning and still supplies the bodies.

[Tool](https://github.com/virling/agentmem/blob/52f576351607715bc0c04fc7d62a9e5ccf5da2c7/README.md) · [Code](https://github.com/virling/agentmem/blob/52f576351607715bc0c04fc7d62a9e5ccf5da2c7/src/hooks.js#L14-L28) · 2026-11-30

## WRITER Agent Memory

Extracts personal work context from sessions and reuses it alongside eligible team memories in later responses.

Disabling Enterprise Brain stops new sessions from applying Agent Memory. The switch leaves previously applied context in existing sessions unaffected.

[Tool](https://support.writer.com/articles/4972781381-understanding-writer-agent-memory) · [Documented](https://support.writer.com/articles/1084779827-how-to-configure-enterprise-brain#what-happens-to-existing-sessions-when-i-turn-off-enterprise-brain) · undated
