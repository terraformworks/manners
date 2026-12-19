"""Six-report synthetic stock bundle: one full report and five code-grouped parts. CU bundle lane, 13 Dec 2026.

build_bundle pins and reconciles the whole register first with the unchanged catalog_reconcile, saves
full-reconciliation.json, partitions rows by exact code (every revision of a code stays together),
writes pinned part inputs, renders six reports at most two at a time, then checks coverage and that
every local status maps exactly to the global result before writing index.json. A failed render or
check is recorded in index.json with status 'failed'; it never claims six verified reports.
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

from catalog_reconcile import _pinned, reconcile_files
from catalog_report import paragraphs

NAMES = ['full'] + [f'part-{n:02d}' for n in range(1, 6)]
ARTIFACTS = ('report.odt', 'reconciliation.json', 'reopen.txt', 'result.json')
PARTS, CAPACITY = 5, 60
PIN = re.compile(r'[0-9a-f]{64}')
ROW_FIELDS = ('seed', 'code', 'revision', 'title', 'primaryQuantity', 'status', 'secondaryRefs',
              'secondaryQuantity', 'delta')


def partition_indices(observed):
    """Group every row by exact code, sort groups by (-size, code), first-fit into 5 bins of exactly 60."""
    groups = defaultdict(list)
    for index, row in enumerate(observed['rows']):
        groups[row['code']].append(index)
    bins = [[] for _ in range(PARTS)]
    for code, members in sorted(groups.items(), key=lambda item: (-len(item[1]), item[0])):
        if len(members) > CAPACITY:
            raise ValueError(f'Code group {code!r} exceeds one part')
        target = next((b for b in bins if len(b) + len(members) <= CAPACITY), None)
        if target is None:
            raise ValueError('Code groups do not pack into five parts')
        target.extend(members)
    if any(len(b) != CAPACITY for b in bins):
        raise ValueError('Expected exactly 300 rows packed as five parts of 60')
    return [sorted(b) for b in bins]


def _read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 64 << 20:
            raise ValueError(f'{path.name} is not a bounded regular file')
        data = b''
        while chunk := os.read(fd, 1 << 20):
            data += chunk
        return data
    finally:
        os.close(fd)


def _write(path, value):
    data = (json.dumps(value, sort_keys=True) + '\n').encode('utf-8')
    with open(path, 'xb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    return sha256(data).hexdigest()


def _check_report(out, entry, global_result, refs, keys):
    """Hash actual artifacts and require the local reconciliation to equal the global slice."""
    folder = out / entry['path']
    info = os.lstat(folder)
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError('Report folder is not a plain directory')
    raw = {name: _read(folder / name) for name in ARTIFACTS}
    entry['files'] = {name: sha256(data).hexdigest() for name, data in raw.items()}
    result = json.loads(raw['result.json'])
    local = json.loads(raw['reconciliation.json'])
    if (result.get('status') != 'verified' or result.get('sourceHashes') != entry['sourceHashes'] or
            local.get('sourceHashes') != entry['sourceHashes'] or
            result.get('odtSha256') != entry['files']['report.odt'] or
            result.get('reconciliationSha256') != entry['files']['reconciliation.json'] or
            result.get('reopenSha256') != entry['files']['reopen.txt']):
        raise ValueError('Report result does not match its artifacts or source pins')
    rows = {row['primaryRef']: row for row in global_result['rows']}
    stock = {item['sourceKey']: item for item in global_result['secondary']}
    # Recompute from the global rows. Two matching local files can both be wrong.
    matched = sum(rows[ref]['status'] == 'matched' for ref in refs)
    totals = dict(primaryRows=len(refs), secondaryRows=len(keys), matched=matched,
                  exceptions=len(refs)-matched, unusedSecondary=sum(not stock[k]['used'] for k in keys),
                  primaryQuantity=sum(rows[r]['primaryQuantity'] for r in refs),
                  secondaryQuantity=sum(stock[k]['quantity'] for k in keys))
    for record in (result, local):
        if record.get('totals') != totals or any(type(n) is not int for n in record['totals'].values()):
            raise ValueError('Report totals differ from the global slice')
    if type(result.get('paragraphs')) is not int or result['paragraphs'] != len(paragraphs(local)):
        raise ValueError('Report paragraph count differs from the reconciliation')
    to_global = {f'P{n:03d}': ref for n, ref in enumerate(refs, 1)}
    if len(local['rows']) != len(refs) or [r['primaryRef'] for r in local['rows']] != list(to_global):
        raise ValueError('Local rows do not map one-to-one to global references')
    for row in local['rows']:
        expected = rows[to_global[row['primaryRef']]]
        if any(row[field] != expected[field] for field in ROW_FIELDS):
            raise ValueError(f'Local {row["primaryRef"]} differs from global {expected["primaryRef"]}')
    if [item['sourceKey'] for item in local['secondary']] != keys:
        raise ValueError('Local stock rows differ from the assigned source keys')
    for item in local['secondary']:
        expected = stock[item['sourceKey']]
        mapped = sorted(to_global[ref] for ref in item['primaryRefs'])
        if (item['used'] is not expected['used'] or item['quantity'] != expected['quantity'] or
                mapped != expected['primaryRefs']):
            raise ValueError(f'Stock row {item["sourceKey"]} accountability differs from global')
    if [to_global[r] for r in local['exceptions']] != [r for r in refs if rows[r]['status'] != 'matched']:
        raise ValueError('Local exceptions differ from global statuses')


def build_bundle(observed, stock, out, *, pin, stock_pin, render=None) -> dict:
    started = time.monotonic()
    if type(pin) is not str or type(stock_pin) is not str or not PIN.fullmatch(pin) or not PIN.fullmatch(stock_pin):
        raise ValueError('Pins must be lowercase SHA-256 hex')
    out = Path(out).absolute()
    if out.parent.resolve(strict=True) != out.parent or os.path.lexists(out):
        raise ValueError('Output folder must be new with a canonical parent')
    observed, stock = Path(observed).absolute(), Path(stock).absolute()
    # Whole-register reconciliation first; both pins are checked before anything is written.
    global_result = reconcile_files(observed, stock, pin=pin, stock_pin=stock_pin)
    primary, secondary = _pinned(observed, pin), _pinned(stock, stock_pin)
    if render is None:
        from catalog_report import create_report as render

    out.mkdir(mode=0o700)
    os.chmod(out, 0o700)
    _write(out / 'full-reconciliation.json', global_result)
    index = dict(version=1, status='failed', inputHashes=dict(primary=pin, secondary=stock_pin),
                 totals=dict(global_result['totals']), elapsedSeconds=None, reports=[], errors=[])
    try:
        bins = partition_indices(primary)
        owner = {primary['rows'][i]['code']: part for part, members in enumerate(bins) for i in members}
        assigned = [[] for _ in range(PARTS)]
        for item in secondary['rows']:
            code = item['code']
            part = owner[code] if code in owner else sha256(code.encode('utf-8')).digest()[0] % PARTS
            assigned[part].append(item)
        (out / 'inputs').mkdir(mode=0o700)
        jobs = [dict(name='full', observed=observed, stock=stock, pin=pin, stock_pin=stock_pin,
                     refs=[row['primaryRef'] for row in global_result['rows']],
                     keys=[item['sourceKey'] for item in global_result['secondary']])]
        for part, members in enumerate(bins):
            name = NAMES[part + 1]
            rows = sorted(assigned[part], key=lambda item: item['sourceKey'])
            part_obs, part_stock = out / 'inputs' / f'{name}-observed.json', out / 'inputs' / f'{name}-stock.json'
            jobs.append(dict(
                name=name, observed=part_obs, stock=part_stock,
                pin=_write(part_obs, dict(count=len(members), rows=[primary['rows'][i] for i in members])),
                stock_pin=_write(part_stock, dict(version=1, source=secondary['source'], rows=rows)),
                refs=[f'P{i + 1:03d}' for i in members], keys=[item['sourceKey'] for item in rows]))
        refs = sorted(ref for job in jobs[1:] for ref in job['refs'])
        keys = sorted(key for job in jobs[1:] for key in job['keys'])
        if refs != jobs[0]['refs'] or keys != sorted(jobs[0]['keys']):
            raise ValueError('Parts do not cover every browser and stock row exactly once')

        def run(job):
            try:
                render(job['observed'], job['stock'], out / job['name'], pin=job['pin'], stock_pin=job['stock_pin'])
                return None
            except Exception as error:  # Recorded per report; the index then fails closed.
                return f'{type(error).__name__}: {error}'

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(run, jobs))
        for job, error in zip(jobs, outcomes):
            entry = dict(name=job['name'], path=job['name'], primaryRefs=job['refs'], secondaryRefs=sorted(job['keys']),
                         sourceHashes=dict(primary=job['pin'], secondary=job['stock_pin']), status='failed', files={})
            if error is None:
                try:
                    _check_report(out, entry, global_result, job['refs'], job['keys'])
                    entry['status'] = 'verified'
                except Exception as failure:  # Any malformed artifact fails this report closed.
                    error = f'{type(failure).__name__}: {failure}'
            if error is not None:
                entry['error'] = error
                index['errors'].append(f"{job['name']}: {error}")
            index['reports'].append(entry)
        if len(index['reports']) == 6 and all(e['status'] == 'verified' for e in index['reports']):
            index['status'] = 'complete'
    except (OSError, ValueError, KeyError, TypeError) as error:
        index['errors'].append(f'bundle: {type(error).__name__}: {error}')
    index['elapsedSeconds'] = time.monotonic() - started
    _write(out / 'index.json', index)
    return index


def main(argv=None):
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('observed', type=Path)
    parser.add_argument('stock', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--pin', required=True)
    parser.add_argument('--stock-pin', required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        index = build_bundle(args.observed, args.stock, args.out, pin=args.pin, stock_pin=args.stock_pin)
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(json.dumps(dict(status='failed', error=f'{type(error).__name__}: {error}')))
        return 1
    print(json.dumps(index, sort_keys=True))
    return 0 if index['status'] == 'complete' else 1


if __name__ == '__main__':
    raise SystemExit(main())
