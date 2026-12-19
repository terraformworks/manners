"""Measure recovery of the single update in paired synthetic histories, before any answer."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

from . import Entry, Memory, View
from .retrieval import lexical, rank


def order(scores: list[float]) -> list[int]:
    # Include zero scores, with stable source order for ties, to match the pilot.
    return sorted(range(len(scores)), key=lambda i: -scores[i])


def select(
    request: str, docs: list[str], vectors: dict[str, list[float]], k: int
) -> dict[str, list[str]]:
    lex = lexical(request, docs)
    ranked = {"lexical": order(lex)}
    if vectors:
        q = vectors[request]
        dense = [
            math.fsum(x * y for x, y in zip(q, vectors[d], strict=True)) for d in docs
        ]
        ranked["dense"] = order(dense)
        fused = rank(lex, dense)
        ranked["hybrid"] = fused + [j for j in ranked["lexical"] if j not in fused]
    # Return records in original order for the reader. No gold in the ranker.
    return {
        name: [docs[i] for i in sorted(indices[:k])] for name, indices in ranked.items()
    }


def read_sources(files: dict[str, list[str]], subject: str | None) -> list[str]:
    # Each variant gets its own fresh DB. No sibling variants or answer keys enter storage.
    db = Memory("fixture", ":memory:")
    try:
        db.set_team("staff", "reader", [])
        db.record_batch(
            [
                Entry(
                    f"{name}.{n}",
                    "episodic",
                    name,
                    "record",
                    text,
                    "fixture",
                    "author",
                    "staff",
                    0,
                )
                for name, items in files.items()
                for n, text in enumerate(items)
            ]
        )
        return [e.value for e in db.episodes(View("reader"), subject=subject, at=0)]
    finally:
        db.close()


def measure(
    pairs: list[dict[str, Any]],
    vectors: dict[str, list[float]],
    k: int,
    *,
    all_files: bool = False,
) -> dict[str, dict[str, int]]:
    if k <= 0 or not pairs:
        raise ValueError("positive k and nonempty pairs required")
    result: dict[str, dict[str, int]] = {}
    for c in pairs:
        docs = [
            read_sources(c[v]["files"], None if all_files else c["subject"])
            for v in ["t", "c"]
        ]
        a, b = [select(c["request"], d, vectors, k) for d in docs]
        changed = [(x, y) for x, y in zip(*docs, strict=True) if x != y]
        if len(changed) != 1:
            raise ValueError("expected one changed record")
        t, control = changed[0]
        for name in a:
            total = result.setdefault(
                name,
                {
                    "pairs": 0,
                    "changed_update": 0,
                    "contrast_update": 0,
                    "both_updates": 0,
                    "identical_pairs": 0,
                },
            )
            total["pairs"] += 1
            total["changed_update"] += t in a[name]
            total["contrast_update"] += control in b[name]
            total["both_updates"] += t in a[name] and control in b[name]
            total["identical_pairs"] += a[name] == b[name]
    return result


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("cases", type=Path)
    cli.add_argument("--export-text", type=Path)
    cli.add_argument(
        "--vectors",
        type=Path,
        help="normalized JSON vectors ordered by the exported text list",
    )
    cli.add_argument("--all-files", action="store_true")
    cli.add_argument("--k", type=int, default=4)
    args = cli.parse_args()
    cases = [json.loads(s) for s in args.cases.read_text().splitlines()]
    texts = sorted(
        {c["request"] for c in cases}
        | {
            doc
            for c in cases
            for arm in ("t", "c")
            for documents in c[arm]["files"].values()
            for doc in documents
        }
    )
    if args.export_text:
        args.export_text.write_text(json.dumps(texts, ensure_ascii=False))
    vecs = (
        dict(zip(texts, json.loads(args.vectors.read_text()), strict=True))
        if args.vectors
        else {}
    )
    print(json.dumps(measure(cases, vecs, args.k, all_files=args.all_files), indent=2))
