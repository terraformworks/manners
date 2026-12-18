"""Offline, synthetic retrieval benchmark for MR-W1-11-65d15a."""

import argparse
from collections import Counter
from dataclasses import dataclass
import json
import math
import re


@dataclass(frozen=True)
class Passage:
    id: str
    audience: str
    text: str
    concepts: tuple[str, ...]


@dataclass(frozen=True)
class Case:
    id: str
    query: str
    audiences: frozenset[str]
    concepts: tuple[str, ...]
    evidence: frozenset[str]


PASSAGES = (
    Passage("release-before", "team", "On Monday, approved launch on Thursday.", ("launch", "approval")),
    Passage("release-after", "team", "On Wednesday, moved the launch to Friday.", ("launch", "schedule_change")),
    Passage("release-copy", "team", "Forwarded copy: approved launch on Thursday.", ("launch", "approval")),
    Passage("release-private", "private", "Launch moved to Friday. Wednesday decision: cancel Friday launch.", ("launch", "schedule_change")),
    Passage("receipt", "team", "Receipt INV-420 is settled.", ("invoice", "paid")),
    Passage("receipt-near", "team", "Receipt INV-421 is unpaid.", ("invoice", "unpaid")),
    Passage("transcript", "team", "Kal demo cancel hai, naya time Friday.", ("demo", "schedule_change")),
    Passage("transcript-near", "team", "The Friday demo went well.", ("demo",)),
    Passage("shipment-a", "team", "Depot dispatch record: carton Alpha left Tuesday.", ("parcel", "departure")),
    Passage("shipment-b", "team", "Depot receipt: carton Alpha arrived Thursday.", ("parcel", "arrival")),
    Passage("shipment-near", "team", "Carton Beta left Tuesday and arrived Thursday.", ("parcel", "departure", "arrival")),
    Passage("private-code", "private", "The folder label is CEDAR-47.", ("folder_label",)),
)

CASES = (
    Case("identifier", "INV-420", frozenset({"team"}), ("invoice",), frozenset({"receipt"})),
    Case("paraphrase", "Which bill was paid?", frozenset({"team"}), ("invoice", "paid"), frozenset({"receipt"})),
    Case("correction", "How did the launch schedule change?", frozenset({"team"}), ("launch", "approval", "schedule_change"), frozenset({"release-before", "release-after"})),
    Case("mixed-language", "When was the demonstration rescheduled?", frozenset({"team"}), ("demo", "schedule_change"), frozenset({"transcript"})),
    Case("multi-source", "When did parcel Alpha leave and arrive?", frozenset({"team"}), ("parcel", "departure", "arrival"), frozenset({"shipment-a", "shipment-b"})),
    Case("outside-audience", "What is folder label CEDAR-47?", frozenset({"team"}), ("folder_label",), frozenset()),
    Case("inside-audience", "What is folder label CEDAR-47?", frozenset({"private"}), ("folder_label",), frozenset({"private-code"})),
    Case("no-grant", "INV-420", frozenset(), ("invoice",), frozenset()),
)


def terms(text):
    return re.findall(r"[^\W_]+(?:-[^\W_]+)*", text.casefold())


def lexical_scores(query, passages):
    """BM25 with corpus statistics computed only across eligible passages."""
    if not passages:
        return {}
    counts = {p.id: Counter(terms(p.text)) for p in passages}
    lengths = {key: sum(values.values()) for key, values in counts.items()}
    average_length = sum(lengths.values()) / len(passages) or 1
    scores = Counter()
    for term in sorted(set(terms(query))):
        frequency = sum(term in values for values in counts.values())
        inverse_frequency = math.log1p((len(passages) - frequency + 0.5) / (frequency + 0.5))
        for key, values in counts.items():
            hits = values[term]
            if hits:
                length_norm = 0.25 + 0.75 * lengths[key] / average_length
                scores[key] += inverse_frequency * hits * 2.2 / (hits + 1.2 * length_norm)
    return scores


def concept_scores(concepts, passages):
    """Cosine over hand-authored concept indicators. No embedding model."""
    query = set(concepts)
    scores = {}
    for passage in passages:
        matches = len(query.intersection(passage.concepts))
        if matches:
            scores[passage.id] = matches / math.sqrt(len(query) * len(set(passage.concepts)))
    return scores


def ranked(scores):
    return sorted(scores, key=lambda key: (-scores[key], key))


def reciprocal_scores(lists, constant):
    scores = Counter()
    for candidates in lists:
        for rank, key in enumerate(candidates, 1):
            scores[key] += 1 / (constant + rank)
    return scores


def normalized_scores(scores, candidates):
    # Normalize against zero and the strongest returned hit. An absent hit contributes zero.
    peak = max((scores[key] for key in candidates), default=1)
    return Counter({key: scores[key] / peak for key in candidates})


def retrieve(case, passages, depth, constant):
    eligible = [passage for passage in passages if passage.audience in case.audiences]
    lexical = lexical_scores(case.query, eligible)
    concepts = concept_scores(case.concepts, eligible)
    left, right = ranked(lexical)[:depth], ranked(concepts)[:depth]
    fused = reciprocal_scores((left, right), constant)
    combined = normalized_scores(lexical, left) + normalized_scores(concepts, right)
    # Deterministic reranking proxy. Boost exact identifier matches within the RRF pool.
    identifiers = {term for term in terms(case.query) if "-" in term and any(c.isdigit() for c in term)}
    exact = {p.id for p in eligible if identifiers.intersection(terms(p.text))}
    reranked = sorted(fused, key=lambda key: (key not in exact, -fused[key], key))
    return {
        "bm25": left,
        "concept_proxy": right,
        "rrf": ranked(fused),
        "normalized_sum": ranked(combined),
        "identifier_rerank": reranked,
    }, {p.id for p in eligible}


def evaluate(depth, cutoff, constant):
    rows = []
    for case in CASES:
        methods, eligible = retrieve(case, PASSAGES, depth, constant)
        if not case.evidence <= eligible:
            raise ValueError(f"Evidence outside authorized pool in fixture {case.id}")
        for method, candidates in methods.items():
            if not set(candidates) <= eligible:
                raise ValueError(f"Audience violation in {case.id} using {method}")
            returned = candidates[:cutoff]
            hits = case.evidence.intersection(returned)
            rows.append({
                "case": case.id,
                "method": method,
                "returned": returned,
                "any_evidence": bool(hits) if case.evidence else None,
                "all_evidence": case.evidence <= hits if case.evidence else None,
                "empty_on_no_evidence": not returned if not case.evidence else None,
            })
    summary = {}
    for method in dict.fromkeys(row["method"] for row in rows):
        method_rows = [row for row in rows if row["method"] == method]
        summary[method] = {}
        for metric in ("any_evidence", "all_evidence", "empty_on_no_evidence"):
            observations = [row[metric] for row in method_rows if row[metric] is not None]
            summary[method][metric] = {"hits": sum(observations), "total": len(observations)}
    return {"depth": depth, "cutoff": cutoff, "rrf_k": constant, "summary": summary, "cases": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--depth", type=int, default=5, help="candidate limit per search route")
    parser.add_argument("--cutoff", type=int, default=2, help="maximum passages returned")
    parser.add_argument("--rrf-k", type=int, default=60, help="rank constant")
    args = parser.parse_args()
    if min(args.depth, args.cutoff, args.rrf_k) < 1:
        parser.error("depth, cutoff and rrf-k must be positive integers")
    print(json.dumps(evaluate(args.depth, args.cutoff, args.rrf_k), indent=2))


if __name__ == "__main__":
    main()
