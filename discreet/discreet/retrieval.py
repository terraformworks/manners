"""Rank only current, eligible records. Retrieval cannot decide authority."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from math import isfinite, log

from .store import Conflict, Entry, Storage, View

Dense = Callable[[str, list[str]], Sequence[float]]


def lexical(query: str, texts: list[str]) -> list[float]:
    """BM25 on the allowed candidate set. Recompute document frequencies per view."""

    def tokens(text: str) -> list[str]:
        return re.findall(r"\w+", text.casefold())

    docs = [Counter(tokens(t)) for t in texts]
    avg = sum(d.total() for d in docs) / len(docs) if docs else 0
    terms = set(tokens(query))
    weights = {}
    for w in sorted(terms):
        df = sum(w in d for d in docs)
        weights[w] = log(1 + (len(docs) - df + 0.5) / (df + 0.5))
    return [
        sum(
            weight * 2.5 * d[w] / (d[w] + 1.5 * (0.25 + 0.75 * d.total() / (avg or 1)))
            for w, weight in weights.items()
            if w in d
        )
        for d in docs
    ]


def rank(*scores: Sequence[float]) -> list[int]:
    """One-based reciprocal rank fusion. Zero and negative similarities are misses."""
    fused: dict[int, float] = {}
    for values in scores:
        if len(values) != len(scores[0]) or not all(isfinite(x) for x in values):
            raise ValueError("invalid scorer output")
        for i, idx in enumerate(
            sorted(range(len(values)), key=lambda j: -values[j]), 1
        ):
            if values[idx] > 0:
                fused[idx] = fused.get(idx, 0.0) + 1 / (60 + i)
    return sorted(fused, key=lambda j: (-fused[j], j))


@dataclass(frozen=True)
class Packet:
    evidence: tuple[Entry, ...]
    path: tuple[str, ...]
    missing: tuple[str, ...]

    @property
    def complete(self) -> bool:
        """For the requested fields only. Never a guarantee of exhaustive source coverage."""
        return not self.missing


def unique(rows: list[Entry], subject: str, field: str) -> Entry | None:
    hits = [x for x in rows if x.subject == subject and x.field == field]
    if len(hits) > 1:
        raise Conflict("multiple current values")
    return hits[0] if hits else None


def rule(rows: list[Entry], subject: str, name: str) -> Entry | None:
    rules = [x for x in rows if x.kind == "procedural"]
    return unique(rules, subject, name) or unique(rules, "*", name)


class Recall(Storage):
    def related(
        self, view: View, subject: str, relation: str, *, at: int
    ) -> tuple[Entry, ...]:
        """Return all permitted, currently supported edges, without choosing one."""
        with self._transaction():
            matches = (
                x
                for x in self._visible(view, at, subject=subject).values()
                if x.link and x.field == relation
            )
            return tuple(sorted(matches, key=lambda x: (x.value, x.id)))

    def _rules(self, view: View, subject: str, name: str, at: int) -> Entry | None:
        entries = list(self._visible(view, at, subject=subject).values())
        if subject != "*":
            entries.extend(self._visible(view, at, subject="*").values())
        return rule(entries, subject, name)

    def _select(
        self,
        view: View,
        subject: str,
        via: tuple[str, ...],
        procedure: str | None,
        at: int,
    ) -> tuple[list[Entry], list[Entry], Entry | None, str | None]:
        edges = []
        for relation in via:
            visible = self._visible(view, at, subject=subject).values()
            edge = unique([x for x in visible if x.link], subject, relation)
            if not edge:
                return [], [], None, relation
            edges.append(edge)
            subject = edge.value
        visible = self._visible(view, at, subject=subject).values()
        pool = [x for x in visible if x.kind != "procedural" and not x.link]
        return (
            edges,
            pool,
            self._rules(view, subject, procedure, at) if procedure else None,
            None,
        )

    def procedure(
        self, view: View, subject: str, name: str, *, at: int
    ) -> Entry | None:
        with self._transaction():
            return self._rules(view, subject, name, at)

    def recall(
        self,
        view: View,
        subject: str,
        query: str,
        *,
        at: int,
        required: Sequence[str],
        procedure: str | None = None,
        via: tuple[str, ...] = (),
        limit: int = 8,
        dense: Dense | None = None,
    ) -> Packet:
        """The host declares required fields and a typed path before search."""
        if limit < 1 or len(via) > 3 or not required:
            raise ValueError(
                "expected a positive budget, required fields and at most three edges"
            )
        with self._transaction():
            selection = self._select(view, subject, via, procedure, at)
        edges, pool, guidance, missing_link = selection
        if missing_link is not None:
            return Packet((), (), (missing_link,))
        target = edges[-1].value if edges else subject
        mandatory: list[tuple[str, Entry | None]] = [(x.field, x) for x in edges]
        if procedure:
            mandatory.append((procedure, guidance))
        mandatory.extend((f, unique(pool, target, f)) for f in dict.fromkeys(required))
        missing = [f for f, x in mandatory if x is None]
        if len(mandatory) > limit:
            return Packet((), (), ("budget",))
        selected = [x for _, x in mandatory if x is not None]
        # Keep optional text matches separate from deterministic proof requirements.
        candidates = [x for x in pool if x not in selected]
        if candidates and limit > len(selected):
            texts = [x.field + " " + x.value for x in candidates]
            lists = [lexical(query, texts)]
            if dense:
                lists.append(list(dense(query, texts)))
            selected.extend(
                candidates[i] for i in rank(*lists)[: limit - len(selected)]
            )
            # Only changes to this query's inputs can invalidate it. Never
            # re-use the first snapshot after a slow external scoring callback.
            with self._transaction():
                if selection != self._select(view, subject, via, procedure, at):
                    raise Conflict("evidence changed during ranking")
        return Packet(tuple(selected), tuple(x.id for x in edges), tuple(missing))
