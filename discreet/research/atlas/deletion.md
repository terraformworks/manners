# Deletion and retention

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Acontext

Converts eligible session outcomes into editable Markdown skills that later agents can retrieve.

In the source archived on 24 October 2026, deleting a learning space preserves its source sessions and learned skills. Removing the container leaves those records stored separately.

[Tool](https://github.com/memodb-io/acontext) · [Documented](https://github.com/memodb-io/acontext/blob/1ddfd903fd1004672ca9f9a70d92041153ba43d5/docs/content/docs/%28guides%29/learn/%28features%29/learning-spaces.mdx#L68-L95) · 2026-10-24

## Agentforce Previous Conversations

Reuses recent Agentforce Session Tracing utterances when an eligible logged-in user starts a new conversation.

Turning off Previous Conversations stops the agent from using that history. Session Tracing keeps the utterances with no scheduled deletion under this feature's documented behavior.

[Tool](https://help.salesforce.com/s/articleView?id=ai.agent_memory_previous_conversation_enable.htm&language=en_US&type=5) · [Documented](https://help.salesforce.com/s/articleView?id=ai.agent_memory_previous_conversation_enable.htm&language=en_US&type=5) · undated

## Agno

Configured agents persist user-keyed facts and load them across sessions.

When the legacy clear tool is exposed and invoked on shared SQLite, it deletes every user's memory rows in that table. Reported on 3.0.6 and verified in 3.3.3 source. Scoped programmatic clearing uses a separate path.

[Tool](https://docs.agno.com/memory/overview) · [Reported](https://github.com/agno-agi/agno/issues/9983) · 2026-09-05

## Almanac Quill

Quill builds and reads a source-backed wiki from connected work and accepted sources.

The 24 Nov policy says disconnecting Google stops future access and hides copied source data. Previously accepted sources and facts already incorporated into the wiki remain subject to separate deletion.

[Tool](https://www.ycombinator.com/launches/Rdq-almanac-the-agent-with-a-company-brain) · [Documented](https://usealmanac.com/privacy) · 2026-11-24

## Amazon Bedrock AgentCore Memory

Stores raw events and lets active strategies extract searchable long-term records into namespaces.

Deleting a raw event leaves long-term records already derived from it, so later retrieval can still use the surviving records.

[Tool](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/memory-strategies.html) · [Documented](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/short-term-delete-event.html) · undated

## Amp thread recall

Amp retrieves saved coding threads so an agent can reuse earlier decisions, work and edits.

Ordinary archiving leaves a thread readable and referenceable by the agent. Deleting its project can make the archive permanent while leaving the thread readable.

[Tool](https://ampcode.com/news/find-threads) · [Documented](https://ampcode.com/docs/threads) · undated

## Anamnesis

A Git-backed wiki and SQLite index persist observations and handoffs for agent recall.

In v1.2.1, forgetting a wiki page removes it from current recall while its earlier contents remain in Git history.

[Tool](https://github.com/berketpbs/anamnesis/blob/9dc7bccf0ecc54fb9de807d779b670e1046b2701/README.md#L15-L56) · [Documented](https://github.com/berketpbs/anamnesis/blob/9dc7bccf0ecc54fb9de807d779b670e1046b2701/SECURITY.md#L74-L84) · 2026-10-06

## AnchorMind

PostgreSQL stores memory fragments and reflections for later agent recall.

In v6.9.0, a topic-only deletion preview could delete matching memories without the normal audit event. v6.10.0 fixed the reported incident on 1 November 2026.

[Tool](https://github.com/JinHo-von-Choi/anchormind) · [Reported](https://github.com/JinHo-von-Choi/anchormind/issues/108) · 2026-11-01

## Atlassian Rovo Chat

Personalizes later chats using per-site saved instructions and a summary derived from the user's Teamwork Graph activity.

Users cannot directly delete a stale detail from the activity summary. They can suggest a correction. Explicit saved instructions have a separate delete control.

[Tool](https://support.atlassian.com/rovo/docs/what-is-rovo-memory-management/) · [Documented](https://support.atlassian.com/rovo/docs/what-is-rovo-memory-management/) · undated

## AutoSkill

Persists versioned skills for later retrieval and records per-user retrieval and credited use.

In the 10 May snapshot, local pruning with interactive thresholds deletes a user-owned skill after at least 40 counted retrievals and zero credited uses. Shared skills are excluded.

[Tool](https://github.com/ECNU-ICALK/AutoSkill/blob/94c47ca488d4ba4117d20272e66d49b9877e68cf/autoskill/README.md#L147-L162) · [Code](https://github.com/ECNU-ICALK/AutoSkill/blob/94c47ca488d4ba4117d20272e66d49b9877e68cf/autoskill/management/stores/local.py#L498-L543) · 2026-05-10

## Bland Memory

Retains scoped contact summaries, facts, entities, and recent messages for later voice and SMS interactions.

Disabling memory for a pathway or persona version stops new memory writes and preserves existing memory for that scope.

[Tool](https://docs.bland.ai/api-v1/get/memory-contact-id) · [Documented](https://docs.bland.ai/api-v1/post/memory-enable) · undated

## Brain4Agent

SQLite stores agent turns and recall weights for later lexical retrieval.

In published v0.3.0, forgetting a conversation removes its active turns but keeps their text in a restorable SQLite archive. That release has no automatic archive cap. The cap landed in a later commit.

[Tool](https://github.com/SparkofSpike/Brain4Agent) · [Code](https://github.com/SparkofSpike/Brain4Agent/blob/39db3a5d7d04092a21b8efe3470364fd4ea92e20/src/brain4agent/store.py#L1161-L1206) · 2026-12-06

## Cairn MCP

Stores PostgreSQL memories for hybrid recall and can extract supporting statements into Neo4j.

In 0.80.0 with Neo4j enabled, inactivating a source memory in PostgreSQL leaves its graph statements untouched. A graph lookup can still return those statements as valid.

[Tool](https://github.com/jasondostal/cairn-mcp/blob/40be32a9718ea7e090bb9591605b440ce230cd41/README.md#L107-L117) · [Code](https://github.com/jasondostal/cairn-mcp/blob/237ddacc7bd95f02f870822a0a097c76aaa94fc3/cairn/listeners/memory_enrichment.py#L117-L120) · 2026-05-03

## CAMEL

LongtermAgentMemory writes chat and vector records and combines chat history with vector matches for agent context.

In v0.2.90 with persistent vector storage configured, popping recent chat records leaves the corresponding vector records eligible for recall. Full clear clears both blocks.

[Tool](https://docs.camel-ai.org/key_modules/memory) · [Code](https://github.com/camel-ai/camel/blob/deb286f36702ab15a2cb890c6e223a79e4ce4284/camel/memories/agent_memories.py#L278-L321) · 2026-03-22

## ChatGPT memory

Uses saved details and eligible earlier chats to personalize later replies.

Deleting a source chat leaves any separately saved memory from that chat in place. The saved detail can still personalize replies until separately removed.

[Tool](https://help.openai.com/en/articles/8590148-memory-in-chatgpt) · [Documented](https://help.openai.com/en/articles/8590148-memory-in-chatgpt) · 2026-12-01

## Circleback

Ask Circleback searches accessible saved meetings and cites sources in its answers.

When a workspace transcript reaches its configured retention limit, the nightly check permanently deletes it and any remaining recording. Notes and action items can survive under a longer retention setting.

[Tool](https://circleback.ai/docs/support/ask-circleback/ask-circleback) · [Documented](https://circleback.ai/docs/support/workspace-and-teams/data-retention-settings) · undated

## Claude app memory

Saves editable topic memories during chats for later conversations and can separately search eligible past chats.

In unified Claude, deleting a conversation leaves memory entries generated from it, including when the conversation expires under a retention policy. Applicable memory retention rules can expire entries separately.

[Tool](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) · [Documented](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context#h_c4b89f1791) · 2026-12-10

## Claude Managed Agents Memory

Agents reuse editable text memories across sessions, and changes create store-owned audit versions.

Deleting a live memory leaves retained versions readable through the version API. Redaction removes a historical version body. A current live version becomes eligible after replacement or item deletion.

[Tool](https://platform.claude.com/docs/en/managed-agents/memory) · [Documented](https://platform.claude.com/docs/en/managed-agents/memory#audit-memory-changes) · undated

## claw-memory for Claude Code and Codex

Distilled SQLite memories supply startup context and on-demand recall alongside a separate native transcript search.

In v0.3.0, forgetting a distilled chunk leaves the native transcript unchanged. Raw-log search can still find the detail if its original transcript remains readable.

[Tool](https://github.com/nogataka/claw-memory/blob/6b32c306abe1efe62ecf6881fbfd0c6e398149c9/README.md) · [Code](https://github.com/nogataka/claw-memory/blob/6b32c306abe1efe62ecf6881fbfd0c6e398149c9/src/mcp/server.ts#L316-L369) · 2026-07-10

## Cloudflare Agent Memory

Stores typed memories and conversation history in profiles and retrieves them through semantic, keyword and topic search.

Workers session deletion marks only memories and messages tagged to that session. An independently stored copy in another session remains outside that deletion.

[Tool](https://developers.cloudflare.com/agent-memory/concepts/how-agent-memory-works/) · [Documented](https://developers.cloudflare.com/agent-memory/api/workers-api/#deletesessionsessionid) · 2026-06-03

## Codemem

SQLite coding observations and summaries support later recall and optional replication between devices.

After a peer snapshot grouped unrelated summaries into one project session, cleanup could soft-delete them and replicate those deletions. [v0.50.4](https://github.com/kunickiaj/codemem/releases/tag/v0.50.4) excludes sync-created sessions and treats blank or local origins as local. The fix leaves prior deletions in place.

[Tool](https://github.com/kunickiaj/codemem) · [Reported](https://github.com/kunickiaj/codemem/pull/3171) · 2026-12-07

## CodeRabbit Learnings

CodeRabbit stores scoped review learnings and loads eligible records when preparing later review comments.

A web-UI-only opt-out stops use and storage while retaining existing learnings. Automatic erasure on CodeRabbit Cloud with GitHub requires configuration and a subsequent default-branch merge.

[Tool](https://docs.coderabbit.ai/knowledge-base/learnings#learnings-from-an-open-pull-request) · [Documented](https://docs.coderabbit.ai/knowledge-base#stored-data-after-you-opt-out) · undated

## Dochi

The native assistant stores scoped SQLite memories and retrieves relevant entries for later model context.

In the 13 July 2026 macOS 2.0.0 source, conversation deletion targets the transcript and checkpoints. Saved long-term memories can remain available. The iOS source provides a separate owner-scoped purge.

[Tool](https://github.com/midagedev/dochi) · [Documented](https://github.com/midagedev/dochi/blob/e2ac72baf2f8b81201857e70f02f30a83707670f/README.md#L122-L129) · 2026-07-13

## eesel AI

Stores indexed copies of connected knowledge and reuses them in later agent answers.

Deleting a file inside eesel leaves it eligible for re-import when it still exists in a selected Google Drive folder. The file returns when a re-sync revisits that folder. The guide says folders picked before 3 November 2026 remain outside rechecking until selected again.

[Tool](https://docs.eesel.ai/use-cases/helpdesk) · [Documented](https://docs.eesel.ai/integrations/knowledge/google-drive#things-to-know) · undated

## ElevenAgents Memory

Agents extract and recall facts from authenticated end users across later conversations.

Private-beta erasure applies to one agent and end user. Other agents' memories and the original conversations remain. Omitting opt-out preserves the user's current future-learning setting.

[Tool](https://elevenlabs.io/docs/eleven-agents/operate/users/memory) · [Documented](https://elevenlabs.io/docs/api-reference/agents/user-memory/erase) · undated

## Entire CLI

Entire preserves Git-linked agent checkpoints and transcripts for inspection and later agent continuation.

With CLI 0.13.4 and hosted ref-backed checkpoints, deleting a ref left content searchable. After a manual purge, the reporter found no literal hits and still saw semantic-only search results that did not return the original text. Automatic cleanup remained open.

[Tool](https://github.com/entireio/cli/blob/ce4ef666e74a9f0a31df8f3e6b968b1fb8a2bf6c/docs/architecture/sessions-and-checkpoints.md#L33) · [Reported](https://github.com/entireio/cli/issues/3190) · 2026-11-23

## EverOS

Dialogue persists as memory cells, episodes and facts that are indexed for later recall.

At 15e2cec, deletion scoped to a user or agent removes the matching durable memories and input-log lines. Raw messages remain in memory cells and the boundary buffer. Session-only deletion also removes that conversation state.

[Tool](https://github.com/EverMind-AI/EverOS) · [Documented](https://github.com/EverMind-AI/EverOS/blob/15e2cecef306710b9f12844677640cf2783129db/docs/api.md#L1514-L1526) · 2026-12-10

## GBrain

Stores linked Markdown pages and a fact ledger for keyword, vector and relationship recall.

In 0.60.840.0, migration v350 leaves rows active if a withdrawn scope-page claim was saved there again under the old guards. An otherwise eligible match can still appear in saved-fact search until managed repair expires it.

[Tool](https://github.com/garrytan/gbrain) · [Code](https://github.com/garrytan/gbrain/blob/1e6fb5f1df3f0b06f62a4797947583d8733eb2cc/src/core/schema-migrations/v350-scope-page-withdrawal-guards.ts#L7-L16) · 2026-12-12

## Gemini app memory

Uses eligible past Gemini chats and connected-app information to personalize later replies.

Deleting all chats containing a fact can leave Gemini able to find and use the fact through a connected app that still contains it.

[Tool](https://support.google.com/gemini/answer/16598469) · [Documented](https://support.google.com/gemini/answer/16598469) · undated

## GitHub Copilot Memory

Persists cited repository facts and separate personal preferences for reuse across eligible Copilot surfaces.

A memory downvoted past Copilot's threshold stops being used and disappears from settings. The stored record can remain until expiry, so disappearance from the list does not confirm deletion.

[Tool](https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory) · [Documented](https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory#how-memories-are-reinforced-and-retired) · undated

## Glen

Captured turns and connected content become source-linked observations for later agent recall.

Plug-in 0.22.29 documents that forgetting a message hides derived observations only if they have no other active supporting message. The original message remains in transcript history.

[Tool](https://tryglen.com/docs/codex) · [Documented](https://github.com/Glen-Web-App/glen-codex-plugin/blob/5d8230d7a5d46bcf399fa736959eeed05d8b1389/plugins/glen/skills/forget/SKILL.md#L55-L69) · 2026-11-30

## Gong

Gong Assistant uses accessible saved calls as context and retains private chat history.

A customer link issued before a trim may still open the untrimmed recording after Gong updates internal playback, transcripts, and AI content. Gong documents canceling the old share and creating a fresh link.

[Tool](https://help.gong.io/docs/about-gong-assistant) · [Documented](https://help.gong.io/docs/delete-or-trim-a-call-recording) · 2026-12-02

## Google ADK for Python

Configured durable memory services ingest session events and return searchable events or derived memories to later agent turns.

In v2.16.1, deleting a session leaves previously ingested memory. The SQLite, Vertex AI Memory Bank and Vertex AI RAG adapters raise NotImplementedError for entry deletion through ADK. The in-memory adapter implements it.

[Tool](https://adk.dev/sessions/memory/) · [Documented](https://github.com/google/adk-python/blob/cac3311a4e3c4f7f496092a90d82aca65905cd07/docs/guides/memory/memory_service/index.md#L137-L151) · 2026-12-09

## Google Cloud Gemini Enterprise Classic

The former Agentspace product reuses saved facts and context from enabled chat history and connected work sources to personalize later conversations.

Deleting a saved memory can leave its information in the source conversation. Deletion through settings may require a new conversation to take effect.

[Tool](https://docs.cloud.google.com/gemini/enterprise/docs/configure-personalization) · [Documented](https://docs.cloud.google.com/gemini/enterprise/docs/configure-personalization#remove-saved-memories) · 2026-12-10

## Granola

Stores meeting notes and transcripts that Granola Chat uses across selected meetings.

After transcript auto-deletion, saved notes remain. Chat can use only the notes for that meeting, and Granola can no longer regenerate its summary.

[Tool](https://docs.granola.ai/help-center/getting-more-from-your-notes/chatting-with-your-meetings) · [Documented](https://docs.granola.ai/help-center/consent-security-privacy/transcript-auto-deletion#what-happens-after-a-transcript-is-deleted) · 2026-12-10

## Hallie

Hallie remembers details from texts and calls and uses them in later replies and check-ins.

The 11 December memory guide says clearing Hallie’s service-side memory and message history leaves existing reminders scheduled and the Messages thread on the device.

[Tool](https://www.hallie.io/memory) · [Documented](https://www.hallie.io/memory) · 2026-12-11

## Hindsight

Stores source-linked memory units, consolidates observations, and refreshes derived pages that cite them.

In 1.3.0, deleting a document while consolidation with nonmatching tags was pending could leave a claim from that document on a tagged auto-refresh page created through the Pages API. The fix shipped in 1.3.1 on 2 Dec 2026.

[Tool](https://github.com/hindsightai/hindsight/releases/tag/v1.3.1) · [Reported](https://github.com/hindsightai/hindsight/issues/6895) · 2026-11-25

## HippoRAG 2

Persistent passage and fact indexes support agent retrieval using embeddings and personalized PageRank.

At d5c8329, deletion of a matched passage is refused when a nonempty graph lacks source-aware edges or the requested chunk lacks saved extraction provenance.

[Tool](https://github.com/OSU-NLP-Group/HippoRAG) · [Code](https://github.com/OSU-NLP-Group/HippoRAG/blob/d5c8329422e0a0b834a15874545cb6a74b4f9b26/src/hipporag/HippoRAG.py#L610-L629) · 2026-10-06

## Honcho Cloud

Background reasoning stores explicit and derived conclusions from messages for later peer recall.

Deleting a V3 session asynchronously removes its explicit conclusions. Workspace-level derived conclusions survive and remain in the peer representation until separately deleted or the workspace is deleted.

[Tool](https://honcho.dev/docs/v3/documentation/introduction/overview) · [Documented](https://github.com/plastic-labs/honcho/blob/a026bebdef91e2b0d052574a653afc39b3ad3918/docs/v3/documentation/features/advanced/deleting-data.mdx#L97-L107) · 2026-09-02

## Inflection Pi

Saves selected details for later replies and displays the saved entries in a web memory manager.

In the December 2026 web manager, thumbs-down marks an entry inaccurate and leaves it saved. Removing the entry requires a separate deletion action.

[Tool](https://help.pi.ai/en/articles/15425697-pi-s-memory) · [Documented](https://help.pi.ai/en/articles/15425697-pi-s-memory) · 2026-12-01

## Instinct

Instinct retains conversation history and connected-service information to supply context for later assistance.

Under the 1 December policy, disconnecting most services stops collection while previously collected data can remain, including material in conversation history. Google Workspace and device contacts have separate removal rules.

[Tool](https://instinct.com/privacy-policy) · [Documented](https://instinct.com/privacy-policy) · 2026-12-01

## Kiro

Kiro persists preferences and repository facts for later work and can sync them across clients signed into an account.

Deleting a memory while sync is off removes only the local copy. Cloud and other-device copies remain, and turning sync back on does not upload the earlier deletion.

[Tool](https://kiro.dev/docs/memory/) · [Documented](https://kiro.dev/docs/memory/#delete-a-memory-with-sync-on-or-off) · undated

## Kumiho Memory

Buffers working conversation turns and consolidates them into persistent graph memories for later recall.

In the 2 Nov development fixture, a turn arriving after consolidation reads the buffer is discarded by hosted proxy reset despite reported success. The test uses a simulated proxy. Direct Redis trims only the read prefix.

[Tool](https://github.com/KumihoIO/kumiho-memory/blob/010fdb635ad84a8256d6ccf17b3be881097e427d/README.md#L35-L80) · [Reported](https://github.com/KumihoIO/kumiho-memory/blob/010fdb635ad84a8256d6ccf17b3be881097e427d/tests/test_session_reset_marker_hosted.py#L143-L171) · 2026-11-02

## LibraVDB Memory for OpenClaw

Indexes conversation turns and authored documents in a daemon for later lexical, vector and graph-backed recall.

In v1.10.25, a daemon refusal could clear local tracking and leave authored text searchable. The fix is present by v1.11.0 on 5 November 2026. It retries refusals and keeps tracking if retries are exhausted. [Released fix](https://github.com/xDarkicex/openclaw-memory-libravdb/blob/558ebc71f82d1aebb702852bca39208cf75ab129/src/ingest-queue.ts#L202-L217)

[Tool](https://github.com/xDarkicex/openclaw-memory-libravdb/blob/6750ef9deb3cf22fbd903dc79ede3e96e4b92fc9/README.md#L251-L266) · [Reported](https://github.com/xDarkicex/openclaw-memory-libravdb/pull/441) · 2026-11-05

## LibreChat

Stores editable user memories and supplies them to later conversations.

On a deployment based on 1 Dec 2026 upstream, deletion took effect before tool approval and remained after rejection, according to the reporter. A released fix is unverified.

[Tool](https://www.librechat.ai/docs/features/memory) · [Reported](https://github.com/LibreChat-AI/LibreChat/issues/19925) · 2026-12-09

## LobeHub

Extracts durable user facts and preferences from conversations and retrieves them in later interactions.

On 2.2.14 Canary, purging memories left topics marked complete. Reanalysis reported success without regenerating them. Version 2.2.15 resets those topics to pending on purge.

[Tool](https://lobehub.com/docs/usage/getting-started/memory) · [Reported](https://github.com/lobehub/lobehub/issues/18498) · 2026-08-19

## Lovable Memory

Lovable saves shared project decisions and workspace-specific personal preferences for reuse in later conversations.

Setting project memory to Nothing stops memory use and new writes. It retains previously saved memory and leaves existing project rule files intact.

[Tool](https://docs.lovable.dev/features/memory) · [Documented](https://docs.lovable.dev/features/memory#choose-what-memory-lovable-uses) · undated

## MCP Engram Memory

Stores embedded memories by tenant and namespace for hybrid and graph-assisted recall.

In released 2.1.0, single-memory delete accepts only an ID. When two namespaces in the same tenant contain that ID, the tool reports no match and deletes neither entry.

[Tool](https://github.com/wyckit/mcp-engram-memory/blob/eb8ad0125c7bc9a83aecf5ffedcb3f60285dc5f9/docs/mcp-tools-reference.md) · [Code](https://github.com/wyckit/mcp-engram-memory/blob/71c7d0fb2324e643341e4f9356a70a18c7fe76ff/src/McpEngramMemory/Tools/CoreMemoryTools.cs#L478-L505) · 2026-10-21

## Memary

The agent reuses saved entity encounters, entity frequency summaries and facts held in an external graph.

In v0.1.5, clearing memory empties local stores before graph deletion. If graph deletion raises before applying, facts may remain in the graph while the routine logs completion.

[Tool](https://github.com/kingjulio8238/Memary) · [Code](https://github.com/kingjulio8238/Memary/blob/b2331a2c0844d66f69acd607b9e4dbaba56552c1/src/memary/agent/chat_agent.py#L61-L73) · 2024-10-18

## MemMachine

Stores conversation episodes and extracted semantic records for recall through the service API.

At development revision 1113dd617, forgetting after segment commit and before vector upsert left a vector behind. The self-reported SQLite and in-memory vector fixture found one residual vector and zero query results after both calls succeeded.

[Tool](https://github.com/MemMachine/MemMachine) · [Reported](https://github.com/MemMachine/MemMachine/issues/2021) · 2026-12-02

## Memorable

The CLI stores procedures derived from completed traces and recalls a selected revision for similar work.

In CLI 0.5.34, forget denies procedure writes and recall while stored procedures remain until pruned. Pruning on the gbrain backend is a recoverable soft delete.

[Tool](https://www.memorable.sh/docs/integrate) · [Documented](https://unpkg.com/memorable-cli@0.5.34/README.md) · 2026-11-12

## memory-mcp

Curated facts persist in PostgreSQL, and a Qdrant session archive supplies separate on-demand recall.

In the 30 Oct 2026 snapshot, confirmed query deletion runs at most 20 rounds of up to 10 archive hits. Further hits can remain searchable after the cap, and the result reports counts without an exhaustion flag.

[Tool](https://github.com/Marinski/memory-mcp) · [Code](https://github.com/Marinski/memory-mcp/blob/63281bb818ec0168a2a172df574e4d55fd4a6c83/packages/core/src/forget.ts#L30-L74) · 2026-10-30

## MemoryWiki

Persists scoped Markdown and JSONL notes, procedures, and session records for indexed agent recall.

In the 0.1.1 candidate snapshot, applying forget to an existing target removes one file and refreshes its scope indexes. Another retained record containing the same statement remains eligible for recall.

[Tool](https://github.com/MemoryWiki/MemoryWiki) · [Code](https://github.com/MemoryWiki/MemoryWiki/blob/e1481aa72e11f035724fc624e232254cf9bfd85f/memory_forget.py#L47-L108) · 2026-06-22

## MemStore

Stores facts extracted from selected forwarded emails for later recall by agents under the store’s sharing rules.

Turning off forwarded email removes stored mail content. Memories already extracted stay available under the store’s sharing rules until separately deleted.

[Tool](https://mem.store/) · [Documented](https://mem.store/privacy#forwarded-email) · 2026-11-20

## memU

Stores host-distilled Markdown memories and skills for recall by connected agents.

In the 11 December 2026 beta source snapshot, ordinary uninstall preserves the shared memory store. Reinstalling against that store can restore recall of the old material.

[Tool](https://github.com/NevaMind-AI/memU) · [Documented](https://github.com/NevaMind-AI/memU/blob/a2a264b3291392fc33456b4815a099a97057beef/README.md#L139-L145) · 2026-12-11

## Meta Muse

Learns from conversations and connected material and uses editable saved memory to personalize later responses.

Deleting a message or file can leave information Muse learned from it in memory. That information can still influence later responses after the source is gone.

[Tool](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) · [Documented](https://www.meta.com/help/superintelligence/2225571704857152/) · 2026-12-07

## Microsoft 365 Copilot Chat

Personalizes later chats using saved memories, details inferred from prior chats and eligible workplace insights.

In Microsoft's November preview guide, Purview chat retention does not apply to saved memories. A saved memory can survive expiry of the chat that produced it.

[Tool](https://support.microsoft.com/en-us/microsoft-365-copilot/personalize-what-microsoft-365-copilot-remembers) · [Documented](https://learn.microsoft.com/en-us/copilot/manage/copilot-personalization-memory#manage-copilot-memory-retention) · 2026-11-03

## Microsoft Copilot for individuals

Stores selected conversation details and preferences for later consumer Copilot personalization.

In the consumer app generation available from 18 August 2026, turning off Saved memories leaves existing entries stored. Erasure requires a separate deletion action.

[Tool](https://support.microsoft.com/en-us/privacy/microsoft-copilot/privacy-controls) · [Documented](https://support.microsoft.com/en-us/privacy/microsoft-copilot/privacy-controls) · undated

## Mnemory

Scoped facts persist for recall, with longer artifacts kept in a separate store.

In v1.17.1, online privacy erasure targets the selected lineage and its unshared artifacts. A shared artifact can remain readable through another lineage. Backups, historical object versions and external logs are outside the online cleanup.

[Tool](https://github.com/cognisrun/mnemory) · [Documented](https://github.com/cognisrun/mnemory/blob/933b70ac5c793cf33895c179cce12e6419ed11ef/docs/deletion.md#L3-L17) · 2026-12-10

## Mnemosyne OSS

Mnemosyne stores working and episodic memory and mirrors eligible Hermes built-in notes into its own recall store.

In the 12 December checkout declaring provider 0.7.8, removing a successfully mirrored Hermes note leaves its provider copy untouched. The copy can still qualify for recall in its existing scope.

[Tool](https://github.com/mnemosyne-oss/mnemosyne/blob/060f3b82cde2efe7ea0bac2fe460d109732c52f2/integrations/hermes/README.md#L128-L152) · [Code](https://github.com/mnemosyne-oss/mnemosyne/blob/060f3b82cde2efe7ea0bac2fe460d109732c52f2/integrations/hermes/src/mnemosyne_hermes/__init__.py#L5899-L5918) · 2026-12-12

## Nessie

Nessie imports conversations and meeting records for agent search and builds an editable personal profile.

macOS 1.4.4656 keeps imported Granola meetings in Nessie after deletion or loss of visibility in Granola. The imported record remains in the Nessie library.

[Tool](https://nessielabs.com/docs/granola) · [Documented](https://nessielabs.com/changelog#macos-1.4.4656) · 2026-09-29

## NiCE Cognigy Contact Profile Memory

Stores contact fields and text memories by user ID for retrieval by flows and configured agents when the same user reconnects.

Changing a custom field's profile object key removes existing contact values for that field. Later reads cannot recover those values under the new key.

[Tool](https://docs.cognigy.com/ai/agents/develop/ai-agent-memory/profile) · [Documented](https://docs.cognigy.com/ai/agents/analyze/contact-profiles) · 2026-11-11

## Omi

Omi saves audio-derived conversations, extracted memories and tasks that its chat can recall.

Canceling or recovering a held upload could report erasure while audio versions remained in cloud storage. A source fix merged on 12 December 2026. The patch excluded cleanup of object versions left by earlier erasures and changes to bucket lifecycle rules. Hosted deployment remains unverified.

[Tool](https://help.omi.me/en/articles/13153612-conversations-memories-and-chats) · [Reported](https://github.com/BasedHardware/omi/pull/28053) · 2026-12-12

## OpenAI Agents API Memory and History

Agents reuse editable notes and search prior conversations through separately attached history stores.

Deleting a history store under the beta contract preserved in Python SDK 3.68.0 leaves its original sessions retrievable. The sessions have a separate deletion operation.

[Tool](https://developers.openai.com/api/docs/guides/agents-api/sessions/memory-and-history) · [Documented](https://github.com/openai/openai-python/blob/36545fd1769e316cf140b31551c54b6e4629743c/src/openai/resources/beta/agents/history_stores/history_stores.py#L236-L271) · 2026-12-12

## OpenSearch Agentic Memory

Stores working events and optionally extracts searchable preferences, facts and summaries into memory containers.

In OpenSearch 3.10.1 with ML Commons 3.10.1.0, full container deletion can leave its embedding pipeline. A replacement reusing its prefix can index with the old model and search with the new one.

[Tool](https://docs.opensearch.org/latest/ml-commons-plugin/agentic-memory/) · [Reported](https://github.com/opensearch-project/ml-commons/issues/5286) · 2026-11-25

## Opensteer

Background passes maintain personal notes and commitments, with a short memory summary loaded into eligible tasks.

The 4 Dec memory skill records suppression and directs removal from active notes and the summary. The originating task history can retain the material until separately deleted.

[Tool](https://github.com/steerlabs/opensteer/blob/e08ea0064e6aca0e75c4d5499b7548f4f7b47b38/apps/runner/agent-skills/skills/memory/SKILL.md#L8-L19) · [Documented](https://github.com/steerlabs/opensteer/blob/e08ea0064e6aca0e75c4d5499b7548f4f7b47b38/apps/runner/agent-skills/skills/memory/SKILL.md#L39-L45) · 2026-12-04

## OpenViking

Archives conversation messages and extracts persistent memory pages for hierarchical recall.

In the November v0.5.6 fixture, automatic extraction accepted an allowed deletion without replacement. The commit completed and the page disappeared from active memory. Its previous contents survived in the archive diff.

[Tool](https://github.com/volcengine/OpenViking) · [Reported](https://github.com/volcengine/OpenViking/issues/8386) · 2026-11-25

## Oracle Agent Memory

Extracted thread memories persist in Oracle Database and support direct retrieval and bounded expansion through memory links.

SDK 26.11 documents that deleting one message removes its raw row while derived memories remain. Thread deletion separately removes thread-scoped messages, durable memories and managed retrieval data.

[Tool](https://docs.oracle.com/en/database/oracle/agent-memory/26.11/guide/int-graph-memory.html) · [Documented](https://docs.oracle.com/en/database/oracle/agent-memory/26.11/guide/api/agentmemory.html#method-delete_thread) · 2026-12-09

## Praxos

Shared-space conversations feed durable memory that teammates and agents can use later.

Deleting an account leaves its shared messages visible under a deleted-user label. The 2 Oct deletion guide says the server's shared memory may retain information derived from those messages.

[Tool](https://www.praxos.ai/) · [Documented](https://www.praxos.ai/legal/delete-account) · 2026-10-02

## Recallium

Coding agents save decisions, fixes and constraints in repository project memory for recall across sessions.

The hosted beta terms exclude recipient copies and content remaining under shared-workspace settings from account-deletion erasure. Deleting the author’s account can therefore leave shared memories in place.

[Tool](https://recallium.ai/concepts) · [Documented](https://recallium.ai/terms) · 2026-10-04

## Replika

Uses editable saved memories and patterns from conversation history to personalize later replies.

Clearing the entire message history requires deleting the account. The documented controls offer no way to clear that history while keeping the account.

[Tool](https://help.replika.com/hc/en-us/articles/37208679176077-How-does-Replika-s-memory-work) · [Documented](https://help.replika.com/hc/en-us/articles/4410750548493-Can-I-delete-my-conversations) · 2025-06-07

## SAP HANA Cloud Agent Memory Service

Stores conversation messages and durable entries, with semantic recall scoped by agent and invoker.

Setting a tenant-wide retention field to zero marks all records in that category for deletion at the next nightly sweep.

[Tool](https://sap.github.io/cloud-sdk/docs/python/features/agent-modules/agent-memory) · [Documented](https://github.com/SAP/cloud-sdk-python/blob/2544afad9be9d85188660459bca14e4397519f30/src/sap_cloud_sdk/agent_memory/user-guide.md#L625-L644) · 2026-12-11

## Scope Recall for OpenClaw

Persists scoped records in SQLite and uses a vector companion for hybrid recall.

In v1.0.19 with LanceDB, deletion can return success after SQLite removes the row and the companion deletion fails. The next startup can reimport a surviving companion row into SQLite and make it eligible for recall.

[Tool](https://clawhub.ai/api/v1/packages/scope-recall-openclaw/file?path=README.md&version=1.0.19) · [Code](https://clawhub.ai/api/v1/packages/scope-recall-openclaw/file?path=dist%2Fsrc%2Fstore.js&version=1.0.19) · 2026-06-14

## Screenpipe

Local screen, accessibility and audio records feed timeline playback, searchable transcripts and agent queries.

In App 2.7.213, if the lowest requested meeting ID is missing and another selected row exists, merge can commit deletion of the remaining selected rows before returning a missing-survivor error.

[Tool](https://github.com/screenpipe/screenpipe/blob/001ff61f988bb553f3c6954656ab6f1b50f89157/README.md#L253-L275) · [Code](https://github.com/screenpipe/screenpipe/blob/346c23b2c2c6363b171016779c71e7ed375cbea9/crates/screenpipe-db/src/db/meetings.rs#L1615-L1750) · 2026-12-11

## Sembly

Sembly Notes retains transcripts and meeting notes for AI chat.

When an eligible workspace applies media-only retention and the configured period expires, Sembly permanently removes audio and video while transcripts and AI features remain accessible.

[Tool](https://help.sembly.ai/en/articles/193-sembly-30-overview) · [Documented](https://help.sembly.ai/en/articles/129-deletion-purge-and-retention-options) · 2026-12-11

## SMF Works Mnemosyne for OpenClaw

Persists captured messages and separately keyed memories in SQLite for later agent search and recall.

In v1.3.0, forgetting a key deletes the explicit memory. The same information can remain searchable by the same agent if it survives in a separately captured message.

[Tool](https://github.com/smfworks/mnemosyne-openclaw/blob/0adaebe8ca1ee6e0426d4332fe025ef17bcb0579/README.md#L104-L134) · [Code](https://github.com/smfworks/mnemosyne-openclaw/blob/0adaebe8ca1ee6e0426d4332fe025ef17bcb0579/src/dal.ts#L149-L351) · 2026-09-28

## Spring AI

Memory advisors replay the conversation window retained by the configured chat memory repository.

Historically, count-based eviction in 2.0.0-M5 could retain a tool result after dropping its call. Anthropic rejected that history in the reported deployment. Version 2.0.0-RC1 shipped user-turn-boundary eviction on 2026-06-06.

[Tool](https://docs.spring.io/spring-ai/reference/api/chat-memory.html) · [Reported](https://github.com/spring-projects/spring-ai/issues/5940) · 2026-05-05

## sqlite-memory-mcp (bilingual)

Stores namespaced SQLite memories for text and optional vector recall, with expiry and an audit log.

In 0.1.0, garbage collection can purge a memory row while its historical content remains readable in the audit log and can be included in backups.

[Tool](https://github.com/GuoHaoyu1688/sqlite-memory-mcp/blob/08ec472386dc0df367bedad16f983c74823e074c/README.md) · [Documented](https://github.com/GuoHaoyu1688/sqlite-memory-mcp/blob/08ec472386dc0df367bedad16f983c74823e074c/README.md#L75-L85) · 2026-10-15

## Strands Agents SDK for Python

The snapshot session manager persists agent history and state for restoration.

Guardrail redaction rewrites the latest snapshot. An immutable checkpoint saved before redaction keeps its original content. Explicitly restoring that checkpoint can recover the original.

[Tool](https://strandsagents.com/docs/user-guide/sdk/agents/session-management/) · [Documented](https://github.com/strands-agents/harness-sdk/blob/f3549e1ef816878d090c27dc362af4a57ae4100d/site/src/content/docs/user-guide/sdk/agents/session-management.mdx#L451-L461) · 2026-12-08

## SuperLocalMemory

SQLite persists searchable facts before optional enrichment for later recall through direct queries and agent hooks.

v4.2.33 fixed the misleading retry when backups alone retained a deleted fact. With a persisted restore journal, live deletion succeeds and reports pending backups. Backup copies retain the fact, and supported restore replays deletion.

[Tool](https://github.com/qualixar/superlocalmemory) · [Reported](https://github.com/qualixar/superlocalmemory/pull/345) · 2026-11-20

## Supermemory

Namespaces retain source chunks and extracted facts for search and user profiles.

In API v5, document deletion reports a per-item error while system.status is neither done nor failed. An overall successful batch response can therefore leave a processing document in place.

[Tool](https://supermemory.ai/changelog/supermemory-api-v5/) · [Documented](https://supermemory.support.site/article/deleting-documents-memories-and-starting-over) · 2026-12-04

## Syne

Syne saves facts with embeddings in PostgreSQL and retrieves them separately from conversation history.

In v1.24.12 source, deleting a member removes their owned direct-message sessions and clears ownership on saved facts. Those facts can survive the member and the source transcript.

[Tool](https://github.com/riyogarta/syne/blob/569d88698e9159f083e0a5aba1d91e1f4d659ddb/syne/memory/engine.py#L64-L120) · [Code](https://github.com/riyogarta/syne/blob/569d88698e9159f083e0a5aba1d91e1f4d659ddb/syne/db/models.py#L310-L364) · 2026-12-11

## TigerData Memory Engine

Stores versioned memories in Postgres and exposes temporal and hybrid recall through MCP.

In the v0.9.4 source, deleting a live memory copies its full content into history. Readers with access to the event's tree can retrieve that content while the event is retained.

[Tool](https://github.com/timescale/memory-engine) · [Code](https://github.com/timescale/memory-engine/blob/030965d77acfa4b288e7829a18fcf4b2cbc96e42/packages/database/space/migrate/idempotent/004_memory_event.sql#L24-L145) · 2026-11-20

## Venice Memoria

Stores summaries and embeddings in separate browser-local chat and character pools and retrieves relevant entries in later conversations.

Clearing site data erases browser-local Memoria records. Restoring a standard Venice backup can bring back the conversations, but the backup excludes those memory records.

[Tool](https://venice.ai/blog/venice-memoria-technical-overview) · [Documented](https://venice.ai/blog/venice-memoria-technical-overview#does-restoring-from-a-backup-restore-my-memories) · 2026-01-23

## Zep Cloud

Ingested episodes feed a graph of dated facts and entities for scoped retrieval.

After ordinary v4 episode or thread deletion, earlier internal snapshots can retain the deleted data indefinitely if the graph stops changing. Deleting the graph removes those snapshot versions.

[Tool](https://help.getzep.com/v4/searching-the-graph) · [Documented](https://help.getzep.com/v4/context-retention#deletion-behavior) · undated

## ZoomMate

Saves personal preferences and work context and uses them in later responses when saved memory is enabled.

Disabling saved memory stops new capture and future use while retaining existing entries. Removing them requires a separate action in the desktop memory controls.

[Tool](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0090005) · [Documented](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0090005) · 2026-11-16
