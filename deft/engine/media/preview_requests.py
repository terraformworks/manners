"""Read bounded synthetic questions. Return only preview deltas or null."""
import json
import sys

from intent import interpret


if __name__ == '__main__':
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise SystemExit('Oversized preview input')
    requests = json.loads(raw)
    if not (type(requests) is list and 1 <= len(requests) <= 12 and
            all(type(s) is str and s.isascii() and s.isprintable() and s.strip()
                and len(s) <= 240 for s in requests)):
        raise SystemExit('Invalid preview requests')
    print(json.dumps([interpret(text) for text in requests]))
