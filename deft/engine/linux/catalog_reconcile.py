"""Reconcile two supplied synthetic registers without generating expected records."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat


MAX_BYTES = 4 * 1024 * 1024
STOCK_FIELDS = {'sourceKey', 'code', 'revision', 'quantity'}


def _text(value):
    return type(value) is str and 0 < len(value) <= 256 and value.isprintable() and bool(value.strip())


def _validate(rows, *, primary):
    seen = set()
    for row in rows:
        if type(row) is not dict or not _text(row.get('code')) or not _text(row.get('revision')):
            raise ValueError('Invalid code or revision')
        quantity = row.get('quantity')
        if type(quantity) is not int or not 0 <= quantity < 2**53:
            raise ValueError('Expected a nonnegative safe integer quantity')
        if primary:
            identity = row.get('seed')
            if type(identity) is not int or identity < 0 or not _text(row.get('title')):
                raise ValueError('Invalid browser seed or title')
        else:
            identity = row.get('sourceKey')
            if set(row) != STOCK_FIELDS or not _text(identity):
                raise ValueError('Invalid stock row')
        if identity in seen:
            raise ValueError('Duplicate seed or stock source key')
        seen.add(identity)


def reconcile(observed: dict, stock: dict) -> dict:
    if (type(observed) is not dict or type(observed.get('count')) is not int or
            type(observed.get('rows')) is not list or not 1 <= observed['count'] <= 1000 or
            observed['count'] != len(observed['rows'])):
        raise ValueError('Invalid browser register')
    if (type(stock) is not dict or set(stock) != {'version', 'source', 'rows'} or
            type(stock['version']) is not int or stock['version'] != 1 or
            stock['source'] != 'Synthetic stock register' or type(stock['rows']) is not list):
        raise ValueError('Invalid stock register')
    primary = observed['rows']
    _validate(primary, primary=True)
    _validate(stock['rows'], primary=False)
    counts = Counter((row['code'], row['revision']) for row in primary)
    exact, by_code = defaultdict(list), defaultdict(list)
    secondary = []
    for item in sorted(stock['rows'], key=lambda row: row['sourceKey']):
        entry = dict(item, primaryRefs=[], used=False)
        secondary.append(entry)
        exact[item['code'], item['revision']].append(entry)
        by_code[item['code']].append(entry)

    rows, matched, exceptions = [], [], []
    for index, item in enumerate(primary, 1):
        ref = f'P{index:03d}'
        key = item['code'], item['revision']
        candidates = exact[key]
        quantity = delta = None
        if counts[key] > 1 or len(candidates) > 1:
            status = 'ambiguous'
        elif candidates:
            chosen = candidates[0]
            chosen['used'] = True
            quantity = chosen['quantity']
            delta = quantity - item['quantity']
            status = 'quantity' if delta else 'matched'
        else:
            candidates = by_code[item['code']]
            status = 'wrong_revision' if candidates else 'missing'

        # A wrong-revision reference must never clear an exact match's use.
        for candidate in candidates:
            candidate['primaryRefs'].append(ref)
        (matched if status == 'matched' else exceptions).append(ref)
        rows.append(dict(primaryRef=ref, seed=item['seed'], code=item['code'], revision=item['revision'],
                         title=item['title'], primaryQuantity=item['quantity'], status=status,
                         secondaryRefs=[c['sourceKey'] for c in candidates],
                         secondaryQuantity=quantity, delta=delta))

    for entry in secondary:
        entry['primaryRefs'].sort()
    unused = [entry['sourceKey'] for entry in secondary if not entry['used']]
    totals = dict(primaryRows=len(primary), secondaryRows=len(secondary), matched=len(matched),
                  exceptions=len(exceptions), unusedSecondary=len(unused),
                  primaryQuantity=sum(row['quantity'] for row in primary),
                  secondaryQuantity=sum(row['quantity'] for row in secondary))
    return dict(matched=matched, exceptions=exceptions, rows=rows, secondary=secondary,
                unusedSecondary=unused, totals=totals)


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate JSON field')
    return obj


def _invalid_constant(value):
    raise ValueError(f'Invalid JSON constant: {value}')


def _pinned(path, pin):
    if type(pin) is not str or not re.fullmatch('[0-9a-f]{64}', pin):
        raise ValueError('Expected a lowercase SHA-256 pin')
    path = Path(path).absolute()
    if path.parent.resolve(strict=True) != path.parent:
        raise ValueError('Expected a canonical input directory')

    def opener(name, flags):
        return os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK)

    with open(path, 'rb', opener=opener) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_BYTES:
            raise ValueError('Expected a bounded regular register file')
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) != info.st_size or sha256(raw).hexdigest() != pin:
        raise ValueError('Register does not match its pin')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid_constant)


def reconcile_files(observed: Path, stock: Path, *, pin: str, stock_pin: str) -> dict:
    result = reconcile(_pinned(observed, pin), _pinned(stock, stock_pin))
    result['sourceHashes'] = dict(primary=pin, secondary=stock_pin)
    return result
