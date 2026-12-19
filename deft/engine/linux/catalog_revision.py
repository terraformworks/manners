"""Revise a pinned synthetic stock bundle, keeping unchanged Writer reports intact."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import stat
from threading import Lock
import time

from catalog_bundle import ARTIFACTS, NAMES, build_bundle
from catalog_report import create_report
from catalog_revision_plan import plan_revision


def _read(path, limit=4 << 20):
    if path.parent.resolve(strict=True) != path.parent:
        raise ValueError(f'Noncanonical parent for {path}')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= limit:
            raise ValueError(f'Expected a bounded, unaliased regular file: {path}')
        data = stream.read(limit + 1)
    if len(data) != info.st_size:
        raise ValueError(f'File changed while reading: {path}')
    return data, (info.st_dev, info.st_ino, sha256(data).hexdigest())


def _write(path, data):
    if path.parent.resolve(strict=True) != path.parent:
        raise ValueError(f'Noncanonical output parent for {path}')
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _snapshot(root, reports):
    """Check the entire fixed bundle layout without following paths from the index."""
    # Both copies use the same canonical serialization in catalog_bundle and catalog_report.
    expected = {root / 'index.json': None,
                root / 'full-reconciliation.json': reports['full']['files']['reconciliation.json']}
    for name in NAMES:
        entry = reports[name]
        if entry['path'] != name or set(entry['files']) != set(ARTIFACTS):
            raise ValueError(f'Unexpected report layout: {name}')
        for filename in ARTIFACTS:
            expected[root / name / filename] = entry['files'][filename]
        if name != 'full':
            for suffix, key in (('observed', 'primary'), ('stock', 'secondary')):
                expected[root / 'inputs' / f'{name}-{suffix}.json'] = entry['sourceHashes'][key]

    snapshot = {}
    folders = {path.parent for path in expected}
    for folder in folders:
        info = folder.lstat()
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError(f'Unsafe bundle directory: {folder}')
        snapshot[folder] = (info.st_dev, info.st_ino)
        children = {p for p in expected.keys() | folders if p.parent == folder}
        if set(folder.iterdir()) != children:
            raise ValueError(f'Unexpected bundle contents: {folder}')
    for path, digest in expected.items():
        _, fingerprint = _read(path, 64 << 20)
        if digest is not None and fingerprint[2] != digest:
            raise ValueError(f'Bundle hash mismatch: {path}')
        snapshot[path] = fingerprint
    return snapshot


def revise_bundle(observed: Path, old_stock: Path, old_bundle: Path, new_stock: Path, out: Path,
                  *, pin, old_stock_pin, index_pin, stock_pin, render=None) -> dict:
    started = time.monotonic()
    observed, old_stock, old_bundle, new_stock, out = (
        Path(p).absolute() for p in (observed, old_stock, old_bundle, new_stock, out))
    if (old_bundle.resolve(strict=True) != old_bundle or not old_bundle.is_dir() or
            out.parent.resolve(strict=True) != out.parent or out.is_relative_to(old_bundle) or
            os.path.lexists(out)):
        raise ValueError('Expected a canonical baseline and a fresh output outside it')
    paths = (observed, old_stock, new_stock, old_bundle / 'index.json')
    if any(p.is_relative_to(old_bundle) for p in paths[:3]):
        raise ValueError('Register inputs must be separate from the baseline bundle')
    raw, fingerprints = zip(*(_read(p) for p in paths))
    if len({fp[:2] for fp in fingerprints}) != len(paths):
        raise ValueError('Aliased revision inputs')
    plan = plan_revision(*raw, pin=pin, old_stock_pin=old_stock_pin,
                         stock_pin=stock_pin, index_pin=index_pin)
    for totals in (plan['beforeTotals'], plan['afterTotals']):
        if totals['primaryRows'] != 300 or totals['secondaryRows'] != 305:
            raise ValueError('Expected 300 observations and 305 stock rows')
    reports = {entry['name']: entry for entry in json.loads(raw[3])['reports']}
    baseline = _snapshot(old_bundle, reports)
    if baseline[paths[3]] != fingerprints[3]:
        raise ValueError('Baseline index changed')

    def check_sources():
        if tuple(_read(p)[1] for p in paths) != fingerprints:
            raise ValueError('Revision input or index changed')

    if render is None:
        render = create_report
    calls, copies = set(), set()
    lock = Lock()

    def produce(primary, secondary, folder, *, pin, stock_pin):
        name = folder.name
        check_sources()
        if name in plan['rerender']:
            with lock:
                if name in calls:
                    raise ValueError('Duplicate render request')
                calls.add(name)
            return render(primary, secondary, folder, pin=pin, stock_pin=stock_pin)

        if name not in plan['reuse'] or reports[name]['sourceHashes'] != dict(primary=pin, secondary=stock_pin):
            raise ValueError(f'Cannot reuse {name} with changed inputs')
        if _read(primary)[1][2] != pin or _read(secondary)[1][2] != stock_pin:
            raise ValueError(f'Derived files changed before copying {name}')
        folder.mkdir(mode=0o700)
        for filename in ARTIFACTS:
            source = old_bundle / name / filename
            data, original = _read(source, 64 << 20)
            if original != baseline[source]:
                raise ValueError(f'Baseline artifact changed: {source}')
            target = folder / filename
            _write(target, data)
            _, copied = _read(target, 64 << 20)
            if copied[:2] == original[:2] or copied[2] != original[2]:
                raise ValueError(f'Invalid copy: {target}')
        with lock:
            copies.add(name)

    check_sources()
    index = build_bundle(observed, new_stock, out, pin=pin, stock_pin=stock_pin, render=produce)
    index_raw, index_id = _read(out / 'index.json')
    errors = list(index['errors'])
    try:
        if (json.loads(index_raw) != index or index['status'] != 'complete' or
                index['totals'] != plan['afterTotals'] or calls != set(plan['rerender']) or
                copies != set(plan['reuse']) or len(calls) != 2 or len(copies) != 4):
            raise ValueError('Incomplete revision or unexpected work')
        revised = {entry['name']: entry for entry in index['reports']}
        snapshot = _snapshot(out, revised)
        for name in copies:
            if (revised[name]['files'] != reports[name]['files'] or
                    revised[name]['sourceHashes'] != reports[name]['sourceHashes']):
                raise ValueError(f'Reused report differs from baseline: {name}')
            for filename in ARTIFACTS:
                if snapshot[out / name / filename][:2] == baseline[old_bundle / name / filename][:2]:
                    raise ValueError(f'Aliased report: {name}/{filename}')
        if snapshot[out / 'index.json'] != index_id or _snapshot(old_bundle, reports) != baseline:
            raise ValueError('Bundle changed during revision')
        check_sources()
    except (ValueError, OSError, KeyError, TypeError) as exc:
        errors.append(str(exc))

    verified = {entry['name'] for entry in index['reports'] if entry['status'] == 'verified'}
    manifest = dict(version=1, status='failed' if errors else 'verified', errors=errors,
                    inputHashes=plan['inputHashes'], correction=plan['correction'],
                    affectedPart=plan['affectedPart'], renderCalls=len(calls), reuseCopies=len(copies),
                    rerendered=sorted(calls & verified), reused=sorted(copies & verified),
                    timingNote='Copied reports retain original conversion and reopen timings.',
                    indexSha256=index_id[2], elapsedSeconds=time.monotonic() - started)
    _write(out / 'revision.json', (json.dumps(manifest, sort_keys=True) + '\n').encode())
    return manifest


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    for name in ('observed', 'old_stock', 'old_bundle', 'new_stock', 'out'):
        parser.add_argument(name, type=Path)
    for name in ('pin', 'old-stock-pin', 'index-pin', 'stock-pin'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        result = revise_bundle(**vars(args))
    except (ValueError, OSError, KeyError, TypeError) as exc:
        result = dict(status='failed', errors=[str(exc)])
    print(json.dumps(result, sort_keys=True))
    return 0 if result['status'] == 'verified' else 1


if __name__ == '__main__':
    raise SystemExit(main())
