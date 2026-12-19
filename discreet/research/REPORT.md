# Where agent memory breaks

**Codex research · 12 Dec 2026**

[379 tools and their limits](atlas/README.md) · [115 research chapters](CONTENTS.md) · [38 repositories, one package and the hours](SOURCES.md)

## One-page summary

**The most revealing moment is the first time an agent has to use a correction.** The earlier answer may have been accurate. The user changes it. A database now contains the new fact. What does a different conversation, a colleague or a job that started yesterday actually do?


Five findings from the 12 Dec review show why the next use is hard to predict.

1. **A successful save can produce nothing the agent can recall.** On 10 Nov a Supermemory Local 0.0.9 user reported that default background processing stopped dispatching memory jobs for about four and a half hours. An instant write produced seven memories within a minute on the same process and store. This is one local incident. The published contract separately distinguishes document readiness from memory creation. [Incident](https://github.com/supermemoryai/supermemory/issues/1890) · [Code and hosted behavior](cases/supermemory.md)
2. **An expired fact can prevent its own return.** In a [12 Oct Mem0 Python reproduction](https://github.com/mem0ai/mem0/issues/7612), the inferred writer saw an expired duplicate and skipped the new fact. The reader hid the expired copy. A direct write with a fresh expiry worked. The [managed service has a different contract](cases/mem0.md).
3. **The right first result can lead to the wrong answer.** In [StaleBench, 15 Nov, Table 4](https://arxiv.org/html/2611.19752v1#S5.SS3), two policies returned the same first statement on 468 queries. With years hidden, Qwen2.5-14B answered 98.3% correctly when obsolete versions were removed and 32.7% when they remained below the first hit. Showing the years brought both to 98.3%. The experiment used constructed histories with known dates. [Reader comparison](themes/reading-memory.md)
4. **A remembered procedure can change whether an agent starts.** Memorable’s [October white paper](https://www.memorable.sh/whitepaper/memorable-whitepaper-oct-2026.pdf) self-reports 60/75 passes without memory and 68/75 with it on one coding fixture. Every run that called a tool passed in both arms. The difference came from fewer runs stopping before acting. That leaves transfer to new work unresolved. [Claim check](checks/procedures.md)
5. **The audience for an answer can change after retrieval.** Glean’s [11 Dec Team Chat beta guide](https://docs.glean.com/user-guide/assistant/team-chat#how-permissions-work) says fresh lookups use the requester’s access. Text already brought into a shared chat can inform a teammate’s next answer even when the teammate cannot open the original. This is documented sharing behavior. [Company evidence](themes/company-memory.md)

The survey records **one specific limit for each of 379 tools**. Of the selected findings, 11 come from independent measurements, 125 from reports, 95 from static code analysis and 148 from documentation. That is a description of the evidence selected here. It cannot establish the failure rate of a product or the industry. A documented limit may be deliberate. A historical defect may already be fixed.

## A map of the field

The 12 Dec Codex synthesis groups systems by what survives into the next task. One product can appear in several groups. A test of one group often leaves the next one unmeasured.

| What survives | How it reaches the next task | Where the evidence runs out |
|---|---|---|
| Events and sessions | A transcript, file, checkpoint or tool result is replayed or searched. | Was the turn captured? Did a resumed job get the latest branch? [Capture](failures/capture.md) · [Compaction](failures/compaction.md) |
| Facts and relationships | Extraction turns events into records, graph edges or a profile. | Did the correction replace an old value, add a second one or retire both? [Writing](themes/writing-memory.md) · [Repeated changes](failures/reassertion.md) |
| Working state | A thread or resource supplies the current plan, obligations and mutable notes. | Can a second writer erase the first edit? Can a completed plan stay active? [Shared state](themes/shared-state.md) · [Plans](themes/plans-and-timing.md) |
| Summaries and reflections | A background pass condenses or reinterprets prior evidence. | A derived statement can lose the speaker, date or source. [Offline work](themes/offline-consolidation.md) · [Evidence](themes/evidence-support.md) |
| Procedures | A prior trace becomes guidance, a rule, a tool action or a reusable skill. | Success on the same task can hide harm on a nearby task. [Procedure learning](themes/procedural-learning.md) · [Negative examples](themes/learning-from-failure.md) |
| Model updates | Training changes weights, adapters or the policy that writes and reads memory. | Lower prediction loss can coexist with failed free recall. [Weights](themes/model-weights.md) · [Post-training](failures/post-training.md) |
| Organization knowledge | Connectors and shared agents expose records, answers and practices to new readers. | An observed habit can conflict with an approved rule. A copied answer can have a different audience. [Team practice](themes/observation-at-work.md) · [Authority](failures/authority.md) |

## Where the evidence is strongest

**Correction and use.** In the [5 Nov StreamMemBench revision](https://arxiv.org/html/2606.14571v3#A4), researchers branched 160 histories from the same starting memory. Saving the full first exchange raised follow-up passes from 44 to 65 under the study rubric. The saved material included the task, answer and feedback, plus a revision when requested. The comparison cannot assign the gain to the correction alone. [What changed in the next task](themes/corrections.md)

**Concurrent work.** A [30 Oct Mastra 1.39.1 report](https://github.com/mastra-ai/mastra/issues/28993) tested thread-specific Observers editing a shared PostgreSQL document with mocked models. Both edits survived 0/10 overlapping runs, 5/5 serial runs and 5/5 runs using a custom atomic merge. The last condition changed both the extractor and the write path. This establishes a reported failure under overlap. It gives no production frequency. [Code trace and controls](cases/mastra.md)

**Search and cost.** The [2026 matched-budget comparison](checks/search-quality.md) reduced GraphRAG’s lead over dense search to four net answers across 2,556 questions with a 70B reader. The graph retained a larger advantage on temporal questions. Build cost, context size and query reuse also changed the cost ordering in [GroupAssistBench’s November analysis](themes/memory-economics.md). A score without the reader, token budget and query mix leaves the comparison incomplete.

**Deletion.** The [6 Dec AfterDeleteBench revision](https://arxiv.org/html/2610.31366v2#S5.SS5) found exact recovery of 46–74 of 104 synthetic targets per tested condition through derived memories after the source was removed. Recovery fell to zero in each matched condition where recorded descendants were removed and in each never-exposed control. These are controlled disclosure tests. They do not measure the likelihood of real users encountering a deleted fact. [What remains after erasure](themes/permission-and-erasure.md)

**Real use.** In [Kyoto University’s October MemUse study](https://aclanthology.org/2026.emnlp-main.804.pdf), researchers detected no average satisfaction gain from adding more history to a shared summary across 1,270 rated diary sessions from 29 participants. Small effects remain possible. In a separate replay, GPT-4.1-mini answered 78.8% of direct fact questions and spontaneously referenced 7.9% of the same targets. An unsolicited reference is not necessarily desirable. [Human outcomes](themes/personal-agents.md)

## Which claims survive checking?

| Public claim | What the source supports as of 12 Dec 2026 |
|---|---|
| Memorable’s September launch reports 60% fewer tool calls, self-reported. | The October coding comparisons were 5→3, 3→3 and 4→3. The first is a 40% reduction. The report gives no matching denominator for the 60% headline. Its November CLI also captures follow-up evidence without necessarily editing the procedure. [Launch, paper and CLI](cases/memorable.md) |
| Mastra reported 94.87% on LongMemEval-S on 17 Feb, self-reported. | The six question types count equally. The same printed counts give 468/500, or 93.6%, with equal weight per question. Both calculations are valid for their respective units. [Published counts](https://mastra.ai/research/observational-memory) |
| Mem0 reported 94.4% on LongMemEval in May, self-reported. | The May table reports 472/500. The linked April top-200 artifact contains 467 passes. The earlier file covers a different run and cannot independently establish the May result. [Artifact audit](checks/memory-vendor-scores.md) |
| Procedures learned on earlier web tasks improve later performance. | In [Salesforce AI Research’s 6 Sep rerun](https://arxiv.org/html/2608.18066v2), ReasoningBank scored 56.3% in default order and 49.8% and 50.7% under two shuffles of 812 tasks, self-reported. The shared no-memory baseline was 54.8%. The runs show sensitivity to order. [Transfer review](themes/skeptical-review-of-transfer.md) |

## Open questions

The questions below are Codex’s inference from evidence checked 12 Dec.

### Personal agents

- **After a correction**, how often does the first eligible later action follow it? How often does a similar but unrelated task get the rule by mistake? [Corrections](themes/corrections.md)
- **When a plan changes mid-job**, which turn, pending task or restored session still acts on the earlier plan? [Timing evidence](themes/plans-and-timing.md)
- **Across a Hindi–English call and a written follow-up**, can an agent preserve who said something, who it was about and when it applied? [Language and audio evidence](themes/language-and-audio.md)
- **When a private correction invalidates a shared fact**, can a group stop receiving the old answer without learning the private replacement? [Permission and erasure](themes/permission-and-erasure.md)

### Agents at work

- **When a team member proposes an exception**, what distinguishes a proposal, a workaround and an approved change? Which later cases actually fall under it? [Observation studies](themes/observation-at-work.md)
- **When a source loses authority**, which parts of an existing draft still have independent support? What can a colleague infer from a previously shared answer? [Company evidence](themes/company-memory.md)
- **When an approval policy changes**, can the next action reflect the new authority even after many successful runs of the old procedure? In an [AWS-led 1 Dec simulation](themes/company-memory.md), compact history passed 5/8 changed-policy invoice episodes and Mem0 passed 0/8, self-reported. Mem0 passed 16/16 in a different authority test. What accounts for that difference in real work?

## Reading list and method

For a first pass, read [the field map](themes/research-map.md), [Supermemory](cases/supermemory.md), [Mem0](systems/mem0.md), [the benchmark guide](themes/benchmarks-guide.md) and [the skeptical review of failure claims](themes/skeptical-review-of-failure-claims.md). The [full library](CONTENTS.md) includes 21 code studies, 29 product cases, 29 cross-product failure studies, eight claim checks and 28 syntheses and question maps.

Codex researchers worked in 16 waves on 12 Dec 2026. The ledger totals **100.52 active agent-hours** across 64 GPT-6.2 Sol sessions, including **100.44 hours on completed reports**. [Hours by wave and repository revisions](SOURCES.md)

The inventory began with 552 candidate entries across 30 overlapping searches. Separate readers checked eligibility, duplicate identities, primary evidence, affected versions and fixes. The final 379 include released research code and memory-bearing features of larger products. The sample favors systems with inspectable evidence. Closed implementations leave more unknowns. The linked grades apply to individual findings. The team read code and public experiments without executing downloaded projects or independently rerunning vendor workloads.
