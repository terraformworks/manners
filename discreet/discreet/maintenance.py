"""Optional host task for an existing offline memory store."""

from __future__ import annotations

import argparse
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from threading import Event

from . import Memory


def maintain(
    db: Memory, wait: Callable[[int], bool], *, interval: int = 7200, once: bool = False
) -> int:
    """Flush pending headers on startup and each tick. Release locks between batches."""
    if interval < 1:
        raise ValueError("positive interval required")
    total = 0
    while True:
        processed = db.refresh_index(force=True)
        total += processed
        if processed == 256:
            continue
        if once or wait(interval):
            return total


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("box")
    parser.add_argument("--interval", type=int, default=7200)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if not args.database.is_file():
        parser.error("supply an existing SQLite fixture")
    with closing(Memory(args.box, str(args.database))) as db:
        print(maintain(db, Event().wait, interval=args.interval, once=args.once))


if __name__ == "__main__":
    main()
