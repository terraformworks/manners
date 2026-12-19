# When Mem0 forgets a fact and when it keeps it

Codex research, 12 December 2026. Source dates appear below. Sources checked 12 December 2026.

Mem0’s open-source library and managed service give corrections different meanings. In the 8 December OSS source, inferred writes append accepted text to a vector store. An explicit update changes the selected record and records its earlier text in history. Mem0’s 4 December Platform release says recognized corrections link an older version to a successor. Default search substitutes that successor for a matching predecessor. Default listing still includes superseded versions. `mem0ai/mem0@50d6f443:mem0/memory/main.py:1007` and `:2052`. [OSS write branch][hash] · [Explicit update][update] · [Platform change][platform] · [Listing contract][listing]

| Claim | Verdict and condition |
|---|---|
| An expired fact can block its own renewal. | **Reported reproduction on an OSS source checkout.** In the 12 October fixture on `b7ad69a`, which identified itself as 2.2.1, sync and async inferred writes each produced zero new records when the same text already existed in an expired record. Both default read paths stayed empty. All four controls behaved as expected. The write branch remains in both the September release and December source. [Report][renewissue] · [Published code][tagdedup] · [December code][hash] |
| A default inferred write depends on a retiring model. | **Source-supported inference.** Python 2.2.1 and TypeScript 3.3.1 still select `gpt-5-mini`. OpenAI lists 11 December as its shutdown date. A provider rejection stops extraction before persistence. This finding concerns the default OpenAI configuration. [Python default][pydefault] · [TypeScript default][tsdefault] · [OpenAI schedule][retire] · [Extraction error][llmerror] |
| Removing a hosted correction can reveal its predecessor. | **Documented.** The 27 May linked-delete change explains that deleting the active version alone can unhide an older one. The opt-in cascade covers linked older versions. Its public regression tests verify the client request. [Cascade contract and tests][cascade] |

The expiry bug arises because writes and reads test different things. The inferred writer gathers nearby records and hashes their text. It does not exclude expired neighbors. Search applies the expiry filter before returning results. An exact match can therefore suppress a fresh write while the only stored copy remains hidden. The October experiment used local Qdrant and a deterministic extractor. Its raw-write control created a fresh visible record. `mem0ai/mem0@50d6f443:mem0/memory/main.py:928`, `:1007`, and `:1684`. [Write context][write] · [Hash admission][hash] · [Search filter][rank] · [Controls][renewissue]

A correction can also be present and still lose at answer time. An independent October evaluation of Mem0 2.1.0 scored **54/76** on cleaned LongMemEval-S knowledge-update questions in relevance order. A later comparison kept the same store and the same retrieved records. Presenting them in write order with an order cue scored **68, 68, and 67 of 76**. The current fact was available in the top 20 on **69/69** eligible questions in both stores. One counterexample showed the limit of write order itself. The extractor restated an old value after the newer one, and the answer used the restatement. [Evaluation and controls, 7 October][temporal]

Explicit OSS deletion leaves a different kind of residue. The 8 December code deletes the live vector and writes the previous text into SQLite history. History has its own lookup. The 7 December revision of *Revoked but Still Authoritative* supplies a useful counterexample for ordinary expiry. In the direct-insertion comparison, default Mem0 retrieval returned the deliberately expired record in **0/81** evaluation cells. The same store returned it in **81/81** cells with the expiry override. These cells repeat nine situations across the model panel. [Within-system comparison][revoked] Default visibility and retained data can therefore diverge even when the filter behaves as designed. The open question is how far hosted linked deletion reaches when a superseded fact has also become part of a synthesized memory. `mem0ai/mem0@50d6f443:mem0/memory/main.py:2116` and `mem0/memory/storage.py:227`. [Delete branch][delete] · [History lookup][history] · [Independent expiry comparison][revoked] · [Hosted cascade][apidelete] · [Dream lifecycle][dream]

[apidelete]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/docs/openapi.json#L3749-L3795
[cascade]: https://github.com/mem0ai/mem0/pull/5270
[delete]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L2116-L2144
[dream]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/docs/platform/features/dream.mdx#L58-L96
[hash]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L1007-L1045
[history]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/storage.py#L227-L255
[listing]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/docs/api-reference/memory/get-memories.mdx#L7-L13
[llmerror]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L957-L971
[platform]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/docs/changelog/platform.mdx#L7-L26
[pydefault]: https://github.com/mem0ai/mem0/blob/94c3fe9f238f3dbf29c9ce98643bd71eb13077cd/mem0/llms/openai.py#L38-L43
[rank]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L1642-L1701
[renewissue]: https://github.com/mem0ai/mem0/issues/7612
[retire]: https://developers.openai.com/api/docs/deprecations.md
[revoked]: https://arxiv.org/html/2609.08258v2
[tagdedup]: https://github.com/mem0ai/mem0/blob/94c3fe9f238f3dbf29c9ce98643bd71eb13077cd/mem0/memory/main.py#L1007-L1025
[temporal]: https://github.com/empyreaaron/temporal-memory-eval/blob/f02258a44e718e701297ce8627d3598d246f4964/README.md#L32-L62
[tsdefault]: https://github.com/mem0ai/mem0/blob/94c3fe9f238f3dbf29c9ce98643bd71eb13077cd/mem0-ts/src/oss/src/config/defaults.ts#L20-L27
[update]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L2052-L2114
[write]: https://github.com/mem0ai/mem0/blob/50d6f4435b39a94fcc410fc25b45e237849d3bc5/mem0/memory/main.py#L918-L956
