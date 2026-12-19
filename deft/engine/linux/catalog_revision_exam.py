"""Independent exam for the one-row S001 stock revision of the six-report bundle. CU lead, 13 Dec 2026.

The grader never imports the revision plan or producer, the bundle, report or reconcile libraries,
or earlier graders. It rebuilds the partition policy, the old fixed stock, the single correction
and every expected reconciliation itself, then compares the incremental bundle with that truth
and with a fresh six-report build on the same revised inputs.
CLI: python3 -B linux/catalog_revision_exam.py BASELINE OUT --pin P --old-stock-pin O --index-pin I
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
REPORT_FILES = ('reconciliation.json', 'reopen.txt', 'report.odt', 'result.json')
INPUT_FILES = sorted(f'{n}-{kind}.json' for n in NAMES[1:] for kind in ('observed', 'stock'))
BUNDLE_LISTING = sorted(['index.json', 'full-reconciliation.json', 'inputs'] + NAMES)
ENTRY_FIELDS = {'name', 'path', 'primaryRefs', 'secondaryRefs', 'sourceHashes', 'status', 'files'}
FORBIDDEN = ('speedRatio', 'humanRatio', 'speedup', 'humanSeconds', 'costUsd')
CORRECTED = 'S001'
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


def _seconds(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def _same(a, b):
    """Typed equality: True never equals 1 and 1.0 never equals 1."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return a == b


