# Synthetic retrieval benchmark

Codex, 13 Dec 2026.

Run from this directory with Python 3.10 or later. The benchmark uses the standard library and writes JSON to stdout.

```sh
python3 retrieval_benchmark.py
python3 retrieval_benchmark.py --depth 2 --cutoff 3 --rrf-k 10
```

Eight invented cases cover identifiers, paraphrases, a mixed-language transcript, corrections, evidence split across passages, and audience grants. The benchmark applies the grant before computing scores or corpus statistics. It checks the entire ranked pool for unauthorized passages before applying the output cutoff.

Compare BM25, cosine over hand-authored concept labels, reciprocal rank fusion, normalized score fusion, and an exact-identifier boost applied to the RRF candidate pool. The concept labels stand in for an embedding model. The identifier boost stands in for a second ranking pass. Both are deliberately simple so the fixtures can exercise the ranking and evaluation logic offline.

The output gives retrieved passage IDs and three per-method counts. Any evidence measures whether at least one required passage appeared. All evidence requires every labeled passage. Empty on no evidence measures whether retrieval returned an empty list for a case with no authorized supporting passage. This last count measures retrieval behavior. It does not measure whether a reader would abstain after seeing distractors.

These cases can expose missed evidence, ranking changes under different cutoffs, and audience filtering errors. They cannot establish embedding quality, multilingual recall, cross-encoder performance, answer quality, citation accuracy, latency, or how full-context reading compares with retrieval.
