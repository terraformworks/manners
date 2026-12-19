"""Independent exam for the resumable 30-letter Writer delivery. CU lead, 13 Dec 2026.

The source is a saved Chrome CLI observation, not a live Firefox session, and this exam makes no
platform or human-time claim. The grader never imports catalog_letters or catalog_letters_state.
It rebuilds the 30 records, the seven-line letter text and its content hash itself, reads the
SQLite ledger read-only by named columns, and parses each ODT with the standard library.
CLI: python3 -B linux/catalog_letters_exam.py OBSERVED OUT --pin P
"""
import argparse
from hashlib import sha256
import io
import json
import math
import os
from pathlib import Path
import re
import signal
import sqlite3
import stat
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
HEX64 = re.compile(r'[0-9a-f]{64}')
PART = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
JSON_LIMIT, ODT_LIMIT, DB_LIMIT, SAFE_INT = 8 << 20, 8 << 20, 16 << 20, (1 << 53) - 1
COUNT, GRACE_SECONDS = 30, 2.0
ENTRY_FIELDS = {'key', 'file', 'seed', 'state', 'sha256', 'contentSha256'}
LEDGER_SIDECARS = {'state.sqlite-wal', 'state.sqlite-shm', 'state.sqlite-journal'}
FORBIDDEN = ('speedRatio', 'humanRatio', 'speedup', 'humanSeconds', 'humanHours', 'costUsd')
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
    """Read one regular, non-symlink, single-link file of at most limit bytes."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0), dir_fd=dir_fd)
    try:
        info = os.fstat(fd)
        _require(stat.S_ISREG(info.st_mode) and info.st_size <= limit, f'{path} is not a bounded regular file')
        _require(info.st_nlink == 1, f'{path} is hard-linked (nlink {info.st_nlink})')
        chunks, total = [], 0
        while chunk := os.read(fd, min(1 << 20, limit + 1 - total)):
            chunks.append(chunk)
            total += len(chunk)
            _require(total <= limit, f'{path} is too large')
        return b''.join(chunks)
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


# Independent truth.

def truth(observed, pin):
    """Return the 30 expected records with their seven letter lines and content hashes."""
    _require(type(pin) is str and HEX64.fullmatch(pin) is not None, 'Pin must be 64 lowercase hex')
    raw = _read(observed, JSON_LIMIT)
    _require(sha256(raw).hexdigest() == pin, 'Observation does not match its pin')
    data = _json(raw, 'Observation')
    _require(type(data) is dict and type(data.get('rows')) is list and type(data.get('count')) is int
             and data['count'] == len(data['rows']) >= COUNT, 'Observation needs at least 30 counted rows')
    records = []
    for index, row in enumerate(data['rows'][:COUNT]):
        _require(type(row) is dict and type(row.get('seed')) is int and row['seed'] == 300 - index,
                 'The first 30 seeds must run 300..271')
        _require(type(row.get('code')) is str and PART.fullmatch(row['code']) is not None
                 and type(row.get('revision')) is str and PART.fullmatch(row['revision']) is not None,
                 'Codes and revisions must be safe file-name parts')
        _require(_text(row.get('title')) and type(row.get('quantity')) is int and 0 <= row['quantity'] <= SAFE_INT,
                 'Invalid title or quantity')
        record = dict(key=f"{row['code']}--{row['revision']}", seed=row['seed'], code=row['code'],
                      revision=row['revision'], title=row['title'], quantity=row['quantity'])
        lines = ['Synthetic stock note', f"Item: {record['code']}", f"Revision: {record['revision']}",
                 f"Description: {record['title']}", f"Quantity: {record['quantity']} units",
                 f"Source seed: {record['seed']}", f'Source SHA-256: {pin}']
        records.append(dict(record=record, lines=lines,
                            content=sha256(('\n'.join(lines) + '\n').encode('utf-8')).hexdigest()))
    _require(len({r['record']['key'] for r in records}) == COUNT, 'The first 30 keys must be unique')
    return raw, records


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
        _require(0 < len(infos) <= 64 and sum(i.file_size for i in infos) <= 4 * ODT_LIMIT, 'Unexpected ODT size')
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


# Ledger and delivery inspection.

def _ledger(path, pin):
    """Read meta and letters read-only by named columns. Returns ordered letter rows."""
    _read(path, DB_LIMIT)  # Regular, single-link, bounded before SQLite opens it.
    try:
        db = sqlite3.connect(Path(path).absolute().as_uri() + '?mode=ro', uri=True)
    except sqlite3.Error as error:
        raise ValueError(f'Ledger cannot be opened: {error}') from error
    try:
        tables = {name for (name,) in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")}
        _require(tables == {'meta', 'letters'}, f'Unexpected ledger tables {sorted(tables)}')
        _require([r[1] for r in db.execute('PRAGMA table_info(meta)')] == ['key', 'value'], 'Unexpected meta columns')
        _require([r[1] for r in db.execute('PRAGMA table_info(letters)')] ==
                 ['key', 'position', 'record', 'state', 'odt_sha', 'content_sha'], 'Unexpected letters columns')
        pins = db.execute("SELECT value FROM meta WHERE key='source_pin'").fetchall()
        _require(pins == [(pin,)], 'Ledger source pin differs from the trusted pin')
        rows = db.execute('SELECT key, position, record, state, odt_sha, content_sha FROM letters '
                          'ORDER BY position').fetchall()
    except sqlite3.Error as error:
        raise ValueError(f'Ledger is unreadable: {error}') from error
    finally:
        db.close()
    return rows


def _inspect(job, records, pin, errors):
    """Check ledger, letters and index against the truth. Returns states, file hashes and the index."""
    expected = {r['record']['key']: r for r in records}
    job_fd = _open_dir(job)
    try:
        listing = set(os.listdir(job_fd))
        if not {'index.json', 'letters', 'state.sqlite'} <= listing or listing - {'index.json', 'letters', 'state.sqlite'} - LEDGER_SIDECARS:
            errors.append(f'Job holds unexpected or missing entries: {sorted(listing)}')
        rows = _ledger(Path(job) / 'state.sqlite', pin)
        states, odt, content = {}, {}, {}
        if len(rows) != COUNT:
            errors.append(f'Ledger holds {len(rows)} letters, expected 30')
        for position, (key, slot, record, state, odt_sha, content_sha) in enumerate(rows):
            item = records[position] if position < COUNT else None
            if item is None or key != item['record']['key'] or not _same(slot, position):
                errors.append(f'Ledger row {position} key or position differs from the source order')
                continue
            try:
                if not _same(_json(str(record).encode('utf-8'), 'record'), item['record']):
                    errors.append(f'{key}: ledger record differs from the source')
            except ValueError as error:
                errors.append(f'{key}: {error}')
            states[key] = state
            if state == 'verified':
                if not (type(odt_sha) is str and HEX64.fullmatch(odt_sha) and content_sha == item['content']):
                    errors.append(f'{key}: ledger hashes are invalid or the content hash differs')
                odt[key] = odt_sha
            elif state == 'pending':
                if odt_sha is not None or content_sha is not None:
                    errors.append(f'{key}: pending row carries hashes')
            else:
                errors.append(f'{key}: ledger state is {state!r}')
        letters_fd = _open_dir('letters', job_fd)
        try:
            present = sorted(os.listdir(letters_fd))
            wanted = sorted(f'{k}.odt' for k, s in states.items() if s == 'verified')
            if present != wanted:
                errors.append(f'letters/ differs from the verified ledger: extra '
                              f'{sorted(set(present) - set(wanted))}, missing {sorted(set(wanted) - set(present))}')
            files = {}
            for key, sha in odt.items():
                try:
                    raw = _read(f'{key}.odt', ODT_LIMIT, dir_fd=letters_fd)
                except (OSError, ValueError) as error:
                    errors.append(f'{key}.odt: {error}')
                    continue
                files[key] = sha256(raw).hexdigest()
                if files[key] != sha:
                    errors.append(f'{key}.odt bytes differ from the ledger hash')
                try:
                    if odt_paragraphs(raw) != expected[key]['lines']:
                        errors.append(f'{key}.odt paragraphs differ from the independent letter text')
                except ValueError as error:
                    errors.append(f'{key}.odt: {error}')
        finally:
            os.close(letters_fd)
        index = _json(_read('index.json', JSON_LIMIT, dir_fd=job_fd), 'index.json')
    finally:
        os.close(job_fd)
    _require(type(index) is dict, 'index.json must be an object')
    verified = sum(1 for s in states.values() if s == 'verified')
    for key, value in (('version', 1), ('sourcePin', pin), ('sourceKind', 'captured-chrome-cli'),
                       ('completed', verified), ('remaining', COUNT - verified), ('errors', [])):
        if not _same(index.get(key), value):
            errors.append(f'index.json {key} is {index.get(key)!r}, expected {value!r}')
    counts = [index.get(k) for k in ('rendered', 'skipped')]
    if not all(type(v) is int and 0 <= v <= verified for v in counts) or sum(counts) > verified:
        errors.append('index.json rendered/skipped counts are invalid')
    elapsed = index.get('elapsedSeconds')
    if not (type(elapsed) in (int, float) and math.isfinite(elapsed) and elapsed >= 0):
        errors.append('index.json elapsedSeconds is invalid')
    if any(k in index for k in FORBIDDEN):
        errors.append('index.json carries ratios or human-time claims')
    entries = index.get('entries') if type(index.get('entries')) is list else []
    if len(entries) != COUNT:
        errors.append(f'index.json lists {len(entries)} entries, expected 30')
    for item, entry in zip(records, entries):
        key, state = item['record']['key'], states.get(item['record']['key'])
        want = dict(key=key, file=f'letters/{key}.odt', seed=item['record']['seed'], state=state,
                    sha256=odt.get(key), contentSha256=item['content'] if state == 'verified' else None)
        if type(entry) is not dict or set(entry) != ENTRY_FIELDS:
            errors.append(f'{key}: index entry fields differ')
        elif not all(_same(entry[f], want[f]) for f in ENTRY_FIELDS - {'contentSha256'}) or not (
                _same(entry['contentSha256'], want['contentSha256'])
                or (state == 'pending' and entry['contentSha256'] == item['content'])):
            errors.append(f'{key}: index entry differs from the ledger receipt')
    return dict(states=states, files=files, index=index, verified=verified)


def grade_delivery(observed, job, *, pin):
    """Read-only grade of a closed delivery. Returns {valid, errors, ...}; never raises on bad input."""
    errors, facts = [], {}
    try:
        _, records = truth(Path(observed), pin)
        seen = _inspect(Path(job), records, pin, errors)
        if seen['verified'] != COUNT or seen['index'].get('status') != 'complete':
            errors.append(f"Delivery is not complete: {seen['verified']} verified, status "
                          f"{seen['index'].get('status')!r}")
        if seen['index'].get('rendered', 0) + seen['index'].get('skipped', 0) != COUNT:
            errors.append('A complete delivery must render or skip all 30 letters')
        facts.update(verified=seen['verified'], files=seen['files'],
                     rendered=seen['index'].get('rendered'), skipped=seen['index'].get('skipped'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    return dict(valid=not errors, errors=errors, **facts)


# Runner: stop at 10, resume in a new process, zero-render restart, sibling and tamper checks.

def _write_new(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0), 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _sentinel_odt(lines):
    content = ('<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="%s" '
               'xmlns:text="%s" office:version="1.2"><office:body><office:text>%s</office:text></office:body>'
               '</office:document-content>' % (OFFICE, TEXT, ''.join(f'<text:p>{escape(l)}</text:p>' for l in lines)))
    manifest = ('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:'
                'opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" '
                'manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry '
                'manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>')
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        archive.writestr(zipfile.ZipInfo('mimetype', (2026, 12, 13, 0, 0, 0)), ODT_MIME, compress_type=zipfile.ZIP_STORED)
        archive.writestr(zipfile.ZipInfo('META-INF/manifest.xml', (2026, 12, 13, 0, 0, 0)), manifest,
                         compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr(zipfile.ZipInfo('content.xml', (2026, 12, 13, 0, 0, 0)), content,
                         compress_type=zipfile.ZIP_DEFLATED)
    return buffer.getvalue()


def _tree(root):
    found = {}
    for directory, folders, files in os.walk(root, followlinks=False):
        for name in folders + files:
            path = Path(directory) / name
            info = path.lstat()
            _require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode), f'Unexpected entry {path}')
            if stat.S_ISREG(info.st_mode):
                found[str(path.relative_to(root))] = sha256(path.read_bytes()).hexdigest()
    return found


def _copy_tree(source, target):
    target.mkdir(mode=0o700)
    for relative in sorted(_tree(source)):
        destination = target / relative
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        _write_new(destination, (source / relative).read_bytes())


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


def _deliver(observed, job, pin, out, log_name, *, stop_after=None, timeout=900):
    args = [sys.executable, '-B', str(HERE / 'catalog_letters.py'), str(observed), str(job), '--pin', pin]
    if stop_after is not None:
        args += ['--stop-after', str(stop_after)]
    home = out / 'exam-home'
    home.mkdir(mode=0o700, exist_ok=True)
    env = dict(PATH='/usr/local/bin:/usr/bin:/bin', LANG='C.UTF-8', HOME=str(home), TMPDIR=str(home))
    grace = min(GRACE_SECONDS, timeout / 2)
    begin = time.monotonic()
    with (out / log_name).open('xb') as log:
        child = subprocess.Popen(args, cwd=HERE, env=env, stdin=subprocess.DEVNULL, stdout=log,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = child.wait(timeout=timeout - grace)
        except BaseException:
            _stop_group(child, grace)
            raise
    return code, round(time.monotonic() - begin, 3)


def _letters(job):
    return {name: sha256((job / 'letters' / name).read_bytes()).hexdigest()
            for name in sorted(os.listdir(job / 'letters'))}


def run_exam(observed: Path, out: Path, *, pin) -> dict:
    started = time.monotonic()
    observed = Path(observed).absolute()
    raw, records = truth(observed, pin)  # Pin and fixed case first: no write or spawn before this.
    out = Path(out).absolute()
    _require(out.parent.resolve(strict=True) == out.parent, 'Expected a canonical output parent')
    out.mkdir(mode=0o700)
    errors, score = [], dict(sourcePin=pin, sourceKind='captured-chrome-cli', paths={}, runs={})

    def check(condition, message):
        if not condition:
            errors.append(message)
        return condition

    try:
        source = out / 'observed.json'
        _write_new(source, raw)
        first = records[0]['record']['key']
        sibling = out / 'sibling' / f'{first}.odt'
        sibling.parent.mkdir(mode=0o700)
        _write_new(sibling, _sentinel_odt(['Sibling sentinel', 'Never adopt or overwrite']))
        sibling_sha = sha256(sibling.read_bytes()).hexdigest()
        job = out / 'job'
        score['paths'] = dict(observed=str(source), job=str(job), sibling=str(sibling), negative=str(out / 'negative'))

        def run(name, target, expected_code, **options):
            code, seconds = _deliver(source, target, pin, out, f'{name}.log', **options)
            score['runs'][name] = dict(exitCode=code, wallSeconds=seconds)
            check(code == expected_code, f'{name}: exit {code}, expected {expected_code}')
            return code

        # 1. Clean stop after ten letters.
        run('stop-after-10', job, 2, stop_after=10)
        partial_errors = []
        seen = _inspect(job, records, pin, partial_errors)
        errors.extend('stop-after-10: ' + e for e in partial_errors)
        check(seen['index'].get('status') == 'stopped' and seen['verified'] == 10
              and sorted(seen['states'].values()).count('pending') == 20
              and (seen['index'].get('rendered'), seen['index'].get('skipped')) == (10, 0),
              'stop-after-10: expected 10 verified, 20 pending, rendered 10, status stopped')
        first_ten = _letters(job)
        check(len(first_ten) == 10, 'stop-after-10: expected exactly ten ODT files')

        # 2. Normal resume in a new process.
        run('resume', job, 0)
        grade = grade_delivery(source, job, pin=pin)
        errors.extend('resume: ' + e for e in grade['errors'])
        check((grade.get('rendered'), grade.get('skipped')) == (20, 10), 'resume: expected rendered 20, skipped 10')
        after_resume = _letters(job)
        check(all(after_resume.get(name) == sha for name, sha in first_ten.items()),
              'resume: one of the first ten letters changed')

        # 3. Restart with nothing left to do.
        run('restart', job, 0)
        final = grade_delivery(source, job, pin=pin)
        score['grade'] = final
        errors.extend('restart: ' + e for e in final['errors'])
        check((final.get('rendered'), final.get('skipped')) == (0, 30), 'restart: expected rendered 0, skipped 30')
        check(_letters(job) == after_resume, 'restart: a verified letter changed')
        closed = _tree(job)

        # 4. Tamper: copy the closed job, flip one byte, keep ledger and index; resume must block.
        negative = out / 'negative'
        _copy_tree(job, negative)
        victim = negative / 'letters' / f"{records[5]['record']['key']}.odt"
        data = bytearray(victim.read_bytes())
        data[-1] ^= 0xFF
        victim.write_bytes(bytes(data))
        tampered = _letters(negative)
        run('tampered-resume', negative, 1)
        check(_letters(negative) == tampered, 'tampered-resume: an ODT was regenerated, changed or added')
        try:
            receipt = _json((negative / 'index.json').read_bytes(), 'negative index.json')
            check(type(receipt) is dict and receipt.get('rendered', 0) == 0,
                  'tampered-resume: index reports new renders')
        except (OSError, ValueError) as error:
            errors.append(f'tampered-resume: {error}')
        refused = grade_delivery(source, negative, pin=pin)
        score['negative'] = dict(file=str(victim), exitCode=score['runs']['tampered-resume']['exitCode'],
                                 unchangedLetters=_letters(negative) == tampered, graderRejected=not refused['valid'])
        check(not refused['valid'], 'The independent grader accepted the tampered copy')
        check(_tree(job) == closed, 'The closed job changed during the negative check')
        score.update(sibling=dict(sha256=sibling_sha, unchanged=sha256(sibling.read_bytes()).hexdigest() == sibling_sha))
        check(score['sibling']['unchanged'], 'The same-name sibling changed')
        check(_read(source, JSON_LIMIT) == raw, 'The private source copy changed')
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        errors.append(f'{type(error).__name__}: {error}')
    try:
        check(_read(observed, JSON_LIMIT) == raw, 'The source observation changed during the exam')
    except (OSError, ValueError) as error:
        errors.append(f'Source recheck failed: {error}')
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
        raise SystemExit(128 + number)  # Unwind through _deliver so its group is stopped.

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        score = run_exam(args.observed, args.output, pin=args.pin)
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_DFL if previous is None else previous)
    print(json.dumps(score))
    return 0 if score['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