def _open_file(path, dir_fd=None):
    """Open a regular, non-symlink file; return (fd, stat)."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0), dir_fd=dir_fd)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode):
        os.close(fd)
        raise ValueError(f'{path} is not a regular file')
    return fd, info


def _read(path, limit, dir_fd=None, with_stat=False):
    fd, info = _open_file(path, dir_fd)
    try:
        _require(info.st_size <= limit, f'{path} is too large')
        chunks, total = [], 0
        while chunk := os.read(fd, min(1 << 20, limit + 1 - total)):
            chunks.append(chunk)
            total += len(chunk)
            _require(total <= limit, f'{path} is too large')
        data = b''.join(chunks)
        return (data, info) if with_stat else data
    finally:
        os.close(fd)


def _open_dir(path, dir_fd=None):
    return os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), dir_fd=dir_fd)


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


def _check_pin(pin, label):
    _require(type(pin) is str and HEX64.fullmatch(pin) is not None, f'{label} pin must be 64 lowercase hex')


def _pinned(path, pin, label):
    _check_pin(pin, label)
    raw = _read(path, JSON_LIMIT)
    _require(sha256(raw).hexdigest() == pin, f'{label} does not match its pin')
    return raw, _json(raw, label)


# Independent truth: partition policy, the old fixed stock, the correction and plain reconciliation.

def _rows(observed):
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


def _old_stock(rows, bins):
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


def _corrected(old_stock, rows):
    """Correct only S001 to the quantity of its unique exact browser row. Order is preserved."""
    target = [r for r in old_stock['rows'] if r['sourceKey'] == CORRECTED]
    _require(len(target) == 1, 'Expected exactly one S001 stock row')
    item = target[0]
    browser = [r for r in rows if (r['code'], r['revision']) == (item['code'], item['revision'])]
    _require(len(browser) == 1 and browser[0]['quantity'] != item['quantity'], 'S001 correction does not resolve')
    stock = dict(old_stock, rows=[dict(r, quantity=browser[0]['quantity']) if r['sourceKey'] == CORRECTED else dict(r)
                                  for r in old_stock['rows']])
    return stock, dict(sourceKey=CORRECTED, code=item['code'], revision=item['revision'],
                       before=item['quantity'], after=browser[0]['quantity'])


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


def _owner(rows, bins):
    owner = {rows[i]['code']: p for p, members in enumerate(bins) for i in members}
    return lambda code: owner.get(code, sha256(code.encode('utf-8')).digest()[0] % PARTS)


def _totals(truth):
    t = truth['totals']
    return t['matched'], t['exceptions'], t['unusedSecondary'], t['secondaryRows']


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


# Grading.

def _report_files(bundle_fd, name, errors, label):
    """Read the four artifacts of one report directory; return {file: (bytes, stat)}."""
    found = {}
    try:
        fd = _open_dir(name, bundle_fd)
    except OSError as error:
        errors.append(f'{label}/{name}: {error}')
        return found
    try:
        listing = sorted(os.listdir(fd))
        if listing != sorted(REPORT_FILES):
            errors.append(f'{label}/{name}: expected exactly {sorted(REPORT_FILES)}, found {listing}')
        for file in REPORT_FILES:
            try:
                found[file] = _read(file, ODT_LIMIT, dir_fd=fd, with_stat=True)
                if found[file][1].st_nlink != 1:
                    errors.append(f'{label}/{name}/{file} is hard-linked (nlink {found[file][1].st_nlink})')
            except (OSError, ValueError) as error:
                errors.append(f'{label}/{name}/{file}: {error}')
    finally:
        os.close(fd)
    return found


def _check_report(found, truth, label, errors):
    raw = {file: data for file, (data, _) in found.items()}
    hashes = {file: sha256(data).hexdigest() for file, data in raw.items()}
    expected = _paragraphs(truth)
    checks = (('reconciliation.json', lambda d: _same(_json(d, 'reconciliation.json'), truth), 'reconciliation differs'),
              ('report.odt', lambda d: odt_paragraphs(d) == expected, 'ODT paragraphs differ'),
              ('reopen.txt', lambda d: d.decode('utf-8').splitlines() == expected, 'reopen.txt differs'))
    for file, check, message in checks:
        if file in raw:
            try:
                if not check(raw[file]):
                    errors.append(f'{label}: {message} from the independent truth')
            except (ValueError, UnicodeDecodeError) as error:
                errors.append(f'{label}/{file}: {error}')
    if 'result.json' in raw:
        try:
            result = _json(raw['result.json'], 'result.json')
            _require(type(result) is dict and result.get('status') == 'verified',
                     'Writer did not report verified output')
            _require(_same(result.get('totals'), truth['totals']), 'Writer totals disagree with the expected rows')
            _require(_same(result.get('paragraphs'), len(expected)), 'Writer paragraph count differs from truth')
            _require(_same(result.get('sourceHashes'), truth['sourceHashes']), 'result.json source hashes differ')
            for key, file in (('odtSha256', 'report.odt'), ('reconciliationSha256', 'reconciliation.json'),
                              ('reopenSha256', 'reopen.txt')):
                _require(result.get(key) == hashes.get(file), f'result.json {key} mismatch')
            times = [result.get(k) for k in ('elapsedSeconds', 'convertSeconds', 'reopenSeconds')]
            _require(all(map(_seconds, times)) and times[0] + 1e-6 >= times[1] + times[2],
                     'result.json timings are invalid')
            _require(not any(k in result for k in FORBIDDEN), 'result.json carries ratios or costs')
        except ValueError as error:
            errors.append(f'{label}: {error}')
    return hashes


def _old_baseline(baseline, pin, old_stock_pin, index_pin):
    """Verify the three baseline pins and all 24 indexed artifact digests. Raises ValueError."""
    _, observation = _pinned(baseline / 'observed.json', pin, 'Observation')
    _, old_stock = _pinned(baseline / 'stock.json', old_stock_pin, 'Old stock')
    _, index = _pinned(baseline / 'bundle' / 'index.json', index_pin, 'Old index')
    _require(type(index) is dict and _same(index.get('version'), 1) and index.get('status') == 'complete'
             and _same(index.get('inputHashes'), dict(primary=pin, secondary=old_stock_pin))
             and type(index.get('reports')) is list
             and [r.get('name') if type(r) is dict else None for r in index['reports']] == NAMES,
             'Old index is not the complete six-report baseline for these pins')
    stats = {}
    for entry in index['reports']:
        _require(entry.get('path') == entry['name'] and entry.get('status') == 'verified'
                 and type(entry.get('files')) is dict and set(entry['files']) == set(REPORT_FILES),
                 f"Old index entry {entry['name']} is not verified")
        for file in REPORT_FILES:
            data, info = _read(baseline / 'bundle' / entry['name'] / file, ODT_LIMIT, with_stat=True)
            _require(sha256(data).hexdigest() == entry['files'][file],
                     f"Baseline {entry['name']}/{file} differs from the pinned index")
            stats[(entry['name'], file)] = (info.st_dev, info.st_ino)
    return observation, old_stock, index, stats


def _grade_bundle(path, label, rows, bins, owner, register, stock_pin, pin, full, errors, *, extra=()):
    """Grade one revised bundle (incremental or fresh). Returns per-report facts."""
    facts = dict(files={}, stats={}, inputs={}, reports={})
    bundle_fd = _open_dir(path)
    try:
        listing = sorted(os.listdir(bundle_fd))
        if listing != sorted(BUNDLE_LISTING + list(extra)):
            errors.append(f'{label}: outputs differ from {sorted(BUNDLE_LISTING + list(extra))}: {listing}')
        try:
            if not _same(_json(_read('full-reconciliation.json', JSON_LIMIT, dir_fd=bundle_fd), 'full'), full):
                errors.append(f'{label}: full-reconciliation.json differs from the independent truth')
        except (OSError, ValueError) as error:
            errors.append(f'{label}/full-reconciliation.json: {error}')
        specs = [dict(name='full', primaryRefs=[f'P{i:03d}' for i in range(1, 301)],
                      secondaryRefs=[e['sourceKey'] for e in full['secondary']],
                      sourceHashes=dict(primary=pin, secondary=stock_pin), truth=full)]
        inputs_fd = _open_dir('inputs', bundle_fd)
        try:
            if sorted(os.listdir(inputs_fd)) != INPUT_FILES:
                errors.append(f'{label}: inputs/ must hold exactly {INPUT_FILES}')
            for p, members in enumerate(bins):
                name = NAMES[p + 1]
                local_rows = [rows[i] for i in members]
                local_stock = [r for r in register['rows'] if owner(r['code']) == p]
                raw_obs = _read(f'{name}-observed.json', JSON_LIMIT, dir_fd=inputs_fd)
                raw_stock = _read(f'{name}-stock.json', JSON_LIMIT, dir_fd=inputs_fd)
                facts['inputs'][name] = (raw_obs, raw_stock)
                part_obs, part_stock = _json(raw_obs, name), _json(raw_stock, name)
                _require(type(part_obs) is dict and _same(part_obs.get('count'), SIZE)
                         and _same(part_obs.get('rows'), local_rows), f'{label}/{name}: observed subset differs')
                _require(type(part_stock) is dict and set(part_stock) == {'version', 'source', 'rows'}
                         and _same(part_stock['version'], 1) and part_stock['source'] == register['source']
                         and type(part_stock['rows']) is list
                         and _same(sorted(part_stock['rows'], key=lambda r: str(r.get('sourceKey'))),
                                   sorted(local_stock, key=lambda r: r['sourceKey'])),
                         f'{label}/{name}: stock subset differs')
                hashes = dict(primary=sha256(raw_obs).hexdigest(), secondary=sha256(raw_stock).hexdigest())
                truth = _reconcile(local_rows, local_stock, hashes['primary'], hashes['secondary'])
                for local, index in zip(truth['rows'], members):
                    _require(local['status'] == full['rows'][index]['status'], f'{name}: local status drifted')
                specs.append(dict(name=name, primaryRefs=[f'P{i + 1:03d}' for i in members],
                                  secondaryRefs=[e['sourceKey'] for e in truth['secondary']],
                                  sourceHashes=hashes, truth=truth))
        finally:
            os.close(inputs_fd)
        raw_index = _read('index.json', JSON_LIMIT, dir_fd=bundle_fd)
        facts['indexSha256'] = sha256(raw_index).hexdigest()
        index = _json(raw_index, f'{label}/index.json')
        _require(type(index) is dict, f'{label}: index.json must be an object')
        if not (_same(index.get('version'), 1) and index.get('status') == 'complete' and _same(index.get('errors'), [])):
            errors.append(f'{label}: index.json is not complete without errors')
        if not _same(index.get('inputHashes'), dict(primary=pin, secondary=stock_pin)):
            errors.append(f'{label}: index.json inputHashes differ from the trusted pins')
        if not _same(index.get('totals'), full['totals']):
            errors.append(f'{label}: index.json totals differ from the revised truth')
        if not _seconds(index.get('elapsedSeconds')) or any(k in index for k in FORBIDDEN):
            errors.append(f'{label}: index.json elapsedSeconds is invalid or carries ratios')
        facts['elapsedSeconds'] = index.get('elapsedSeconds')
        reports = index.get('reports') if type(index.get('reports')) is list else []
        if [r.get('name') if type(r) is dict else None for r in reports] != NAMES:
            errors.append(f'{label}: index.json must list exactly {NAMES} in order')
        by_name = {r.get('name'): r for r in reports if type(r) is dict}
        covered = []
        for spec in specs:
            name, entry = spec['name'], by_name.get(spec['name'])
            if entry is None:
                errors.append(f'{label}/{name}: missing index entry')
            else:
                if set(entry) != ENTRY_FIELDS or entry.get('path') != name or entry.get('status') != 'verified':
                    errors.append(f'{label}/{name}: index entry is not a verified {sorted(ENTRY_FIELDS)} record')
                for key in ('primaryRefs', 'secondaryRefs', 'sourceHashes'):
                    if not _same(entry.get(key), spec[key]):
                        errors.append(f'{label}/{name}: index {key} differ from the independent lineage')
                if name != 'full' and type(entry.get('primaryRefs')) is list:
                    covered += entry['primaryRefs']
            found = _report_files(bundle_fd, name, errors, label)
            hashes = _check_report(found, spec['truth'], f'{label}/{name}', errors)
            if entry is not None and not _same(entry.get('files'), hashes):
                errors.append(f'{label}/{name}: index file hashes differ from actual bytes')
            facts['files'][name] = hashes
            facts['stats'][name] = {file: (info.st_dev, info.st_ino) for file, (_, info) in found.items()}
            facts['reports'][name] = spec
        if sorted(map(str, covered)) != [f'P{i:03d}' for i in range(1, 301)]:
            errors.append(f'{label}: partition primaryRefs do not cover P001..P300 exactly once')
    finally:
        os.close(bundle_fd)
    return facts


def grade_revision(baseline, new_stock, incremental, fresh, *, pin, old_stock_pin, index_pin, stock_pin):
    """Read-only grade of an incremental revision against independent truth and a fresh build."""
    errors, facts = [], {}
    try:
        baseline = Path(baseline)
        observation, old_stock, old_index, old_stats = _old_baseline(baseline, pin, old_stock_pin, index_pin)
        _, register = _pinned(Path(new_stock), stock_pin, 'New stock')
        rows = _rows(observation)
        bins = _bins(rows)
        owner = _owner(rows, bins)
        _require(_same(old_stock, _old_stock(rows, bins)), 'Old stock differs from the fixed 305-row case')
        expected_stock, correction = _corrected(old_stock, rows)
        _require(type(register) is dict and set(register) == {'version', 'source', 'rows'}
                 and _same(register['version'], 1) and register['source'] == old_stock['source']
                 and type(register['rows']) is list
                 and _same(sorted(register['rows'], key=lambda r: str(r.get('sourceKey') if type(r) is dict else '')),
                           sorted(expected_stock['rows'], key=lambda r: r['sourceKey'])),
                 'New stock must differ from the old stock only by the S001 correction')
        old_full = _reconcile(rows, old_stock['rows'], pin, old_stock_pin)
        full = _reconcile(rows, register['rows'], pin, stock_pin)
        _require(_same(old_index.get('totals'), old_full['totals']), 'Old index totals differ from the old truth')
        _require(_totals(old_full) == (280, 20, 20, 305) and _totals(full) == (281, 19, 20, 305)
                 and old_full['totals']['secondaryQuantity'] - full['totals']['secondaryQuantity']
                 == correction['before'] - correction['after'], 'Exam truth drifted from 280/20 -> 281/19')
        changed = [i for i, (a, b) in enumerate(zip(old_full['rows'], full['rows'])) if a['status'] != b['status']]
        _require(len(changed) == 1 and full['rows'][changed[0]]['status'] == 'matched',
                 'Expected exactly one status to change to matched')
        affected = NAMES[1 + next(p for p, members in enumerate(bins) if changed[0] in members)]
        reused = [n for n in NAMES[1:] if n != affected]
        facts.update(correction=correction, affectedPart=affected, reused=reused, totals=full['totals'])

        inc = _grade_bundle(Path(incremental), 'incremental', rows, bins, owner, register, stock_pin, pin, full,
                            errors, extra=['revision.json'])
        new = _grade_bundle(Path(fresh), 'fresh', rows, bins, owner, register, stock_pin, pin, full, errors)
        _require(_totals(inc['reports'][affected]['truth']) == (57, 3, 4, 61), 'Affected part truth drifted')
        if inc['inputs'] != new['inputs']:
            errors.append('Incremental and fresh partition inputs differ')
        old_entries = {e['name']: e for e in old_index['reports']}
        for name in reused:
            if not _same(old_entries[name].get('sourceHashes'), inc['reports'][name]['sourceHashes']):
                errors.append(f'{name}: derived pins differ from the old index, so reuse is not allowed')
            if not _same(inc['files'].get(name), old_entries[name]['files']):
                errors.append(f'{name}: reused artifacts are not byte-identical to the old index')
            for file, identity in inc['stats'].get(name, {}).items():
                if identity == old_stats.get((name, file)):
                    errors.append(f'{name}/{file}: reused artifact aliases the baseline inode')
        for name in ('full', affected):
            if _same(inc['files'].get(name), old_entries[name]['files']):
                errors.append(f'{name}: was not re-rendered')
        try:
            revision = _json(_read(Path(incremental) / 'revision.json', JSON_LIMIT), 'revision.json')
            expected = dict(version=1, status='verified',
                            inputHashes=dict(primary=pin, oldStock=old_stock_pin, newStock=stock_pin, oldIndex=index_pin),
                            correction=correction, affectedPart=affected, rerendered=['full', affected],
                            reused=reused, renderCalls=2, reuseCopies=4, indexSha256=inc.get('indexSha256'), errors=[])
            _require(type(revision) is dict, 'revision.json must be an object')
            for key, value in expected.items():
                if not _same(revision.get(key), value):
                    errors.append(f'revision.json {key} is {revision.get(key)!r}, expected {value!r}')
            if not _seconds(revision.get('elapsedSeconds')) or any(k in revision for k in FORBIDDEN):
                errors.append('revision.json elapsedSeconds is invalid or carries ratios')
            facts['incrementalSeconds'] = revision.get('elapsedSeconds')
        except (OSError, ValueError) as error:
            errors.append(f'revision.json: {error}')
        facts.update(incrementalIndexSeconds=inc.get('elapsedSeconds'), freshSeconds=new.get('elapsedSeconds'),
                     incrementalFiles=inc['files'], freshFiles=new['files'])
    except (OSError, ValueError, KeyError, TypeError, AttributeError, StopIteration) as error:
        errors.append(f'{type(error).__name__}: {error}')
    return dict(valid=not errors, errors=errors, **facts)


# Runner: private baseline copy, revised stock, incremental and fresh builds, negatives.

def _write_new(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _tree(root):
    """Hash every regular file under root; refuse symlinks and special files."""
    found = {}
    for directory, folders, files in os.walk(root, followlinks=False):
        for name in folders + files:
            path = Path(directory) / name
            info = path.lstat()
            _require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode), f'Unexpected entry {path}')
            if stat.S_ISREG(info.st_mode):
                found[str(path.relative_to(root))] = sha256(_read(path, ODT_LIMIT)).hexdigest()
    return found


def _copy_tree(source, target):
    target.mkdir(mode=0o700)
    for relative in sorted(_tree(source)):
        destination = target / relative
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        _write_new(destination, _read(source / relative, ODT_LIMIT))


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


def _invoke(script, args, out, log_name, timeout):
    home = out / 'exam-home'
    home.mkdir(mode=0o700, exist_ok=True)
    env = dict(PATH='/usr/local/bin:/usr/bin:/bin', LANG='C.UTF-8', HOME=str(home), TMPDIR=str(home))
    grace = min(GRACE_SECONDS, timeout / 2)
    begin = time.monotonic()
    with (out / log_name).open('xb') as log:
        child = subprocess.Popen([sys.executable, '-B', str(HERE / script), *map(str, args)], cwd=HERE, env=env,
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                 start_new_session=True)
        try:
            code = child.wait(timeout=timeout - grace)
        except BaseException:
            _stop_group(child, grace)
            raise
    return code, round(time.monotonic() - begin, 3)


def run_exam(baseline: Path, out: Path, *, pin, old_stock_pin, index_pin) -> dict:
    started = time.monotonic()
    baseline = Path(baseline).absolute()
    # Verify all three pins, the 24 baseline digests and the fixed case before any write or spawn.
    observation, old_stock, _, _ = _old_baseline(baseline, pin, old_stock_pin, index_pin)
    rows = _rows(observation)
    new_stock, correction = _corrected(old_stock, rows)
    # Corrupt a part the revision must reuse, never the one it re-renders.
    affected = 1 + _owner(rows, _bins(rows))(correction['code'])
    untouched = next(name for name in NAMES[1:] if name != NAMES[affected])
    original = _tree(baseline)
    out = Path(out).absolute()
    _require(out.parent.resolve(strict=True) == out.parent, 'Expected a canonical output parent')
    _require(baseline != out and baseline not in out.parents, 'Output must be outside the baseline')
    out.mkdir(mode=0o700)
    errors, score = [], dict(inputHashes=dict(primary=pin, oldStock=old_stock_pin, oldIndex=index_pin),
                             correction=correction)
    try:
        copy = out / 'baseline'
        _copy_tree(baseline, copy)
        _require(_tree(copy) == original, 'Private baseline copy differs')
        stock_raw = (json.dumps(new_stock, indent=2) + '\n').encode('utf-8')
        stock_path = out / 'new-stock.json'
        _write_new(stock_path, stock_raw)
        stock_pin = score['inputHashes']['newStock'] = sha256(stock_raw).hexdigest()
        observed, old_bundle = copy / 'observed.json', copy / 'bundle'
        pins = ['--pin', pin, '--old-stock-pin', old_stock_pin, '--index-pin', index_pin, '--stock-pin', stock_pin]

        # Stale evidence: corrupt one indexed artifact in a second private copy, keep the index pin.
        tampered = out / 'tampered-baseline'
        _copy_tree(baseline, tampered)
        victim = tampered / 'bundle' / untouched / 'reopen.txt'
        victim.write_bytes(victim.read_bytes() + b'stale\n')
        refused_out = out / 'tampered-out'
        code, seconds = _invoke('catalog_revision.py', [tampered / 'observed.json', tampered / 'stock.json',
                                                        tampered / 'bundle', stock_path, refused_out, *pins],
                                out, 'tampered.log', 120)
        score.update(tamperedPart=untouched, tamperedExitCode=code, tamperedWallSeconds=seconds,
                     staleEvidenceRefused=bool(code) and not os.path.lexists(refused_out))
        if not score['staleEvidenceRefused']:
            errors.append('Revision CLI did not refuse stale baseline evidence before output')

        incremental, fresh = out / 'incremental', out / 'fresh'
        code, seconds = _invoke('catalog_revision.py', [observed, copy / 'stock.json', old_bundle, stock_path,
                                                        incremental, *pins], out, 'incremental.log', 900)
        score.update(incrementalExitCode=code, incrementalWallSeconds=seconds)
        if code:
            errors.append(f'Revision CLI exited {code}')
        code, seconds = _invoke('catalog_bundle.py', [observed, stock_path, fresh, '--pin', pin,
                                                      '--stock-pin', stock_pin], out, 'fresh.log', 900)
        score.update(freshExitCode=code, freshWallSeconds=seconds)
        if code:
            errors.append(f'Fresh bundle CLI exited {code}')
        grade = grade_revision(copy, stock_path, incremental, fresh, pin=pin, old_stock_pin=old_stock_pin,
                               index_pin=index_pin, stock_pin=stock_pin)
        score['grade'] = grade
        errors.extend('grade: ' + e for e in grade['errors'])
        if os.path.isdir(incremental):
            before = _tree(incremental)
            code, seconds = _invoke('catalog_revision.py', [observed, copy / 'stock.json', old_bundle, stock_path,
                                                            incremental, *pins], out, 'overwrite.log', 120)
            score['overwriteRefused'] = bool(code) and _tree(incremental) == before
            if not score['overwriteRefused']:
                errors.append('Revision CLI did not refuse an existing output unchanged')
        if _tree(copy) != original:
            errors.append('The private baseline copy changed')
    except (OSError, ValueError, KeyError, TypeError, StopIteration, subprocess.SubprocessError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    try:
        if _tree(baseline) != original:
            errors.append('The source baseline changed during the exam')
    except (OSError, ValueError) as error:
        errors.append(f'Baseline recheck failed: {error}')
    score.update(valid=not errors, errors=errors, elapsedSeconds=round(time.monotonic() - started, 3))
    _write_new(out / 'score.json', (json.dumps(score, indent=2) + '\n').encode('utf-8'))
    return score


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('output', type=Path)
    for flag in ('--pin', '--old-stock-pin', '--index-pin'):
        parser.add_argument(flag, required=True)
    args = parser.parse_args()
    os.umask(0o077)

    def terminate(number, _frame):
        raise SystemExit(128 + number)  # Unwind through _invoke so the child group is stopped.

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        score = run_exam(args.baseline, args.output, pin=args.pin, old_stock_pin=args.old_stock_pin,
                         index_pin=args.index_pin)
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_DFL if previous is None else previous)
    print(json.dumps(score))
    return 0 if score['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
