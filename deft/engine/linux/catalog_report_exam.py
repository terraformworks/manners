"""Independent exam for the synthetic stock reconciliation report. CU lead, 13 Dec 2026.

The truth below belongs to this exam only. It never imports catalog_reconcile or catalog_report.
Fixed case: exactly 100 browser rows (seeds 300..201, unique codes and code@revision keys).
CLI: python3 -B linux/catalog_report_exam.py OBSERVED OUT --pin HEX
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
JSON_LIMIT = 4 << 20
ODT_LIMIT = 32 << 20
SAFE_INT = (1 << 53) - 1
GRACE_SECONDS = 2.0
ODT_MIME = b'application/vnd.oasis.opendocument.text'
NS = dict(office='urn:oasis:names:tc:opendocument:xmlns:office:1.0',
          text='urn:oasis:names:tc:opendocument:xmlns:text:1.0',
          xlink='http://www.w3.org/1999/xlink',
          script='urn:oasis:names:tc:opendocument:xmlns:script:1.0',
          manifest='urn:oasis:names:tc:opendocument:xmlns:manifest:1.0')
T = {f'office:{local}': '{%s}%s' % (NS['office'], local)
     for local in ('document-content', 'body', 'text', 'scripts', 'event-listeners')}
T.update({f'text:{local}': '{%s}%s' % (NS['text'], local)
          for local in ('p', 'h', 'span', 's', 'tab', 'line-break', 'soft-page-break', 'bookmark',
                        'bookmark-start', 'bookmark-end', 'sequence-decls', 'a')})
# Body children that carry no reportable text. Anything else unknown is rejected.
QUIET_BODY = {T['text:sequence-decls'], '{%s}forms' % NS['office'],
              '{%s}variable-decls' % NS['text'], '{%s}user-field-decls' % NS['text'],
              T['text:soft-page-break']}
INLINE_EMPTY = {T['text:soft-page-break'], T['text:bookmark'], T['text:bookmark-start'], T['text:bookmark-end']}
REPORT_FILES = ('report.odt', 'reconciliation.json', 'reopen.txt', 'result.json')


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _text(value, limit=256):
    return type(value) is str and 0 < len(value) <= limit and value.isprintable() and bool(value.strip())


def _count(value):
    return type(value) is int and 0 <= value <= SAFE_INT


def _same(a, b):
    """Typed equality: True never equals 1, 1.0 never equals 1."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return a == b


