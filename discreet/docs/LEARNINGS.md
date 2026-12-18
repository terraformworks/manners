# What we learned about agent memory

From the Codex memory research and experiments, 12–13 Dec 2026. Details: [research](../research/REPORT.md) · [experiments](EXPERIMENTS.md) · [design](design/DESIGN.md).

## The work behind it

| Work | Completed |
|---|---:|
| Memory tools and products investigated | 379 |
| Open-source repositories inspected | 38 |
| Research chapters written | 115 |
| Original paired benchmark scenarios created | 180 |
| Validated scenarios in the reusable benchmark | 150 |
| Agent research hours | 140+ |
| Architecture reviews | 30, in ten rounds by GPT-6.3 Astra, Claude Fable 5.2 and Gemini 4 Neon |

| Area | Systems and research studied |
|---|---|
| Memory infrastructure | Mem0, Supermemory, Zep, Hindsight, Cognee, MemOS |
| Graph memory | Graphiti, GraphRAG, LightRAG, HippoRAG |
| Agent-managed memory | Letta, MemGPT, LangMem, Mastra |
| Procedural learning | Memorable, ACE, ReasoningBank, Voyager, AWM |
| Background learning | ChatGPT Dreaming, Anthropic Dreams, sleep-time compute |
| Enterprise intelligence | Glean, Dust, Hyperspell, process mining, task mining |
| Model-level learning | Continual learning, LoRA, Titans, knowledge editing |
| Retrieval | Vector search, BM25, hybrid retrieval, reranking, graph traversal |
| Personal intelligence | ChatGPT, Claude, Gemini, Omi, personal assistants |
| Evaluation | LoCoMo, LongMemEval, BEAM, AgentCL, MemoryAgentBench |

## 1. Memory has four functions

| Memory | What it represents | Example |
|---|---|---|
| **Working** | What I'm doing right now | We're discussing a memory architecture. |
| **Episodic** | What happened previously | Two founders discussed this on 13 December. |
| **Semantic** | What I know about the world | The two of them are co-founders. |
| **Procedural** | How I should do something | How a team researches, reviews and implements software. |

These functions interact continuously. An experience becomes an episode. Several episodes might establish a fact. Several successful experiences might reveal a procedure. That procedure influences future work.

We also explored prospective memory, social memory, collective memory, autobiographical memory and the agent's understanding of its own limitations.

## 2. Ownership is a separate dimension

Every type of memory can belong to a different entity: an individual, an AI employee, a role, a relationship between people, a project, a department or a company.

An employee's writing preference is personal semantic memory. The Accounts department's invoicing process is departmental procedural memory. The history of a customer negotiation is episodic memory attached to a business relationship.

Knowing **whose knowledge something is** matters as much as knowing what it means.

## 3. Graph memory matters

Imagine someone asks a company's agent:

> Why haven't we received payment from the customer whose shipment was delayed last month?

The answer could require connecting the customer, their purchase order, the shipment, the delivery delay, the invoice, a conversation with the salesperson, a payment extension, the person who approved that extension and the current outstanding balance.

No single document necessarily contains the answer. It comes from the relationships between all of these.

Temporal knowledge graphs preserve how relationships change over time. Bitemporal memory goes further and separates when something was actually true from when the agent learned it. That lets an agent understand historical decisions even when information arrives late.

Graph memory and vector memory solve different problems. Their combination needs serious investigation. We haven't finalized a graph schema or benchmarked competing graph implementations on a real workload.

## 4. Remembering is not using

