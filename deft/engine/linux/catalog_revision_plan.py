"""Pure plan for one pinned stock correction against a verified six-report bundle. CU plan lane, 13 Dec 2026.

plan_revision takes raw bytes only. It checks all four SHA-256 pins before decoding, parses strict
UTF-8 JSON without duplicate keys, re-reconciles both stock versions with the unchanged
catalog_reconcile, and re-derives the old index's grouping and part source hashes. The only allowed
change is S001 quantity 201 -> 194 resolving one exact browser row from 'quantity' to 'matched'.
It returns which reports to re-render and which four to reuse. It performs no IO.
"""
from hashlib import sha256
import hmac
import json
import re

from catalog_bundle import partition_indices
from catalog_reconcile import reconcile

NAMES = ['full'] + [f'part-{n:02d}' for n in range(1, 6)]
ARTIFACTS = {'report.odt', 'reconciliation.json', 'reopen.txt', 'result.json'}
SOURCE_KEY, BEFORE, AFTER = 'S001', 201, 194
HEX = re.compile(r'[0-9a-f]{64}')


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _same(a, b):
    """Deep equality that also requires identical types (True != 1, 194.0 != 194)."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(map(_same, a, b))
    return a == b


def _unique(pairs):
    names = [name for name, _ in pairs]
    _require(len(set(names)) == len(names), 'Duplicate JSON key')
    return dict(pairs)


def _reject_constant(token):
    raise ValueError(f'Non-finite JSON constant {token}')


def _decode(data, pin, label):
    _require(type(data) is bytes, f'{label} must be raw bytes')
    _require(type(pin) is str and HEX.fullmatch(pin) is not None, f'{label} pin must be lowercase SHA-256 hex')
    _require(hmac.compare_digest(sha256(data).hexdigest(), pin), f'{label} does not match its pin')
    try:
        value = json.loads(data.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_reject_constant)
    except UnicodeDecodeError as error:
        raise ValueError(f'{label} is not UTF-8') from error
    _require(type(value) is dict, f'{label} must be a JSON object')
    return value


def _hash(value):
    # Same serialization catalog_bundle uses for derived part inputs.
    return sha256((json.dumps(value, sort_keys=True) + '\n').encode('utf-8')).hexdigest()


def _layout(observed, stock):
    """Expected refs, stock keys and derived source hashes for each report, from the bundle policy."""
    rows, bins = observed['rows'], partition_indices(observed)
    owner = {rows[i]['code']: part for part, members in enumerate(bins) for i in members}
    assigned = [[] for _ in bins]
    for item in stock['rows']:
        code = item['code']
        assigned[owner[code] if code in owner else sha256(code.encode('utf-8')).digest()[0] % len(bins)].append(item)
    layout = {'full': dict(primaryRefs=[f'P{i:03d}' for i in range(1, len(rows) + 1)],
                           secondaryRefs=sorted(item['sourceKey'] for item in stock['rows']))}
    for part, members in enumerate(bins):
        items = sorted(assigned[part], key=lambda item: item['sourceKey'])
        layout[NAMES[part + 1]] = dict(
            primaryRefs=[f'P{i + 1:03d}' for i in members], secondaryRefs=[item['sourceKey'] for item in items],
            sourceHashes=dict(primary=_hash(dict(count=len(members), rows=[rows[i] for i in members])),
                              secondary=_hash(dict(version=stock['version'], source=stock['source'], rows=items))))
    return layout, owner


def _check_index(index, pin, old_stock_pin, layout, totals):
    _require(_same(index.get('version'), 1) and index.get('status') == 'complete' and _same(index.get('errors'), []),
             'Old index is not a complete version 1 bundle')
    _require(_same(index.get('inputHashes'), dict(primary=pin, secondary=old_stock_pin)),
             'Old index was not built from the pinned browser and stock registers')
    _require(_same(index.get('totals'), totals), 'Old index totals differ from the pinned registers')
    reports = index.get('reports')
    _require(type(reports) is list and [r.get('name') if type(r) is dict else None for r in reports] == NAMES,
             'Old index must list full and part-01..part-05 in order')
    for entry in reports:
        name = entry['name']
        files = entry.get('files')
        _require(entry.get('path') == name and entry.get('status') == 'verified', f'{name} is not a verified report')
        _require(type(files) is dict and set(files) == ARTIFACTS and
                 all(type(v) is str and HEX.fullmatch(v) for v in files.values()), f'{name} artifact digests are malformed')
        expected = layout[name]
        _require(_same(entry.get('primaryRefs'), expected['primaryRefs']) and
                 _same(entry.get('secondaryRefs'), expected['secondaryRefs']),
                 f'{name} coverage differs from the code-group partition')
        hashes = dict(primary=pin, secondary=old_stock_pin) if name == 'full' else expected['sourceHashes']
        _require(_same(entry.get('sourceHashes'), hashes), f'{name} source hashes differ from its derived inputs')


def _correction(old, new):
    _require(_same({k: v for k, v in old.items() if k != 'rows'}, {k: v for k, v in new.items() if k != 'rows'}),
             'Stock envelope changed')
    before = {item['sourceKey']: item for item in old['rows']}
    after = {item['sourceKey']: item for item in new['rows']}
    _require(before.keys() == after.keys() and len(before) == len(old['rows']) == len(new['rows']),
             'Stock source keys changed')
    changed = [key for key in before if not _same(before[key], after[key])]
    _require(changed == [SOURCE_KEY], f'Exactly one change to {SOURCE_KEY} is allowed')
    old_row, new_row = before[SOURCE_KEY], after[SOURCE_KEY]
    _require(_same({k: v for k, v in old_row.items() if k != 'quantity'},
                   {k: v for k, v in new_row.items() if k != 'quantity'}), 'Only the quantity may change')
    _require(_same(old_row['quantity'], BEFORE) and _same(new_row['quantity'], AFTER),
             f'{SOURCE_KEY} quantity must change from {BEFORE} to {AFTER}')
    return old_row


def plan_revision(observed_raw, old_stock_raw, new_stock_raw, index_raw, *, pin, old_stock_pin, stock_pin, index_pin):
    # Every pin binds its raw bytes before anything is decoded.
    observed = _decode(observed_raw, pin, 'Browser register')
    old = _decode(old_stock_raw, old_stock_pin, 'Old stock register')
    new = _decode(new_stock_raw, stock_pin, 'New stock register')
    index = _decode(index_raw, index_pin, 'Old index')
    before_result, after_result = reconcile(observed, old), reconcile(observed, new)
    target = _correction(old, new)

    layout, owner = _layout(observed, old)
    _check_index(index, pin, old_stock_pin, layout, before_result['totals'])
    new_layout, _ = _layout(observed, new)

    exact = [n for n, row in enumerate(observed['rows'])
             if row['code'] == target['code'] and row['revision'] == target['revision']]
    _require(len(exact) == 1 and _same(observed['rows'][exact[0]]['quantity'], AFTER),
             'The correction must resolve exactly one browser row with the corrected quantity')
    ref = f'P{exact[0] + 1:03d}'
    changed = [(a['primaryRef'], a['status'], b['status'])
               for a, b in zip(before_result['rows'], after_result['rows']) if not _same(a, b)]
    _require(changed == [(ref, 'quantity', 'matched')], 'The correction must change only its row from quantity to matched')

    old_totals, new_totals = before_result['totals'], after_result['totals']
    expected = dict(old_totals, matched=old_totals['matched'] + 1, exceptions=old_totals['exceptions'] - 1,
                    secondaryQuantity=old_totals['secondaryQuantity'] + AFTER - BEFORE)
    _require(_same(new_totals, expected), 'Totals must gain one match and keep row coverage and unused rows')

    affected = NAMES[owner[target['code']] + 1]
    _require(ref in layout[affected]['primaryRefs'] and SOURCE_KEY in layout[affected]['secondaryRefs'],
             'The corrected row and stock key must share one owning part')
    reuse = [name for name in NAMES[1:] if name != affected]
    for name in reuse:
        _require(_same(new_layout[name], layout[name]), f'{name} inputs would change')
    return dict(
        version=1,
        inputHashes=dict(primary=pin, oldStock=old_stock_pin, newStock=stock_pin, oldIndex=index_pin),
        correction=dict(sourceKey=SOURCE_KEY, code=target['code'], revision=target['revision'],
                        before=BEFORE, after=AFTER),
        affectedPart=affected, rerender=['full', affected], reuse=reuse,
        beforeTotals=old_totals, afterTotals=new_totals,
        sourceHashes={name: dict(old=layout[name]['sourceHashes'], new=new_layout[name]['sourceHashes'])
                      for name in NAMES[1:]},
    )
