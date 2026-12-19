"""Independent exam for the 300-row, six-report stock reconciliation bundle. CU lead, 13 Dec 2026.

The grader never imports catalog_bundle, catalog_report, catalog_reconcile, the fixture or the
earlier 100-row exam. It rebuilds the partition policy, the known stock mutations and the expected
reconciliations itself. run_exam uses catalog_bundle_fixture.build_stock only to create its INPUT.
CLI: python3 -B linux/catalog_bundle_exam.py OBSERVED OUT --pin HEX
"""
import argparse
from hashlib import sha256
import io
import json
import math
import os
from pathlib import Path
import random
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
HEX64 = re.compile(r'[0-9a-f]{64}')
JSON_LIMIT, ODT_LIMIT, SAFE_INT = 8 << 20, 32 << 20, (1 << 53) - 1
GRACE_SECONDS = 2.0
PARTS, SIZE = 5, 60
NAMES = ['full'] + [f'part-{p + 1:02d}' for p in range(PARTS)]
REPORT_FILES = ('report.odt', 'reconciliation.json', 'reopen.txt', 'result.json')
FORBIDDEN = ('speedRatio', 'humanRatio', 'speedup', 'humanSeconds', 'costUsd')
ODT_MIME = b'application/vnd.oasis.opendocument.text'
OFFICE, TEXT = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0', 'urn:oasis:names:tc:opendocument:xmlns:text:1.0'
SCRIPT, XLINK = 'urn:oasis:names:tc:opendocument:xmlns:script:1.0', 'http://www.w3.org/1999/xlink'
O = lambda local: '{%s}%s' % (OFFICE, local)
X = lambda local: '{%s}%s' % (TEXT, local)
QUIET_BODY = {X('sequence-decls'), O('forms'), X('variable-decls'), X('user-field-decls'), X('soft-page-break')}
INLINE_EMPTY = {X('soft-page-break'), X('bookmark'), X('bookmark-start'), X('bookmark-end')}


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _text(value, limit=256):
    return type(value) is str and 0 < len(value) <= limit and value.isprintable() and bool(value.strip())


