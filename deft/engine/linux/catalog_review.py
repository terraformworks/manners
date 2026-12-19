"""Pack a verified synthetic six-report exam into a local, read-only review."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path

from catalog_bundle_exam import grade_bundle, _json, _read, JSON_LIMIT


def review_data(reconciliation, index):
    if (index['status'] != 'complete' or index['inputHashes'] != reconciliation['sourceHashes']
            or index['totals'] != reconciliation['totals']):
        raise ValueError('Unverified or mismatched bundle')
    full, *parts = index['reports']
    refs = [r['primaryRef'] for r in reconciliation['rows']]
    if full['name'] != 'full' or full['primaryRefs'] != refs:
        raise ValueError('Missing or reordered primary references')
    owners = {}
    for n, part in enumerate(parts, 1):
        if part['name'] != f'part-{n:02d}':
            raise ValueError('Missing or repeated part')
        for ref in part['primaryRefs']:
            if ref in owners:
                raise ValueError('Overlapping report parts')
            owners[ref] = part['name']
    if sorted(owners) != sorted(refs):
        raise ValueError('Incomplete report coverage')
    stock = {r['sourceKey']:r for r in reconciliation['secondary']}
    exceptions = [dict(r, part=owners[r['primaryRef']], candidates=[stock[k] for k in r['secondaryRefs']])
                  for r in reconciliation['rows'] if r['status'] != 'matched']
    return dict(totals=index['totals'], sourceHashes=index['inputHashes'], exceptions=exceptions,
                unused=[r for r in reconciliation['secondary'] if not r['used']])


def pack(root, out, pin, stock_pin):
    root = Path(root).absolute()
    bundle = root/'bundle'
    if bundle.resolve(strict=True) != bundle or out.parent.resolve(strict=True) != out.parent:
        raise ValueError('Expected real directories')
    inputs = [bundle/'full-reconciliation.json', bundle/'index.json']
    snapshots = [_read(p, JSON_LIMIT) for p in inputs]
    grade = grade_bundle(root/'observed.json', root/'stock.json', bundle, pin=pin, stock_pin=stock_pin)
    if not grade['valid'] or snapshots != [_read(p, JSON_LIMIT) for p in inputs]:
        raise ValueError('Bundle invalid or changed during review')
    data = review_data(*(_json(raw, path.name) for raw, path in zip(snapshots, inputs)))
    encoded = json.dumps(data, separators=(',', ':'), allow_nan=False).replace('<', r'\u003c')
    template = Path(__file__).resolve().parents[1]/'browser'/'stock-review.html'
    source = template.read_text(encoding='utf-8')
    if source.count('__STOCK_DATA__') != 1:
        raise ValueError('Missing review template marker')
    html = source.replace('__STOCK_DATA__', encoded).encode()
    with out.open('xb') as stream:
        stream.write(html)
    return dict(sha256=sha256(html).hexdigest(), exceptions=len(data['exceptions']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('exam', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--pin', required=True)
    parser.add_argument('--stock-pin', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    print(json.dumps(pack(args.exam, args.output.absolute(), args.pin, args.stock_pin)))
