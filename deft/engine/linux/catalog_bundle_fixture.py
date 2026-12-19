"""Fixed synthetic stock input and whole-code partition policy for 300 observations."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import random
import re
import stat


MAX_BYTES = 4 << 20
MAX_QUANTITY = (1 << 53) - 1


def _text(value):
    return type(value) is str and 0 < len(value) <= 256 and value.isprintable() and bool(value.strip())


def partition_indices(observed):
    """First-fit by descending group size, then code. Keep duplicates together."""
    if (type(observed) is not dict or type(observed.get('count')) is not int or
            type(observed.get('rows')) is not list or observed['count'] != 300 or
            len(observed['rows']) != 300):
        raise ValueError('Expected exactly 300 observations')
    groups = defaultdict(list)
    for i, row in enumerate(observed['rows']):
        if type(row) is not dict or type(row.get('seed')) is not int or row['seed'] != 300 - i:
            raise ValueError('Expected seeds 300 through 1 in request order')
        if not all(_text(row.get(field)) for field in ('code', 'revision', 'title')):
            raise ValueError('Invalid observation text')
        if type(row.get('quantity')) is not int or not 0 <= row['quantity'] <= MAX_QUANTITY:
            raise ValueError('Invalid observation quantity')
        groups[row['code']].append(i)

    parts = [[] for _ in range(5)]
    for code in sorted(groups, key=lambda key: (-len(groups[key]), key)):
        indices = groups[code]
        for part in parts:
            if len(part) + len(indices) <= 60:
                part.extend(indices)
                break
        else:
            raise ValueError('Whole code groups do not fit five parts of 60')
    return [sorted(part) for part in parts]


def _extra_code(part):
    for k in range(256):
        code = f'EXTRA-B{part + 1:02d}-{k}'
        if sha256(code.encode('utf-8')).digest()[0] % 5 == part:
            return code
    raise ValueError('No extra code for partition')


def build_stock(observed):
    parts = partition_indices(observed)
    rows = observed['rows']
    if len({(row['code'], row['revision']) for row in rows}) != len(rows):
        raise ValueError('Stock fixture requires unique code and revision pairs')
    counts = Counter(row['code'] for row in rows)
    changes = {}
    for part in parts:
        singles = [i for i in part if counts[rows[i]['code']] == 1]
        if len(singles) < 4:
            raise ValueError('Each part needs four globally unique codes')
        changes.update(zip(singles[:4], ('increase', 'omit', 'stale', 'duplicate')))

    # Start in global request order so the seeded shuffle is reproducible.
    stock = []
    for i, row in enumerate(rows):
        change = changes.get(i)
        if change == 'omit':
            continue
        item = dict(sourceKey=f'S{i + 1:03d}', code=row['code'], revision=row['revision'],
                    quantity=row['quantity'])
        if change == 'increase':
            item['quantity'] += 7
        elif change == 'stale':
            item['revision'] = 'STALE-' + item['revision']
        stock.append(item)
        if change == 'duplicate':
            stock.append(dict(item, sourceKey=item['sourceKey'] + '-DUP', quantity=item['quantity'] + 1))
        if stock[-1]['quantity'] > MAX_QUANTITY or not _text(item['revision']):
            raise ValueError('Mutation exceeds stock field limits')

    for part in range(5):
        code = _extra_code(part)
        if code in counts:
            raise ValueError('Extra stock code collides with an observation')
        stock.append(dict(sourceKey=f'X{part + 1:02d}', code=code, revision='R00', quantity=11))
    random.Random(17).shuffle(stock)
    return dict(version=1, source='Synthetic stock register', rows=stock)


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate JSON field')
    return obj


def _invalid_constant(token):
    raise ValueError(f'Invalid JSON constant: {token}')


def _read_observed(path, pin):
    if not re.fullmatch('[0-9a-f]{64}', pin):
        raise ValueError('Expected a lowercase SHA-256 pin')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_BYTES:
            raise ValueError('Expected a bounded regular observation file')
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) != info.st_size or sha256(raw).hexdigest() != pin:
        raise ValueError('Observation does not match its pin')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid_constant)


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('observed', type=Path)
    parser.add_argument('stock', type=Path)
    parser.add_argument('--pin', required=True)
    args = parser.parse_args()
    for path in (args.observed, args.stock):
        if path.parent.resolve(strict=True) != path.absolute().parent:
            parser.error('Expected canonical parent directories')
    stock = build_stock(_read_observed(args.observed, args.pin))
    raw = (json.dumps(stock, sort_keys=True) + '\n').encode('utf-8')
    with os.fdopen(os.open(args.stock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    print(json.dumps(dict(stockSha256=sha256(raw).hexdigest(), rows=len(stock['rows']))))


if __name__ == '__main__':
    main()