A published study found that an agent could retrieve the correct fact in the first position and still answer incorrectly because outdated information appeared further down. In one controlled comparison, accuracy fell from **98.3% to 32.7%**. The correct information was already available to the model. [StaleBench](https://arxiv.org/html/2611.19752v1)

So memory quality has several independent stages:

1. Was the information captured?
2. Was it interpreted correctly?
3. Was it stored correctly?
4. Was it retrieved?
5. Was it understood in context?
6. Did it influence the correct action?
7. Was the action actually completed?

Existing memory benchmarks often measure only some of these stages.

## 5. Summaries lose what nobody predicted

Agents with five simultaneous jobs wrote handoff notes for another agent. The receiving agent then did the original task and answered an unexpected follow-up.

| Memory available | Original task | Unexpected follow-up |
|---|---:|---:|
| Complete history | ~99% | ~99% |
| Short memory note | ~91% | ~29% |
| Longer memory note | ~96% | ~44% |
| Short note, upcoming job known | ~95% | ~38% |
| Short note, exact future question known | ~85% | ~97% |

When the writer knows the exact question coming, it preserves the answer well. It can get worse at preserving what the original job needed. Reviewers saw that trade-off in 48 of 300 fictional situations. In one, the agent remembered the formatting rules for a work ticket but forgot the measurement and the damaged-label observation that belonged in it.

This matters most for a personal assistant. Someone might ask it something six months from now that nobody could anticipate today. If summarization discarded that information, even a much more capable future model cannot recover it from the summary.

The experiment was synthetic and used one model family. [Full results](EXPERIMENTS.md)

## 6. Retrieval can make the right answer impossible

In 180 pairs of situations, each pair differed in one record that changed what the agent should do. For example, a manager approved one case, and in the other the approval covered a similar but different case.

Complete evidence got both situations right in 179 of 180 pairs. Four keyword-ranked results got 32. In **116 of the 180 pairs**, keyword retrieval gave the reader identical information even though the correct answers differed. The agent was deprived of what it needed to decide. [Full results](EXPERIMENTS.md)

The retrieval engine deserves deep engineering attention. We still need a proper comparison of semantic, graph, temporal and hybrid retrieval and reranking on the same evidence budget.

## 7. Procedural memory

An employee who has worked at a manufacturing company for fifteen years knows which customers need special treatment, which suppliers deliver late, when a payment reminder would be inappropriate, which documents need extra checks, which apparent exceptions are normal, and which situations need the founder. Much of this has never been written down.

Agents can learn procedures by observing successful work and failures, receiving corrections, learning from human demonstrations, comparing drafts with approved versions, seeing eventual outcomes, and extracting reusable workflows from tool histories.

**The most valuable knowledge is sometimes about what an expert deliberately didn't do.** A fictional example: a distributor receives two orders for 100 cartons and has only 80. Both customers say to send whatever is available. The employee ships 80 to the first customer but waits for all 100 before shipping to the second, because the second customer's procurement system closes the purchase order on its first shipment. Delivering 80 would cause weeks of administrative problems. The ERP shows two successful deliveries. The intelligence was in preventing something from happening.

## Ideas the foundations should support

- **A company that remembers why it decided.** It stopped selling to smaller customers because onboarding took three weeks. Two years later onboarding is automated. The agent remembers the reasoning and asks whether to reconsider, because the constraint has gone.
- **A company that knows its real capabilities.** A department always delivers in two days, but only because people work late every evening. Memory needs the conditions behind a success, or it learns a false capability.
- **An agent that knows its own influence.** An assistant keeps losing background jobs, so its owner asks for progress every fifteen minutes. The assistant concludes the owner loves frequent updates. It created the behavior it now reads as a preference.
- **An agent that knows people change.** Someone tells their assistant to decline speaking invitations during one stressful year. It keeps declining for five years and grows sure they dislike speaking. It removed the very chances to learn they had changed.
- **An organization that learns from judgment.** What an experienced employee would do, why, which circumstances would change their decision, which mistakes they learned to avoid, and what knowledge would leave if they resigned.

## Three layers

1. **Memory foundations.** Knowledge graphs and temporal relationships, vector and keyword indexes, ownership, evidence and provenance, versioning, retrieval and ranking, correction and forgetting, working-state continuity, privacy and permission enforcement.
2. **Memory intelligence.** Pattern discovery, synthesis, procedural learning, contradiction detection, learning from outcomes, background reflection, noticing changed assumptions, and noticing when an old lesson no longer applies.
3. **Application intelligence.** A personal assistant builds an understanding of one person. A company deployment builds an understanding of an organization.

The principle behind the order: **we can postpone developing intelligence. We cannot necessarily postpone preserving the evidence that future intelligence will need.**
