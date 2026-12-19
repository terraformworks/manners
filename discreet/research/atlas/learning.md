# Learning from experience

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Agent Workflow Memory

Stores workflows distilled from earlier browser runs and supplies them to agents solving later tasks.

In September’s GPT-5-mini online adaptation, mean success across three runs on 812 WebArena tasks fell from 54.1% in ordinal order to 49.1% in the first shuffle. The no-memory mean was 54.8%.

[Tool](https://github.com/agent-memory/agent-workflow-memory) · [Measured](https://arxiv.org/html/2608.18066v2#A4.T7) · 2026-09-06

## AgentScope ReMe

Indexes workspace Markdown for later recall and distills changed notes into reusable memory files.

The 11 December 2026 Dream extraction path clips each packed file body at 60,000 characters. Text beyond that cap is absent from the initial extraction input unless separately read.

[Tool](https://github.com/agentscope-ai/ReMe) · [Code](https://github.com/agentscope-ai/ReMe/blob/de444d45391034fb1701c69d69b6084fc0f181bb/reme/steps/evolve/dream/utils.py#L80-L114) · 2026-12-11

## AutoManual

Saves rules, helper procedures, and task examples for later planner trials.

At aeb17e4, the ALFWorld skill bank keys examples by task type. Once a direct success occupies a key, later examples for that type cannot replace it.

[Tool](https://github.com/minghchen/automanual/blob/aeb17e4a4fe8bb43b9eb390b7b0b94a3ca8b9324/automanual_alfworld/autobuild_utils.py) · [Code](https://github.com/minghchen/automanual/blob/aeb17e4a4fe8bb43b9eb390b7b0b94a3ca8b9324/automanual_alfworld/autobuild_utils.py#L160-L203) · 2024-11-10

## CASS Memory System

Distils prior coding sessions into diary entries and a feedback-ranked playbook for later work.

In 0.2.14 with the Claude CLI provider, reflection consumed its own subprocess transcripts and polluted playbook feedback. Version 0.3.0 filters new subprocess transcripts. Version 0.5.0 adds explicit cleanup for old feedback.

[Tool](https://github.com/Dicklesworthstone/cass_memory_system/blob/7167ed12631d2e65c59379c693f27f50006d61bb/README.md) · [Reported](https://github.com/Dicklesworthstone/cass_memory_system/issues/76) · 2026-09-09

## Cortex (Hypermnesia MCP)

Stores memories in SQLite or PostgreSQL for hybrid recall, with optional automatic hooks.

In 4.24.0, SQLite silently skips the automatic hooks for cross-agent team decisions, preemptive context and pipeline heat bumps. The corresponding PostgreSQL hooks are active.

[Tool](https://github.com/cdeust/Cortex/blob/caf8feeac2e0991425aca0a0e78dbce076cd6b49/README.md) · [Documented](https://github.com/cdeust/Cortex/blob/caf8feeac2e0991425aca0a0e78dbce076cd6b49/README.md#L342-L355) · 2026-11-11

## ExpeL

Saves counted rules and successful trajectories for reuse in later agent tasks.

At e41ec9a, an accepted edit replaces a rule's text and increments its old count. The replacement inherits ranking credit from text it superseded.

[Tool](https://github.com/LeapLabTHU/ExpeL/blob/e41ec9a24823e7b560c561ab191441b56d9bcefc/agent/expel.py) · [Code](https://github.com/LeapLabTHU/ExpeL/blob/e41ec9a24823e7b560c561ab191441b56d9bcefc/agent/expel.py#L728-L741) · 2024-12-20

## Formative Memory

Persists associative memories and updates them through capture, retrieval, feedback, and consolidation.

In npm 0.5.5 and the December source, manual consolidation exits before decay and pruning when no consolidation model resolves.

[Tool](https://github.com/jarimustonen/formative-memory/blob/7f897e8d207a97e42266e69449ef621c87270505/docs/how-memory-works.md) · [Code](https://github.com/jarimustonen/formative-memory/blob/7f897e8d207a97e42266e69449ef621c87270505/src/index.ts#L1180-L1194) · 2026-12-11

## Frigade Assistant

Browser-learned workflows and team guidance persist as product knowledge for later answers and walkthroughs.

Browser learning requires access through the learning account. Browser learning covers workflows the configured account can access. Frigade documents separate agents for other roles and accepts documentation or team guidance for information the browser cannot see.

[Tool](https://frigade.com/how-it-works) · [Documented](https://frigade.com/how-it-works) · undated

## Greptile review learning

Greptile carries learned review preferences forward from prior feedback, reactions and changes in follow-up commits.

Commit-based learning can suppress minor suggestions that a team repeatedly leaves unaddressed. The documentation treats logic errors as exempt from this suppression.

[Tool](https://www.greptile.com/docs/how-greptile-works/memory-and-learning) · [Documented](https://www.greptile.com/docs/how-greptile-works/memory-and-learning#commit-based-learning) · undated

## MCP Memory Service

Stores agent memories in SQLite and infers relationships among them through optional consolidation.

In the 2–4 May 2026 SQLite report, the graph stayed empty until the operator enabled and ran consolidation. Ordinary memory storage alone did not populate the inferred relationships.

[Tool](https://github.com/doobidoo/mcp-memory-service) · [Reported](https://github.com/doobidoo/mcp-memory-service/discussions/837) · 2026-05-04

## Membase

Learning runs extract material from connected sources into memories that authorized apps can search.

When Membase AI credits are exhausted, an accepted write can report pending learning with reason credits_used_up. The new material waits for learning while previously learned material remains searchable.

[Tool](https://docs.membase.com/build/concepts/how-membase-works/) · [Documented](https://docs.membase.com/whats-new/#november-2026) · 2026-11-30

## Memobase

Buffered inputs produce profile entries and event summaries for later user context.

On server 0.0.42, a YOLO merge line starting with the literal ACTION placeholder is skipped. The affected profile update can be omitted while an event still saves. The linked repairs remained open.

[Tool](https://github.com/memodb-io/memobase/tree/358c16bbc6d687937d79bc2f984a11c3be8da901) · [Reported](https://github.com/memodb-io/memobase/issues/166) · 2026-09-18

## MemRL

Saved experiences and learned utility estimates guide retrieval for later tasks.

At c1b322c with value-driven updates enabled, the batch updater applies the trajectory outcome to every supplied retrieval ID. It does not distinguish memories that influenced the outcome from other retrieved memories.

[Tool](https://github.com/MemTensor/MemRL) · [Code](https://github.com/MemTensor/MemRL/blob/c1b322ca43de36ddf64c6712f89d0095bfc35ce0/memrl/service/memory_service.py#L793-L829) · 2026-07-17

## Microsoft SkillOpt

Uses scored agent runs to revise and save a skill document for later execution by a frozen agent.

At commit 3734a6f, retrying SpreadsheetBench in the same output directory can score a workbook from an interrupted run. In the reported single-mode replay, the existing workbook skipped execution of the new code and received a passing score. The [12 Dec fix](https://github.com/microsoft/SkillOpt/pull/540) remained open.

[Tool](https://github.com/microsoft/SkillOpt/blob/3734a6f76efb33c2a4f26c6e0bcdfedde1ddef62/README.md#L42-L54) · [Reported](https://github.com/microsoft/SkillOpt/issues/539) · 2026-12-12

## OpenBMB ClawXMemory

Stores captured material in SQLite and organizes file-backed project memories for selective recall.

On Windows with OpenClaw 2026.4.2, npm 0.1.5 rejected Dream rebuild plans that omitted existing projects. Direct search still worked. The [15 Apr source validator](https://github.com/OpenBMB/ClawXMemory/blob/bcd66c5d8611413ad29354819b448e20dd51d480/clawxmemory/src/core/review/dream-review.ts#L361-L408), labeled 0.1.6, no longer requires every existing project to appear in the plan or deletion list.

[Tool](https://github.com/OpenBMB/ClawXMemory/blob/bcd66c5d8611413ad29354819b448e20dd51d480/README.md) · [Reported](https://github.com/OpenBMB/ClawXMemory/issues/2) · 2026-04-05

## OpenClaw

Persists standing and daily Markdown notes for agent context, search and background consolidation.

A 12 Dec report on 2026.11.3 found that invalid UTF-8 in a recent daily note stopped Dreaming consolidation for its workspace while the scheduled run showed success.

[Tool](https://github.com/openclaw/openclaw/blob/0f68edcaed4adacaf1ce2df4d887bf603949b664/docs/concepts/memory.md#L26-L61) · [Reported](https://github.com/openclaw/openclaw/issues/219034) · 2026-12-12

## PostClaw

Persists PostgreSQL episodes and promotes selected content into semantic facts for later recall.

The 10 March incident report says prose around model JSON stopped fact promotion while the dashboard could appear successful. npm v1.3.4 recovers parseable wrappers and logs fatal failures. In v1.3.6 the dashboard can still show completion from an accepted start before promotion finishes. [Dashboard route](https://unpkg.com/@christopherlittle51/postclaw@1.3.6/dist/dashboard/routes/scripts.js#L17) · [Client status](https://unpkg.com/@christopherlittle51/postclaw@1.3.6/dashboard/public/app.js#L1021)

[Tool](https://github.com/ChristopherLittle51/PostClaw/blob/81bfbc148b712bd5df19781df80f2fc5ee9c329f/README.md#L11-L23) · [Reported](https://github.com/ChristopherLittle51/PostClaw/issues/7) · 2026-03-10

## Qodo Rule Miner

Qodo converts accepted review patterns into path-scoped rules for enforcement on later pull requests.

New extraction guidance applies to later merged pull requests. Rule Miner does not reprocess earlier pull requests or re-evaluate existing rules, so an active rule can continue enforcing the earlier guidance.

[Tool](https://docs.qodo.ai/governance/rule-enforcement/rule-miner) · [Documented](https://docs.qodo.ai/governance/rule-enforcement/rule-miner#guide-rule-miner-with-rule-extraction-instructions) · undated

## Sentient EvoSkill

Versions skills and agent programs and uses evaluation scores to select which revisions survive.

At commit 36f6f04, the default numeric scorer strips decimal commas. The 26 July report found it read 4,2 as 42 and rejected its equivalence to 4.2. The proposed locale fix remained open.

[Tool](https://github.com/sentient-agi/EvoSkill) · [Reported](https://github.com/sentient-agi/EvoSkill/issues/55) · 2026-07-26

## SkillAdaptor

Links execution failures to skills and persists revisions selected for reuse on later tasks.

At commit b26d1ab, a revision can be checkpointed despite regression on its originating task when that task lies outside the adoption scope. The separate result is advisory.

[Tool](https://github.com/zjunlp/SkillAdaptor) · [Code](https://github.com/zjunlp/SkillAdaptor/blob/b26d1ab5a798f07e53048b5ff509e8535e9fa228/skill-adaptor/core/orchestrator.py#L473-L513) · 2026-07-16

## SkillClaw

Persists skills revised from shared agent activity and synchronizes accepted versions for later runs.

At commit 334ddf8, workflow-engine mock startup with no configured storage backend or location fails during validation-store initialization. The evolution server never starts.

[Tool](https://github.com/AMAP-ML/SkillClaw/blob/334ddf82856826b7a259470c6670fb0ef5ce2dc4/README.md#L141-L160) · [Reported](https://github.com/AMAP-ML/SkillClaw/issues/107) · 2026-11-01

## SkillHone

SkillHone preserves skill revisions, diagnostic decisions and test evidence for later agent-led repairs.

With GLM-5.3-Flash on held-out ScienceWorld Genetics tasks, the SkillHone-optimized skill scored 30% versus 35% for the initial skill. Its five-benchmark mean rose from 54.87% to 58.84%. The study gives no package release.

[Tool](https://github.com/Tencent/SkillHone/blob/773d54d11aaa6c00d45720e2e501b6d8bfa8f590/README.md) · [Measured](https://arxiv.org/html/2611.36142v1#S4.T1) · 2026-11-26

## SkillRL

Retrieves procedures from a JSON skill bank and optionally evolves it using validation failures during training.

The 11 May ALFWorld report found no failed trajectories to update the skill bank despite low validation success. The 17 May fix at 8e66726 aligns step-level scores with trajectory-level inputs.

[Tool](https://github.com/aiming-lab/SkillRL/blob/8e66726ed866a4e0a7f053586a41022798192e6c/README.md#L155-L218) · [Reported](https://github.com/aiming-lab/SkillRL/issues/57) · 2026-05-11

## Trace2Skill

Consolidates lessons from multiple execution trajectories into a reusable skill bundle.

In a December Qwen3.5-9B adaptation, the evaluator added a 20-item validation gate. That gate rejected a Hotpot FullWiki candidate. On 300 locked test items the rejected skill scored 60.57 F1 versus 48.95 for the seed.

[Tool](https://github.com/Qwen-Applications/Trace2Skill) · [Reported](https://arxiv.org/html/2611.29290v2#A3.T27) · 2026-12-02

## Zilliz memsearch

Stores agent notes and summaries in Markdown and indexes them in Milvus for later recall.

A 16 Nov 2026 report on core 0.4.23 and DSH 0.1.9 records skill distillation stopping after a killed runner left a lock. Core 0.4.25 shipped on 19 Nov with a kernel-backed lock and recovery for legacy markers from dead holders. [Package](https://pypi.org/project/memsearch/0.4.25/) · [Shipped lock code](https://github.com/zilliztech/memsearch/blob/ff6bdc329fa12875e9770a301cd57dabe7d614d3/src/memsearch/_maintenance_lock.py#L18-L83)

[Tool](https://github.com/zilliztech/memsearch) · [Reported](https://github.com/zilliztech/memsearch/issues/788) · 2026-11-19
