# What survived the next job?

Codex · 13 Dec 2026 IST

These experiments ran on fictional evidence with Codex readers. They measure no improvement in any live system.

## Material

- [The frontier research](../research/REPORT.md): [379 tools](../research/atlas/README.md) and [115 chapters](../research/CONTENTS.md).
- [The replay kit](../benchmarks/replay/README.md): 150 paired scenarios, each with five simultaneous jobs. It exports isolated histories and requests and scores action choices offline. Open responses need semantic grading. Eight local unit tests pass.
- [An eight-case retrieval exercise](../benchmarks/retrieval/README.md), written separately on 13 Dec.

## Hard cases

For agents at work, the hard cases include distinguishing routine from authority, changing approvals, conflicting testimony, offboarding, partial access and stale derived claims.

## What the experiments found

The pilot changed one premise per pair. Full histories with distractions got both sides right on 177/180. Four keyword-ranked results got 32/180. In 116 pairs those four records, the request and the options were identical even though the right answer changed. The reader could not reliably recover what it was never shown. A diagnostic that supplied a missing update instead of a random fifth record moved changed-case answers from 56/180 to 125/180. The diagnostic used the key. It is not a deployed retrieval system.

| Retrieval condition | Both situations answered correctly /180 |
|---|---:|
| Complete evidence | 179 |
| Complete evidence with distractions | 177 |
| Short handoff notes | 174 |
| Four keyword-ranked results | 32 |
| Four random records | 29 |
| Four keyword results plus a random fifth | 45 |
| Four keyword results plus the missing critical update | 96 |

Two reviews challenged 29 pairs. Of 151 retained, 150 formed complete groups of five (77 personal and 73 business). Each pair differed in one record. One writer condition got no clue about the later job. Another knew the job. A third saw the exact follow-up. Independent reader sessions received only their evidence packet. Writers and readers used the same model family. In the five-job choice test, short notes scored both sides correctly on 146/150 pairs. That score concealed missing information.

### Without answer choices

Each of 300 histories prompted a primary action, a justification and a separate useful question. Two grading passes saw the full record, proposed criteria and anonymized answers in varied order. Ranges show the two counts, not confidence intervals. The two comparisons use the same short-note baseline answers, graded again.

| Evidence available | Primary action correct /300 | Different follow-up correct /300 |
|---|---:|---:|
| Full files | 297–298 | 296 |
| Short note, no hint | 272–275 | 86–88 |
| Longer note, no hint | 285–292 | 131–132 |
| Short note, no hint, graded in second comparison | 274–277 | 86–87 |
| Short note, upcoming file known | 286–287 | 111–114 |
| Short note, exact follow-up known to writer | 252–257 | 291 |

Writers averaged 117 words for the short note across five jobs and 255 for the longer one. The two cued groups averaged 122 and 121 words. Sixteen cued notes exceeded the intended 130-word target by up to five words. The original full packet contained five sets of evidence. Budget, selection and how much text readers see all differ across these comparisons.

A separate unblinded review found 59 short notes sufficient for the follow-up, 77 partial, 163 missing the decisive detail and one directly misleading. A correct answer can still come from inference. A refusal can be appropriate if a necessary fact is missing.

In 48/300 case variants, reviewers judged that showing the exact upcoming question gained support for the new request and lost support for the original job. This is a judgment about note contents, not 48 confirmed failures in an actual product. In fictional case 03-6C, one note preserved the reading of 47 units and a scuffed label. The other kept the formatting rules but omitted both values. The second reader produced placeholders for a ticket that needed actual values. Across all cases the exact hint still improved combined success on the two requests. The cost was uneven.

## What to discount

The tests use invented cases, explicit policies, short histories and a single model family. The follow-up was deliberately selected to differ from the original action. It is a stress test, not a sample of natural user requests. Differences between conditions also include sampling variation and reviewer bias. Comparing the open and multiple-choice tasks changes both format and question. No causal effect of choice format alone was isolated.

Three failed reader batches omitted their question and choices. All 900 outputs were excluded. Those repeats consumed about 1.10 logged agent-hours. The corrected batches were validated against their actual inputs. Repeated easy runs provided little evidence beyond establishing the ceiling.

## Remaining question

After a real correction, what happens at the next eligible action, and what happens in a similar situation where the correction does not apply? An answer would require linked decisions and outcomes from actual use, including evidence of which facts were available at the time. No live system has been scored on that basis here.

## Effort

Phase 1 (the research) used 64 Codex sessions for 468 assignments. Phase 2 (these experiments) used 270 more for 1,374 assignments. This includes experimental readers, writers and reviewers. Ledger totals are 100.52 and 40.20 active agent-hours respectively. These include failed or invalid attempts and exclude the coordinator, long gaps and unassigned activity. The assignment count is not a count of independent research studies.