def _same(a, b):
    """Typed equality: True never equals 1 and 1.0 never equals 1."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return a == b


def _read(path, limit, dir_fd=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0), dir_fd=dir_fd)
    try:
        info = os.fstat(fd)
        _require(stat.S_ISREG(info.st_mode) and info.st_size <= limit, f'{path} is not a bounded regular file')
        chunks, total = [], 0
        while chunk := os.read(fd, min(1 << 20, limit + 1 - total)):
            chunks.append(chunk)
            total += len(chunk)
            _require(total <= limit, f'{path} is too large')
        return b''.join(chunks)
    finally:
        os.close(fd)


def _json(raw, label):
    def unique(pairs):
        _require(len({k for k, _ in pairs}) == len(pairs), f'{label}: duplicate JSON member')
        return dict(pairs)

    def constant(token):
        raise ValueError(f'{label}: non-finite JSON number {token}')

    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f'{label}: not strict UTF-8 JSON') from error


def _pinned(path, pin, label):
    _require(type(pin) is str and HEX64.fullmatch(pin) is not None, f'{label} pin must be 64 lowercase hex')
    raw = _read(path, JSON_LIMIT)
    _require(sha256(raw).hexdigest() == pin, f'{label} does not match its pin')
    return raw, _json(raw, label)


# Independent truth: partition policy, known mutations and a plain reconciliation.

def _check_observed(observed):
    _require(type(observed) is dict and type(observed.get('rows')) is list, 'Observation needs rows')
    rows = observed['rows']
    _require(type(observed.get('count')) is int and observed['count'] == 300 == len(rows), 'Expected exactly 300 rows')
    keys = set()
    for index, row in enumerate(rows):
        _require(type(row) is dict and type(row.get('seed')) is int and row['seed'] == 300 - index,
                 'Seeds must run 300..1')
        _require(all(_text(row.get(f)) for f in ('code', 'revision', 'title')), 'Invalid row text')
        _require(type(row.get('quantity')) is int and 0 <= row['quantity'] <= SAFE_INT, 'Invalid row quantity')
        keys.add((row['code'], row['revision']))
    _require(len(keys) == 300, 'This fixed case needs unique code@revision keys')
    return rows


def _bins(rows):
    groups = {}
    for index, row in enumerate(rows):
        groups.setdefault(row['code'], []).append(index)
    bins = [[] for _ in range(PARTS)]
    for _, members in sorted(groups.items(), key=lambda item: (-len(item[1]), item[0])):
        target = next((b for b in bins if len(b) + len(members) <= SIZE), None)
        _require(target is not None, 'Code groups do not pack into five bins of 60')
        target.extend(members)
    _require(all(len(b) == SIZE for b in bins), 'Inexact packing')
    return [sorted(b) for b in bins]


def _extra(part):
    for k in range(256):
        code = f'EXTRA-B{part + 1:02d}-{k}'
        if sha256(code.encode('utf-8')).digest()[0] % PARTS == part:
            return code
    raise ValueError('No extra code for partition')


def _expected_stock(rows, bins):
    counts = {}
    for row in rows:
        counts[row['code']] = counts.get(row['code'], 0) + 1
    role = {}
    for members in bins:
        singles = [i for i in members if counts[rows[i]['code']] == 1]
        _require(len(singles) >= 4, 'A partition lacks four single-code rows')
        role.update(zip(singles[:4], ('quantity', 'missing', 'stale', 'duplicate')))
    stock = []
    for index, row in enumerate(rows):
        kind = role.get(index)
        if kind == 'missing':
            continue
        stock.append(dict(sourceKey=f'S{index + 1:03d}', code=row['code'],
                          revision='STALE-' + row['revision'] if kind == 'stale' else row['revision'],
                          quantity=row['quantity'] + (7 if kind == 'quantity' else 0)))
        if kind == 'duplicate':
            stock.append(dict(sourceKey=f'S{index + 1:03d}-DUP', code=row['code'], revision=row['revision'],
                              quantity=row['quantity'] + 1))
    stock += [dict(sourceKey=f'X{p + 1:02d}', code=_extra(p), revision='R00', quantity=11) for p in range(PARTS)]
    random.Random(17).shuffle(stock)
    return dict(version=1, source='Synthetic stock register', rows=stock)


def _reconcile(primary, secondary, pin, stock_pin):
    exact, by_code, entries = {}, {}, {}
    for item in secondary:
        entry = dict(item, primaryRefs=[], used=False)
        entries[item['sourceKey']] = entry
        exact.setdefault((item['code'], item['revision']), []).append(entry)
        by_code.setdefault(item['code'], []).append(entry)
    rows, matched, exceptions = [], [], []
    for number, row in enumerate(primary, 1):
        ref = f'P{number:03d}'
        hits = sorted(exact.get((row['code'], row['revision']), ()), key=lambda e: e['sourceKey'])
        same = sorted(by_code.get(row['code'], ()), key=lambda e: e['sourceKey'])
        quantity = delta = None
        if len(hits) == 1:
            hits[0]['used'] = True
            quantity = hits[0]['quantity']
            delta = quantity - row['quantity']
            status, refs = ('matched' if delta == 0 else 'quantity'), hits
        elif hits:
            status, refs = 'ambiguous', hits
        elif same:
            status, refs = 'wrong_revision', same
        else:
            status, refs = 'missing', []
        for entry in refs:
            entry['primaryRefs'].append(ref)
        (matched if status == 'matched' else exceptions).append(ref)
        rows.append(dict(primaryRef=ref, seed=row['seed'], code=row['code'], revision=row['revision'],
                         title=row['title'], primaryQuantity=row['quantity'], status=status,
                         secondaryRefs=[e['sourceKey'] for e in refs], secondaryQuantity=quantity, delta=delta))
    ordered = [entries[k] for k in sorted(entries)]
    for entry in ordered:
        entry['primaryRefs'].sort()
    unused = [e['sourceKey'] for e in ordered if not e['used']]
    return dict(sourceHashes=dict(primary=pin, secondary=stock_pin), matched=matched, exceptions=exceptions,
                rows=rows, secondary=ordered, unusedSecondary=unused,
                totals=dict(primaryRows=len(rows), secondaryRows=len(ordered), matched=len(matched),
                            exceptions=len(exceptions), unusedSecondary=len(unused),
                            primaryQuantity=sum(r['quantity'] for r in primary),
                            secondaryQuantity=sum(e['quantity'] for e in ordered)))


def _paragraphs(truth):
    def primary(row):
        dash = lambda v: '-' if v is None else str(v)
        return (f"{row['primaryRef']} | {row['code']}@{row['revision']} | {row['status']} | "
                f"browser={row['primaryQuantity']} | stock={dash(row['secondaryQuantity'])} | "
                f"delta={dash(row['delta'])} | stock refs={','.join(row['secondaryRefs']) or '-'} | {row['title']}")

    def secondary(item):
        return (f"{item['sourceKey']} | {item['code']}@{item['revision']} | quantity={item['quantity']} | "
                f"browser refs={','.join(item['primaryRefs']) or '-'} | {'used' if item['used'] else 'unused'}")

    t, h = truth['totals'], truth['sourceHashes']
    by_ref = {r['primaryRef']: r for r in truth['rows']}
    by_key = {e['sourceKey']: e for e in truth['secondary']}
    return ['Synthetic stock register reconciliation',
            f"Browser rows: {t['primaryRows']} | Stock rows: {t['secondaryRows']} | Matched: {t['matched']} | "
            f"Exceptions: {t['exceptions']} | Unused stock rows: {t['unusedSecondary']}",
            f"Quantity totals (all rows): browser={t['primaryQuantity']} | stock={t['secondaryQuantity']}",
            f"Browser SHA-256: {h['primary']}", f"Stock SHA-256: {h['secondary']}",
            'Exceptions', *([primary(by_ref[r]) for r in truth['exceptions']] or ['None']),
            'Unused stock rows', *([secondary(by_key[k]) for k in truth['unusedSecondary']] or ['None']),
            'Key-by-key reconciliation', *map(primary, truth['rows']),
            'Stock row accountability', *map(secondary, truth['secondary'])]


def _owners(rows, bins):
    owner = {rows[i]['code']: p for p, members in enumerate(bins) for i in members}
    return lambda code: owner.get(code, sha256(code.encode('utf-8')).digest()[0] % PARTS)


# Bounded ODT reading: stdlib ZIP and XML, no macros, links or DTDs.

def _inline(element, out):
    if element.text:
        out.append(element.text)
    for child in element:
        if child.tag == X('span'):
            _inline(child, out)
        elif child.tag == X('s'):
            count = child.get(X('c'), '1')
            _require(count.isdigit() and 0 < int(count) <= 1000, 'Invalid text:s count')
            out.append(' ' * int(count))
        elif child.tag in (X('tab'), X('line-break')):
            out.append('\t' if child.tag == X('tab') else '\n')
        else:
            _require(child.tag in INLINE_EMPTY and not len(child) and not child.text, f'Unsupported inline {child.tag}')
        if child.tail:
            out.append(child.tail)


def _odt_members(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        _require(0 < len(infos) <= 64 and sum(i.file_size for i in infos) <= ODT_LIMIT, 'Unexpected ODT size')
        _require(infos[0].filename == 'mimetype' and infos[0].compress_type == zipfile.ZIP_STORED,
                 'ODT mimetype must be the first stored member')
        names = [i.filename for i in infos]
        _require(len(set(names)) == len(names), 'Duplicate ODT member')
        for name in names:
            parts = name.split('/')
            _require(name and not name.startswith('/') and '\\' not in name and '..' not in parts,
                     f'Unsafe ODT member {name!r}')
            _require(parts[0].lower() not in ('basic', 'scripts') and not name.lower().endswith(('.xba', '.xlb')),
                     f'ODT contains macros: {name}')
        _require(archive.read('mimetype') == ODT_MIME, 'Unexpected ODT mimetype')
        parsed = {}
        for name in names:
            if name.endswith(('.xml', '.rdf')):
                data = archive.read(name)
                _require(b'<!DOCTYPE' not in data and b'<!ENTITY' not in data, f'{name}: DTDs are not allowed')
                parsed[name] = ET.fromstring(data)
        _require('content.xml' in parsed and 'META-INF/manifest.xml' in parsed, 'Incomplete ODT')
        return parsed


def odt_paragraphs(raw):
    try:
        parsed = _odt_members(raw)
    except (zipfile.BadZipFile, zlib.error, ET.ParseError, RuntimeError, EOFError, NotImplementedError,
            KeyError, OSError) as error:
        raise ValueError(f'ODT is unreadable: {type(error).__name__}') from error
    for name, root in parsed.items():
        for element in root.iter():
            _require(not element.tag.startswith('{%s}' % SCRIPT) and element.tag != O('event-listeners')
                     and not (element.tag == O('scripts') and len(element)), f'{name}: scripts are not allowed')
            _require(element.tag != X('a') and '{%s}href' % XLINK not in element.attrib,
                     f'{name}: links are not allowed')
    root = parsed['content.xml']
    body = root.find(O('body')) if root.tag == O('document-content') else None
    text = body.find(O('text')) if body is not None else None
    _require(text is not None, 'ODT has no office:text body')
    paragraphs = []
    for child in text:
        if child.tag in (X('p'), X('h')):
            buffer = []
            _inline(child, buffer)
            paragraphs.append(''.join(buffer))
        else:
            _require(child.tag in QUIET_BODY, f'Unsupported ODT body element {child.tag}')
    return paragraphs


def _listing(directory_fd):
    return sorted(os.listdir(directory_fd))


def _open_dir(name, dir_fd=None):
    return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), dir_fd=dir_fd)


def _grade_report(bundle_fd, entry, truth, label, errors):
    """Check one report directory against its independent truth; return actual file hashes."""
    fd = _open_dir(label, bundle_fd)
    try:
        listing = _listing(fd)
        if listing != sorted(REPORT_FILES):
            errors.append(f'{label}: expected exactly {sorted(REPORT_FILES)}, found {listing}')
        raw = {}
        for name in REPORT_FILES:
            try:
                raw[name] = _read(name, ODT_LIMIT, dir_fd=fd)
            except (OSError, ValueError) as error:
                errors.append(f'{label}/{name}: {error}')
    finally:
        os.close(fd)
    hashes = {name: sha256(data).hexdigest() for name, data in raw.items()}
    expected = _paragraphs(truth)
    checks = []
    if 'reconciliation.json' in raw:
        checks.append((lambda: _same(_json(raw['reconciliation.json'], 'reconciliation.json'), truth),
                       'reconciliation.json differs from the independent truth'))
    if 'report.odt' in raw:
        checks.append((lambda: odt_paragraphs(raw['report.odt']) == expected, 'ODT paragraphs differ'))
    if 'reopen.txt' in raw:
        checks.append((lambda: raw['reopen.txt'].decode('utf-8').splitlines() == expected, 'reopen.txt differs'))
    for check, message in checks:
        try:
            if not check():
                errors.append(f'{label}: {message}')
        except (ValueError, UnicodeDecodeError) as error:
            errors.append(f'{label}: {error}')
    if 'result.json' in raw:
        try:
            result = _json(raw['result.json'], 'result.json')
            _require(type(result) is dict and result.get('status') == 'verified', 'Writer status is not verified')
            _require(_same(result.get('paragraphs'), len(expected)), 'Writer paragraph count differs from truth')
            _require(_same(result.get('totals'), truth['totals']), 'Writer totals differ from truth')
            _require(_same(result.get('sourceHashes'), truth['sourceHashes']), 'result.json source hashes differ')
            for key, name in (('odtSha256', 'report.odt'), ('reconciliationSha256', 'reconciliation.json'),
                              ('reopenSha256', 'reopen.txt')):
                _require(result.get(key) == hashes.get(name), f'result.json {key} mismatch')
            times = [result.get(k) for k in ('elapsedSeconds', 'convertSeconds', 'reopenSeconds')]
            _require(all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for v in times)
                     and times[0] + 1e-6 >= times[1] + times[2], 'result.json timings are invalid')
            _require(not any(k in result for k in FORBIDDEN), 'result.json carries unmeasured ratios or costs')
        except ValueError as error:
            errors.append(f'{label}: {error}')
    if entry is not None and not _same(entry.get('files'), hashes):
        errors.append(f'{label}: index file hashes differ from actual bytes')
    return hashes


def grade_bundle(observed, stock, bundle, *, pin, stock_pin):
    """Read-only grade of one bundle directory. Returns {valid, errors, ...}; never raises on bad input."""
    errors, facts = [], {}
    bundle_fd = None
    try:
        _, observation = _pinned(observed, pin, 'Observation')
        _, register = _pinned(stock, stock_pin, 'Stock')
        rows = _check_observed(observation)
        bins = _bins(rows)
        _require(_same(register, _expected_stock(rows, bins)), 'Stock register differs from the fixed 305-row case')
        owner = _owners(rows, bins)
        full = _reconcile(rows, register['rows'], pin, stock_pin)
        t = full['totals']
        _require((t['matched'], t['exceptions'], t['unusedSecondary'], t['secondaryRows']) == (280, 20, 20, 305),
                 'Exam truth drifted from 280/20/20/305')
        bundle_fd = _open_dir(bundle)
        listing = _listing(bundle_fd)
        wanted = sorted(['index.json', 'full-reconciliation.json', 'inputs'] + NAMES)
        if listing != wanted:
            errors.append(f'Bundle outputs differ: expected {wanted}, found {listing}')
        try:
            if not _same(_json(_read('full-reconciliation.json', JSON_LIMIT, dir_fd=bundle_fd),
                               'full-reconciliation.json'), full):
                errors.append('full-reconciliation.json differs from the independent truth')
        except (OSError, ValueError) as error:
            errors.append(f'full-reconciliation.json: {error}')
        # Expected per-partition inputs, pins and truths, derived from the trusted pinned sources.
        inputs_fd = _open_dir('inputs', bundle_fd)
        try:
            part_names = sorted(f'{n}-{kind}.json' for n in NAMES[1:] for kind in ('observed', 'stock'))
            if _listing(inputs_fd) != part_names:
                errors.append(f'inputs/ must hold exactly {part_names}')
            specs = [dict(name='full', primaryRefs=[f'P{i:03d}' for i in range(1, 301)],
                          secondaryRefs=[e['sourceKey'] for e in full['secondary']],
                          sourceHashes=dict(primary=pin, secondary=stock_pin), truth=full)]
            covered_keys = []
            for p, members in enumerate(bins):
                name = NAMES[p + 1]
                local_rows = [rows[i] for i in members]
                local_stock = [r for r in register['rows'] if owner(r['code']) == p]
                covered_keys += [r['sourceKey'] for r in local_stock]
                raw_obs = _read(f'{name}-observed.json', JSON_LIMIT, dir_fd=inputs_fd)
                raw_stock = _read(f'{name}-stock.json', JSON_LIMIT, dir_fd=inputs_fd)
                part_obs, part_stock = _json(raw_obs, name), _json(raw_stock, name)
                _require(type(part_obs) is dict and _same(part_obs.get('count'), SIZE)
                         and _same(part_obs.get('rows'), local_rows), f'{name}: observed subset differs')
                _require(type(part_stock) is dict and set(part_stock) == {'version', 'source', 'rows'}
                         and _same(part_stock['version'], 1) and part_stock['source'] == register['source']
                         and type(part_stock['rows']) is list
                         and _same(sorted(part_stock['rows'], key=lambda r: str(r.get('sourceKey'))),
                                   sorted(local_stock, key=lambda r: r['sourceKey'])),
                         f'{name}: stock subset differs')
                hashes = dict(primary=sha256(raw_obs).hexdigest(), secondary=sha256(raw_stock).hexdigest())
                truth = _reconcile(local_rows, local_stock, hashes['primary'], hashes['secondary'])
                lt = truth['totals']
                _require((lt['matched'], lt['exceptions'], lt['unusedSecondary'], lt['secondaryRows'])
                         == (56, 4, 4, 61), f'{name}: exam truth drifted from 56/4/4/61')
                # Local statuses must equal the full statuses of the same global rows.
                for local, index in zip(truth['rows'], members):
                    _require(local['status'] == full['rows'][index]['status'], f'{name}: status mapping drifted')
                specs.append(dict(name=name, primaryRefs=[f'P{i + 1:03d}' for i in members],
                                  secondaryRefs=[e['sourceKey'] for e in truth['secondary']],
                                  sourceHashes=hashes, truth=truth))
        finally:
            os.close(inputs_fd)
        _require(sorted(covered_keys) == sorted(r['sourceKey'] for r in register['rows']),
                 'Stock rows are not covered exactly once by the partitions')
        index = _json(_read('index.json', JSON_LIMIT, dir_fd=bundle_fd), 'index.json')
        _require(type(index) is dict, 'index.json must be an object')
        if not (_same(index.get('version'), 1) and index.get('status') == 'complete' and _same(index.get('errors'), [])):
            errors.append('index.json is not a complete version-1 index without errors')
        if not _same(index.get('inputHashes'), dict(primary=pin, secondary=stock_pin)):
            errors.append('index.json inputHashes differ from the trusted pins')
        if not _same(index.get('totals'), full['totals']):
            errors.append('index.json totals differ from the full truth')
        elapsed = index.get('elapsedSeconds')
        if not (type(elapsed) in (int, float) and math.isfinite(elapsed) and elapsed >= 0):
            errors.append('index.json elapsedSeconds is invalid')
        if any(k in index for k in FORBIDDEN):
            errors.append('index.json carries unmeasured ratios or costs')
        reports = index.get('reports')
        if type(reports) is not list or [r.get('name') if type(r) is dict else None for r in reports] != NAMES:
            errors.append(f'index.json must list exactly {NAMES} in order')
            reports = [r for r in reports if type(r) is dict] if type(reports) is list else []
        by_name = {r.get('name'): r for r in reports}
        global_refs = []
        for spec in specs:
            entry = by_name.get(spec['name'])
            if entry is None:
                errors.append(f"{spec['name']}: missing index entry")
            else:
                if set(entry) != {'name', 'path', 'primaryRefs', 'secondaryRefs', 'sourceHashes', 'status', 'files'}:
                    errors.append(f"{spec['name']}: unexpected index entry fields {sorted(entry)}")
                if entry.get('path') != spec['name'] or entry.get('status') != 'verified':
                    errors.append(f"{spec['name']}: index path or status is wrong")
                for key in ('primaryRefs', 'secondaryRefs', 'sourceHashes'):
                    if not _same(entry.get(key), spec[key]):
                        errors.append(f"{spec['name']}: index {key} differ from the independent lineage")
                if spec['name'] != 'full' and type(entry.get('primaryRefs')) is list:
                    global_refs += entry['primaryRefs']
            try:
                facts.setdefault('sha256', {})[spec['name']] = _grade_report(
                    bundle_fd, entry, spec['truth'], spec['name'], errors)
            except (OSError, ValueError) as error:
                errors.append(f"{spec['name']}: {error}")
        if sorted(map(str, global_refs)) != [f'P{i:03d}' for i in range(1, 301)]:
            errors.append('Partition primaryRefs do not cover P001..P300 exactly once')
        facts.update(totals=full['totals'], partitions=[len(b) for b in bins])
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    finally:
        if bundle_fd is not None:
            os.close(bundle_fd)
    return dict(valid=not errors, errors=errors, **facts)


# Runner: input stock, bundle CLI, negatives and the overwrite refusal.

def _write_new(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _stop_group(child, grace):
    def signal_group(number):
        try:
            os.killpg(child.pid, number)
        except ProcessLookupError:
            pass

    signal_group(signal.SIGTERM)
    try:
        child.wait(timeout=grace)
        return
    except subprocess.TimeoutExpired:
        pass
    signal_group(signal.SIGKILL)
    child.wait()


def _invoke_bundle(observed, stock, target, pin, stock_pin, out, log_name, timeout):
    command = [sys.executable, '-B', str(HERE / 'catalog_bundle.py'), str(observed), str(stock), str(target),
               '--pin', pin, '--stock-pin', stock_pin]
    home = out / 'exam-home'
    home.mkdir(mode=0o700, exist_ok=True)
    env = dict(PATH='/usr/local/bin:/usr/bin:/bin', LANG='C.UTF-8', HOME=str(home), TMPDIR=str(home))
    grace = min(GRACE_SECONDS, timeout / 2)
    begin = time.monotonic()
    with (out / log_name).open('xb') as log:
        child = subprocess.Popen(command, cwd=HERE, env=env, stdin=subprocess.DEVNULL, stdout=log,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = child.wait(timeout=timeout - grace)
        except BaseException:
            _stop_group(child, grace)
            raise
    return code, round(time.monotonic() - begin, 3)


def _snapshot(root):
    return {str(p.relative_to(root)): sha256(p.read_bytes()).hexdigest()
            for p in sorted(root.rglob('*')) if p.is_file() and not p.is_symlink()}


def _negatives(observed, stock, bundle, out, pin, stock_pin):
    """Two tampered copies that only a semantic grade can reject."""
    swap = out / 'negative-swap'
    shutil.copytree(bundle, swap, symlinks=True)
    odt = (swap / 'part-01' / 'report.odt').read_bytes()
    (swap / 'part-02' / 'report.odt').write_bytes(odt)
    result_path = swap / 'part-02' / 'result.json'
    result = _json(result_path.read_bytes(), 'result.json')
    result['odtSha256'] = sha256(odt).hexdigest()
    result_bytes = (json.dumps(result, sort_keys=True) + '\n').encode('utf-8')
    result_path.write_bytes(result_bytes)
    index_path = swap / 'index.json'
    index = _json(index_path.read_bytes(), 'index.json')
    index['reports'][2]['files'].update({'report.odt': result['odtSha256'],
                                         'result.json': sha256(result_bytes).hexdigest()})
    index_path.write_bytes((json.dumps(index, sort_keys=True) + '\n').encode('utf-8'))
    remove = out / 'negative-remove'
    shutil.copytree(bundle, remove, symlinks=True)
    (remove / 'part-03' / 'report.odt').unlink()
    return {name: not grade_bundle(observed, stock, path, pin=pin, stock_pin=stock_pin)['valid']
            for name, path in (('swappedPartitionOdtRejected', swap), ('removedOutputRejected', remove))}


def run_exam(observed: Path, pin: str, out: Path) -> dict:
    started = time.monotonic()
    # Verify the trusted pin and the fixed case before creating output or spawning anything.
    raw, observation = _pinned(Path(observed), pin, 'Observation')
    _bins(_check_observed(observation))
    out = Path(out).absolute()
    _require(out.parent.resolve(strict=True) == out.parent, 'Expected a canonical output parent')
    out.mkdir(mode=0o700)
    errors, score = [], dict(observedSha256=pin)
    observed_copy, stock_path, bundle = out / 'observed.json', out / 'stock.json', out / 'bundle'
    try:
        _write_new(observed_copy, raw)
        sys.path.insert(0, str(HERE))
        from catalog_bundle_fixture import build_stock  # Input only; never used for expected truth.
        stock_raw = (json.dumps(build_stock(observation), indent=2) + '\n').encode('utf-8')
        _write_new(stock_path, stock_raw)
        stock_pin = score['stockSha256'] = sha256(stock_raw).hexdigest()
        code, seconds = _invoke_bundle(observed_copy, stock_path, bundle, pin, stock_pin, out, 'bundle.log', 900)
        score.update(bundleExitCode=code, bundleSeconds=seconds)
        if code:
            errors.append(f'Bundle CLI exited {code}')
        grade = grade_bundle(observed_copy, stock_path, bundle, pin=pin, stock_pin=stock_pin)
        score['grade'] = grade
        errors.extend('grade: ' + e for e in grade['errors'])
        if grade['valid']:
            negatives = _negatives(observed_copy, stock_path, bundle, out, pin, stock_pin)
            score['negatives'] = negatives
            errors.extend(f'Negative copy accepted: {k}' for k, v in negatives.items() if not v)
            before = _snapshot(bundle)
            again, again_seconds = _invoke_bundle(observed_copy, stock_path, bundle, pin, stock_pin, out,
                                                  'overwrite.log', 120)
            refused = bool(again) and _snapshot(bundle) == before
            score.update(overwriteExitCode=again, overwriteSeconds=again_seconds, overwriteRefused=refused,
                         bundleFiles=before)
            if not refused:
                errors.append('Bundle CLI did not refuse an existing output unchanged')
    except (OSError, ValueError, KeyError, TypeError, ImportError, subprocess.SubprocessError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    if _read(Path(observed), JSON_LIMIT) != raw:
        errors.append('Source observation changed during the exam')
    score.update(valid=not errors, errors=errors, elapsedSeconds=round(time.monotonic() - started, 3))
    _write_new(out / 'score.json', (json.dumps(score, indent=2) + '\n').encode('utf-8'))
    return score


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('observed', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--pin', required=True)
    args = parser.parse_args()
    os.umask(0o077)

    def terminate(number, _frame):
        raise SystemExit(128 + number)  # Unwind through _invoke_bundle so its group is stopped.

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        score = run_exam(args.observed, args.pin, args.output)
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_DFL if previous is None else previous)
    print(json.dumps(score))
    return 0 if score['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
