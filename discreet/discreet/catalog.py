"""Value-free topic discovery. A topic is a lookup hint, never a permission."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .store import Entry


@dataclass(frozen=True)
class Topic:
    subject: str
    kinds: tuple[str, ...]
    fields: tuple[str, ...]
    relations: tuple[str, ...]
    latest_start: int


@dataclass(frozen=True)
class Directory:
    topics: tuple[Topic, ...]
    more: bool


def directory(
    entries: Iterable[Entry], focus: str | None, limit: int, offset: int
) -> Directory:
    if limit < 1:
        raise ValueError("limit must be positive")
    if offset < 0:
        raise ValueError("offset cannot be negative")
    groups: dict[str, list[Entry]] = defaultdict(list)
    for entry in entries:
        groups[entry.subject].append(entry)
    topics = [
        Topic(
            subject,
            tuple(sorted({x.kind for x in group})),
            tuple(sorted({x.field for x in group})),
            tuple(sorted({x.field for x in group if x.link})),
            max(x.start for x in group),
        )
        for subject, group in groups.items()
    ]
    topics.sort(
        key=lambda t: (
            t.subject != focus,
            "working" not in t.kinds,
            -t.latest_start,
            t.subject,
        )
    )
    return Directory(
        tuple(topics[offset : offset + limit]), len(topics) > offset + limit
    )
