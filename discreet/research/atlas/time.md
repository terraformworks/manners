# Dates and ordering

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Amazon Q Business

Keeps browser-extension conversations and their page attachments available as context when an eligible thread is reopened.

The extension uses the uploaded page snapshot. Changes to the live page are absent from follow-up context until the attachment is replaced with a fresh snapshot.

[Tool](https://docs.aws.amazon.com/amazonq/latest/qbusiness-ug/using-browser-extension.html) · [Documented](https://docs.aws.amazon.com/amazonq/latest/qbusiness-ug/using-browser-extension.html#browser-extension-troubleshooting) · undated

## EvoLib

Checkpoints a library of skills and conditional insights that the evaluator samples for later problems.

At 98266b2, resume uses the highest logged iteration and restores a periodic library checkpoint. When the log is ahead, intervening skill updates can be absent from the resumed library.

[Tool](https://github.com/microsoft/EvoLib/blob/98266b2d22e146c19c651b1126ae81ff072f65e0/EvoLib/eval_main.py#L518) · [Code](https://github.com/microsoft/EvoLib/blob/98266b2d22e146c19c651b1126ae81ff072f65e0/EvoLib/eval_main.py#L638-L663) · 2026-06-10

## Foundry Agent Service Memory

The managed preview extracts and consolidates scoped facts for later agent recall and supports direct item operations.

Preview TTL applies only to stores created after TTL support was introduced. Earlier stores remain outside that expiry rule. Updating and consolidating a memory resets its last-updated timestamp.

[Tool](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/what-is-memory) · [Documented](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/memory-usage#configure-ttl-and-retention-policies) · 2026-10-06

## Hermes Agent

Persists curated profile notes, inserts a load-time snapshot and separately searches earlier conversations.

In the 12 December 2026 native memory path, a correction written by another session leaves the running session’s rendered profile snapshot stale until it reloads memory.

[Tool](https://github.com/NousResearch/hermes-agent) · [Code](https://github.com/NousResearch/hermes-agent/blob/abbb0ac10a549a656bee708da2f49b0454eb1473/tools/memory_tool_store.py#L655-L661) · 2026-12-12

## LangGraph

Persists thread checkpoints and task writes for recovery and provides a separate store for cross-thread memory.

External SQLite tests on v1.2.18 and v1.2.19 reported a retried upstream value paired with an older dependent result after a caught upstream error and recovery. A follow-up reproduced this on main identified as v1.2.20. The issue remains open and v1.3.3 is unverified.

[Tool](https://docs.langchain.com/oss/python/langgraph/persistence) · [Reported](https://github.com/langchain-ai/langgraph/issues/9546) · 2026-11-02

## MCP Memory Keeper

Persists keyed context and cached files in SQLite and links them to named checkpoints for later restore.

In 0.14.1, restoring a checkpoint reads its linked rows as they exist at restore time. Merge import can update the existing row in place on a key collision, so an earlier checkpoint can restore the later value. [Merge import code](https://github.com/mkreyman/mcp-memory-keeper/blob/4f33fb6e79fb787e555d06feb91c2c5a3de26df3/src/index.ts#L2184-L2201)

[Tool](https://github.com/mkreyman/mcp-memory-keeper/blob/4f33fb6e79fb787e555d06feb91c2c5a3de26df3/README.md#L596-L618) · [Code](https://github.com/mkreyman/mcp-memory-keeper/blob/4f33fb6e79fb787e555d06feb91c2c5a3de26df3/src/index.ts#L1359-L1385) · 2026-09-03

## MemoryBank

Stores dated dialogue and summaries for recall and updates matched entries with recall dates and strength.

At cf61c41, higher dialogue strength lowers retention probability at equal positive age. The initial forgetting loader removes rejected dialogue items from the JSON when it writes the file back.

[Tool](https://github.com/zhongwanjun/MemoryBank-SiliconFriend) · [Code](https://github.com/zhongwanjun/MemoryBank-SiliconFriend/blob/cf61c4196e4cfdb0f2b7a0316249fa40312dc3a9/memory_bank/memory_retrieval/forget_memory.py#L20-L148) · 2023-05-24

## MemPalace

Mines conversation passages into scoped drawers for text and vector retrieval.

On 3.9.0, re-mining after a later exchange changed an earlier drawer’s authored date to the later timestamp. The 10 December source still passes the transcript maximum into drawer filing.

[Tool](https://github.com/MemPalace/mempalace/blob/4b446e965a3bcac02bc6416a7b437e486453f2af/README.md#L28-L54) · [Reported](https://github.com/MemPalace/mempalace/issues/2468) · 2026-09-09

## My AskAI Ticket Memory

Matches customer email within an Intercom workspace and summarizes eligible public messages for later support tasks.

Ticket Memory selects conversations that started in the last five days. A new reply in an older conversation does not make it eligible.

[Tool](https://support.myaskai.com/features/channels/intercom) · [Documented](https://support.myaskai.com/features/channels/intercom#how-does-ticket-memory-work) · undated

## Recall plugin

Durable transcript blocks and exchanges support searchable recall and context recovery.

In v2.6.0, a same-length source edit that leaves both sampled windows unchanged can leave the old text searchable until an explicit rebuild.

[Tool](https://github.com/bledden/claude-recall-plugin/blob/9facf53077bd9295d2c7f066564aea975e3add6e/README.md) · [Documented](https://github.com/bledden/claude-recall-plugin/blob/9facf53077bd9295d2c7f066564aea975e3add6e/README.md#L694-L705) · 2026-09-09

## Remembra

Stores agent memories and handoffs for later keyword and semantic recall.

Older SDK and server pairs could store automatically expiring memories without an expiry when the server could not parse the duration. The 25 October 2026 v0.17.0 release aligned duration formats and began rejecting unreadable values.

[Tool](https://github.com/remembra-ai/remembra) · [Reported](https://github.com/remembra-ai/remembra/blob/496bf38f03eecbb1e50fd1994184e24bd8793b34/CHANGELOG.md#L263-L275) · 2026-10-25

## Slackbot memory

Stores preferences and topics from Slack activity or imports for use in later Slackbot conversations.

Slack reports a weekly check for new activity when automatic memory generation is enabled. The guide leaves the timing of changes to a saved memory after a source edit or deletion unspecified.

[Tool](https://slack.com/help/articles/52916888307091-Build-your-Slackbot-memory) · [Documented](https://slack.com/help/articles/52916888307091-Build-your-Slackbot-memory) · undated