def _read(path, limit, dir_fd=None):
    """Read a regular, non-symlink file of at most limit bytes without following links."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0)
    fd = os.open(path, flags, dir_fd=dir_fd)
    try:
        info = os.fstat(fd)
        _require(stat.S_ISREG(info.st_mode), f'{path} is not a regular file')
        _require(info.st_size <= limit, f'{path} is too large')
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
        names = [k for k, _ in pairs]
        _require(len(set(names)) == len(names), f'{label}: duplicate JSON member')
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


def build_stock(observed):
    """Return the fixed synthetic stock register for the known 100-row observation."""
    _require(type(observed) is dict and type(observed.get('rows')) is list, 'Observation needs rows')
    rows = observed['rows']
    _require(type(observed.get('count')) is int and observed['count'] == 100 == len(rows), 'Expected exactly 100 rows')
    codes, keys = set(), set()
    for index, row in enumerate(rows):
        _require(type(row) is dict, 'Row must be an object')
        _require(type(row.get('seed')) is int and row['seed'] == 300 - index, 'Seeds must run 300..201')
        _require(all(_text(row.get(f)) for f in ('code', 'revision', 'title')), 'Invalid row text')
        _require(_count(row.get('quantity')), 'Invalid row quantity')
        codes.add(row['code'])
        keys.add((row['code'], row['revision']))
    _require(len(codes) == 100 == len(keys), 'Codes and code@revision keys must be unique')
    stock = []
    for index, row in enumerate(rows):
        item = dict(sourceKey=f'S{index + 1:03d}', code=row['code'], revision=row['revision'],
                    quantity=row['quantity'])
        if index == 0:
            item['quantity'] += 7
        elif index == 1:
            continue
        elif index == 2:
            item['revision'] = 'STALE-' + row['revision']
        stock.append(item)
        if index == 3:
            stock.append(dict(item, sourceKey='S004-DUP', quantity=row['quantity'] + 1))
    stock.append(dict(sourceKey='S999', code='EXTRA-ONLY', revision='R00', quantity=11))
    random.Random(13).shuffle(stock)
    return dict(version=1, source='Synthetic stock register', rows=stock)


def _truth(observed, pin, stock_pin):
    """Independent expected reconciliation for the fixed case, from known mutations only."""
    rows = observed['rows']
    stock = {item['sourceKey']: item for item in build_stock(observed)['rows']}
    special = {0: ('quantity', ['S001'], rows[0]['quantity'] + 7),
               1: ('missing', [], None),
               2: ('wrong_revision', ['S003'], None),
               3: ('ambiguous', ['S004', 'S004-DUP'], None)}
    secondary = {key: dict(item, primaryRefs=[], used=False) for key, item in stock.items()}
    primary, matched, exceptions = [], [], []
    for index, row in enumerate(rows):
        ref = f'P{index + 1:03d}'
        status, refs, quantity = special.get(index, ('matched', [f'S{index + 1:03d}'], row['quantity']))
        for key in refs:
            secondary[key]['primaryRefs'].append(ref)
            if status in ('matched', 'quantity'):
                secondary[key]['used'] = True
        (matched if status == 'matched' else exceptions).append(ref)
        primary.append(dict(primaryRef=ref, seed=row['seed'], code=row['code'], revision=row['revision'],
                            title=row['title'], primaryQuantity=row['quantity'], status=status,
                            secondaryRefs=refs, secondaryQuantity=quantity,
                            delta=None if quantity is None else quantity - row['quantity']))
    ordered = [secondary[key] for key in sorted(secondary)]
    unused = [item['sourceKey'] for item in ordered if not item['used']]
    _require(len(matched) == 96 and unused == ['S003', 'S004', 'S004-DUP', 'S999'], 'Exam truth drifted')
    return dict(sourceHashes=dict(primary=pin, secondary=stock_pin), matched=matched, exceptions=exceptions,
                rows=primary, secondary=ordered, unusedSecondary=unused,
                totals=dict(primaryRows=100, secondaryRows=len(ordered), matched=96, exceptions=4,
                            unusedSecondary=4, primaryQuantity=sum(r['quantity'] for r in rows),
                            secondaryQuantity=sum(item['quantity'] for item in ordered)))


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
    by_ref = {row['primaryRef']: row for row in truth['rows']}
    by_key = {item['sourceKey']: item for item in truth['secondary']}
    return ['Synthetic stock register reconciliation',
            f"Browser rows: {t['primaryRows']} | Stock rows: {t['secondaryRows']} | Matched: {t['matched']} | "
            f"Exceptions: {t['exceptions']} | Unused stock rows: {t['unusedSecondary']}",
            f"Quantity totals (all rows): browser={t['primaryQuantity']} | stock={t['secondaryQuantity']}",
            f"Browser SHA-256: {h['primary']}", f"Stock SHA-256: {h['secondary']}",
            'Exceptions', *([primary(by_ref[r]) for r in truth['exceptions']] or ['None']),
            'Unused stock rows', *([secondary(by_key[k]) for k in truth['unusedSecondary']] or ['None']),
            'Key-by-key reconciliation', *map(primary, truth['rows']),
            'Stock row accountability', *map(secondary, truth['secondary'])]


def _parse_xml(raw, label):
    _require(b'<!DOCTYPE' not in raw and b'<!ENTITY' not in raw, f'{label}: DTDs are not allowed')
    try:
        return ET.fromstring(raw)
    except ET.ParseError as error:
        raise ValueError(f'{label}: malformed XML') from error


def _inline(element, out):
    if element.text:
        out.append(element.text)
    for child in element:
        if child.tag == T['text:span']:
            _inline(child, out)
        elif child.tag == T['text:s']:
            count = child.get('{%s}c' % NS['text'], '1')
            _require(count.isdigit() and 0 < int(count) <= 1000, 'Invalid text:s count')
            out.append(' ' * int(count))
        elif child.tag == T['text:tab']:
            out.append('\t')
        elif child.tag == T['text:line-break']:
            out.append('\n')
        else:
            _require(child.tag in INLINE_EMPTY and not len(child) and not child.text,
                     f'Unsupported inline element {child.tag}')
        if child.tail:
            out.append(child.tail)


def odt_paragraphs(raw):
    """Read top-level Writer paragraphs from ODT bytes. Rejects macros, links and unsafe members."""
    try:
        parsed = _odt_members(raw)
    except (zipfile.BadZipFile, zlib.error, RuntimeError, EOFError, NotImplementedError, KeyError, OSError) as error:
        raise ValueError(f'ODT archive is unreadable: {type(error).__name__}') from error
    return _odt_text(parsed)


def _odt_members(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        _require(0 < len(infos) <= 64, 'Unexpected ODT member count')
        _require(infos[0].filename == 'mimetype' and infos[0].compress_type == zipfile.ZIP_STORED,
                 'ODT mimetype must be the first stored member')
        _require(sum(i.file_size for i in infos) <= ODT_LIMIT, 'ODT expands too far')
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
            if name.endswith('.xml') or name.endswith('.rdf'):
                parsed[name] = _parse_xml(archive.read(name), name)
        _require('content.xml' in parsed and 'META-INF/manifest.xml' in parsed, 'Incomplete ODT')
    return parsed


def _odt_text(parsed):
    for name, root in parsed.items():
        for element in root.iter():
            _require(not element.tag.startswith('{%s}' % NS['script']) and
                     element.tag != T['office:event-listeners'] and
                     not (element.tag == T['office:scripts'] and len(element)),
                     f'{name}: scripts or event listeners are not allowed')
            _require(element.tag != T['text:a'] and '{%s}href' % NS['xlink'] not in element.attrib,
                     f'{name}: links and external references are not allowed')
    root = parsed['content.xml']
    _require(root.tag == T['office:document-content'], 'Unexpected ODT root')
    body = root.find(T['office:body'])
    text = body.find(T['office:text']) if body is not None else None
    _require(text is not None, 'ODT has no office:text body')
    paragraphs = []
    for child in text:
        if child.tag in (T['text:p'], T['text:h']):
            buffer = []
            _inline(child, buffer)
            paragraphs.append(''.join(buffer))
        else:
            _require(child.tag in QUIET_BODY, f'Unsupported ODT body element {child.tag}')
    return paragraphs


def grade_report(observed, stock, report_dir, *, pin, stock_pin):
    """Read-only grade of one report directory against the exam's own truth. Never raises for bad input."""
    errors, facts = [], {}

    def check(condition, message):
        if not condition:
            errors.append(message)
        return condition

    directory = None
    try:
        _, observation = _pinned(observed, pin, 'Observation')
        _, register = _pinned(stock, stock_pin, 'Stock')
        check(_same(register, build_stock(observation)), 'Stock register differs from the fixed exam case')
        truth = _truth(observation, pin, stock_pin)
        expected = _paragraphs(truth)
        directory = os.open(report_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0))
        raw = {}
        for name in REPORT_FILES:
            try:
                raw[name] = _read(name, ODT_LIMIT if name == 'report.odt' else JSON_LIMIT, dir_fd=directory)
            except (OSError, ValueError) as error:
                errors.append(f'{name}: {error}')
        facts['sha256'] = {name: sha256(data).hexdigest() for name, data in raw.items()}
        if 'reconciliation.json' in raw:
            try:
                check(_same(_json(raw['reconciliation.json'], 'reconciliation.json'), truth),
                      'reconciliation.json differs from the independent truth')
            except ValueError as error:
                errors.append(str(error))
        if 'report.odt' in raw:
            try:
                found = odt_paragraphs(raw['report.odt'])
                facts['odtParagraphs'] = len(found)
                check(found == expected, 'ODT paragraphs differ from the independent truth')
            except ValueError as error:
                errors.append(f'report.odt: {error}')
        if 'reopen.txt' in raw:
            try:
                check(raw['reopen.txt'].decode('utf-8').splitlines() == expected,
                      'reopen.txt differs from the independent truth')
            except UnicodeDecodeError:
                errors.append('reopen.txt is not UTF-8')
        if 'result.json' in raw:
            try:
                result = _json(raw['result.json'], 'result.json')
                check(type(result) is dict, 'result.json must be an object')
                result = result if type(result) is dict else {}
                check(result.get('status') == 'verified', 'Writer did not report a verified result')
                check(_same(result.get('paragraphs'), len(expected)),
                      'Writer paragraph count differs from the independently expected length')
                check(_same(result.get('totals'), truth['totals']),
                      'Writer totals differ from the independent reconciliation')
                check(_same(result.get('sourceHashes'), dict(primary=pin, secondary=stock_pin)),
                      'result.json source hashes differ from the trusted pins')
                for key, name in (('odtSha256', 'report.odt'), ('reconciliationSha256', 'reconciliation.json'),
                                  ('reopenSha256', 'reopen.txt')):
                    check(name in raw and result.get(key) == facts['sha256'][name], f'result.json {key} mismatch')
                times = {k: result.get(k) for k in ('elapsedSeconds', 'convertSeconds', 'reopenSeconds')}
                if check(all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for v in times.values()),
                         'result.json timings must be finite nonnegative numbers'):
                    check(times['elapsedSeconds'] + 1e-6 >= times['convertSeconds'] + times['reopenSeconds'],
                          'elapsedSeconds is shorter than its measured phases')
                    facts['timings'] = times
                for forbidden in ('speedRatio', 'humanRatio', 'speedup', 'humanSeconds', 'costUsd'):
                    check(forbidden not in result, f'result.json carries unmeasured {forbidden}')
            except ValueError as error:
                errors.append(str(error))
        facts.update(matched=96, exceptions=truth['exceptions'], unusedSecondary=truth['unusedSecondary'])
    except (OSError, ValueError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    finally:
        if directory is not None:
            os.close(directory)
    return dict(valid=not errors, errors=errors, **facts)


def _write_new(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _invoke_report(observed, stock, target, pin, stock_pin, out, log_name, timeout):
    command = [sys.executable, '-B', str(HERE / 'catalog_report.py'), str(observed), str(stock), str(target),
               '--pin', pin, '--stock-pin', stock_pin]
    home = out / 'exam-home'
    home.mkdir(mode=0o700, exist_ok=True)
    env = dict(PATH='/usr/local/bin:/usr/bin:/bin', LANG='C.UTF-8', HOME=str(home), TMPDIR=str(home))
    # Reserve a short grace period inside the supplied budget so the report can
    # unwind its own private Office group on SIGTERM before any SIGKILL.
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


def _stop_group(child, grace):
    """SIGTERM the report's private session, wait briefly, SIGKILL only if it stays, then reap."""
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


def _swap_pin(raw, pin):
    """Copy an ODT, replacing the browser hash text, keeping a valid stored-mimetype archive."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw)) as source, zipfile.ZipFile(out, 'w') as target:
        for info in source.infolist():
            data = source.read(info)
            if info.filename == 'content.xml':
                _require(data.count(pin.encode()) == 1, 'Cannot locate the browser hash in content.xml')
                data = data.replace(pin.encode(), b'0' * 64)
            target.writestr(zipfile.ZipInfo(info.filename, info.date_time), data, compress_type=info.compress_type)
    return out.getvalue()


def run_exam(observed: Path, pin: str, out: Path) -> dict:
    started = time.monotonic()
    # Verify the trusted pin and the fixed case before creating output or spawning anything.
    raw, observation = _pinned(Path(observed), pin, 'Observation')
    stock = build_stock(observation)
    out = Path(out).absolute()
    _require(out.parent.resolve(strict=True) == out.parent, 'Expected a canonical output parent')
    out.mkdir(mode=0o700)
    errors = []
    observed_copy, stock_path, report = out / 'observed.json', out / 'stock.json', out / 'report'
    _write_new(observed_copy, raw)
    stock_raw = (json.dumps(stock, indent=2) + '\n').encode('utf-8')
    _write_new(stock_path, stock_raw)
    stock_pin = sha256(stock_raw).hexdigest()
    score = dict(observedSha256=pin, stockSha256=stock_pin)
    try:
        code, seconds = _invoke_report(observed_copy, stock_path, report, pin, stock_pin, out, 'report.log', 300)
        score.update(reportExitCode=code, reportSeconds=seconds)
        if code:
            errors.append(f'Report CLI exited {code}')
        grade = grade_report(observed_copy, stock_path, report, pin=pin, stock_pin=stock_pin)
        score['grade'] = grade
        errors.extend('grade: ' + e for e in grade['errors'])
        if grade['valid']:
            snapshot = {name: _read(report / name, ODT_LIMIT) for name in REPORT_FILES}
            negative = out / 'negative'
            negative.mkdir(mode=0o700)
            result = _json(snapshot['result.json'], 'result.json')
            swapped = _swap_pin(snapshot['report.odt'], pin)
            result['odtSha256'] = sha256(swapped).hexdigest()
            for name, data in dict(snapshot, **{'report.odt': swapped,
                                                'result.json': json.dumps(result).encode()}).items():
                _write_new(negative / name, data)
            refused = grade_report(observed_copy, stock_path, negative, pin=pin, stock_pin=stock_pin)
            score['negativeSwappedOdtRejected'] = not refused['valid']
            if refused['valid']:
                errors.append('A copied ODT with a swapped browser hash was accepted')
            again, again_seconds = _invoke_report(observed_copy, stock_path, report, pin, stock_pin, out,
                                                  'overwrite.log', 120)
            after = {name: _read(report / name, ODT_LIMIT) for name in REPORT_FILES}
            score.update(overwriteExitCode=again, overwriteSeconds=again_seconds,
                         overwriteRefused=bool(again) and after == snapshot)
            if not score['overwriteRefused']:
                errors.append('Report CLI did not refuse an existing output')
    except (OSError, ValueError, subprocess.SubprocessError) as error:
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
        # Unwind through _invoke_report so the report's private group is stopped and reaped.
        raise SystemExit(128 + number)

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        score = run_exam(args.observed, args.pin, args.output)
    finally:
        # A handler installed outside Python reads back as None; restore the default then.
        signal.signal(signal.SIGTERM, signal.SIG_DFL if previous is None else previous)
    print(json.dumps(score))
    return 0 if score['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
