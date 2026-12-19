"""Restartable delivery of 30 synthetic stock notes from a pinned Chrome capture."""
import argparse
from contextlib import closing, contextmanager, suppress
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import stat
import subprocess
import tempfile
import time

from catalog_letters_state import LetterState
from catalog_report import FILTERS, _flat_odt, _reopen_text, _soffice, odt_paragraphs


NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
LIMIT = 4 << 20
JOB_FILES = {'state.sqlite', 'letters', 'index.json'}


def _digest(data):
    return sha256(data).hexdigest()


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate JSON field')
    return obj


def _invalid(token):
    raise ValueError(f'Invalid JSON constant: {token}')


def records(observed_raw: bytes, pin: str) -> list:
    if (type(pin) is not str or not re.fullmatch('[0-9a-f]{64}', pin) or
            type(observed_raw) is not bytes or len(observed_raw) > LIMIT or _digest(observed_raw) != pin):
        raise ValueError('Expected a bounded capture matching the supplied SHA-256')
    doc = json.loads(observed_raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid)
    if (type(doc) is not dict or type(doc.get('count')) is not int or
            type(doc.get('rows')) is not list or doc['count'] != len(doc['rows']) or doc['count'] < 30):
        raise ValueError('Expected at least 30 captured records')
    result, keys = [], set()
    for i, row in enumerate(doc['rows'][:30]):
        if type(row) is not dict or type(row.get('seed')) is not int or row['seed'] != 300 - i:
            raise ValueError('Expected captured seeds 300 through 271')
        if not all(type(row.get(k)) is str and NAME.fullmatch(row[k]) for k in ('code', 'revision')):
            raise ValueError('Unsafe item code or revision')
        key = row['code'] + '--' + row['revision']
        title, qty = row.get('title'), row.get('quantity')
        if (key in keys or type(qty) is not int or not 0 <= qty < 2**53 or type(title) is not str or
                not title.strip() or len(title) > 256 or not title.isprintable()):
            raise ValueError('Duplicate key or invalid quantity or title')
        keys.add(key)
        result.append(dict(key=key, seed=row['seed'], code=row['code'], revision=row['revision'],
                           title=title, quantity=qty))
    return result


def letter_paragraphs(record, pin):
    return ['Synthetic stock note', 'Item: ' + record['code'], 'Revision: ' + record['revision'],
            'Description: ' + record['title'], f"Quantity: {record['quantity']} units",
            f"Source seed: {record['seed']}", 'Source SHA-256: ' + pin]


def _read(path):
    if path.parent.resolve(strict=True) != path.parent:
        raise ValueError('Noncanonical file parent')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= LIMIT:
            raise ValueError(f'Expected a bounded unaliased file: {path.name}')
        data = stream.read(LIMIT + 1)
        if len(data) != info.st_size:
            raise ValueError('File changed during read')
        return data


def _convert_batch(sources: list[Path], output_dir: Path, profile: Path, fmt: str) -> list[Path]:
    if not 1 <= len(sources) <= 10 or fmt not in FILTERS:
        raise ValueError('Invalid Writer batch')
    home, scratch = profile / 'home', profile / 'tmp'
    for folder in (profile, home, scratch, output_dir):
        folder.mkdir(mode=0o700)
    env = dict(PATH='/usr/bin:/bin', HOME=str(home), TMPDIR=str(scratch), LANG='C.UTF-8',
               LC_ALL='C.UTF-8', XDG_RUNTIME_DIR=str(scratch), XDG_CONFIG_HOME=str(home / '.config'),
               XDG_CACHE_HOME=str(home / '.cache'), XDG_DATA_HOME=str(home / '.local/share'),
               SAL_USE_VCLPLUGIN='svp', SAL_DISABLE_OPENCL='1', SAL_DISABLESKIA='1', SAL_DISABLEGL='1')
    argv = [_soffice(), '-env:UserInstallation=' + (profile / 'user').as_uri(),
            '--headless', '--invisible', '--nologo', '--nodefault', '--norestore',
            '--convert-to', FILTERS[fmt], '--outdir', str(output_dir), *map(str, sources)]
    with (profile / 'writer.log').open('xb') as log:
        child = subprocess.Popen(argv, cwd=scratch, env=env, start_new_session=True,
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        try:
            if child.wait(timeout=120):
                raise RuntimeError(f'Writer {fmt} batch failed')
        finally:
            if child.poll() is None:
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait()
    return [output_dir / f'{src.stem}.{fmt}' for src in sources]


def _batch(keys, lines, convert):
    with tempfile.TemporaryDirectory(prefix='stock-notes-') as tmp:
        work = Path(tmp).resolve()
        sources = [work / f'{key}.fodt' for key in keys]
        for key, source in zip(keys, sources):
            with source.open('xb') as stream:
                stream.write(_flat_odt(lines[key]))

        def convert_all(inputs, fmt):
            dest = work / fmt
            outputs = convert(inputs, dest, work / (fmt + '-profile'), fmt)
            expected = [dest / f'{key}.{fmt}' for key in keys]
            if outputs != expected or set(dest.iterdir()) != set(expected):
                raise ValueError(f'Unexpected {fmt} batch outputs')
            return expected

        odts = convert_all(sources, 'odt')
        documents = {}
        for key, path in zip(keys, odts):
            data = _read(path)
            if odt_paragraphs(data) != lines[key]:
                raise ValueError(f'Wrong ODT content for {key}')
            documents[key] = data
        texts = convert_all(odts, 'txt')
        for key, odt, text in zip(keys, odts, texts):
            if _read(odt) != documents[key]:
                raise ValueError(f'Writer changed {key} during reopen')
            _reopen_text(_read(text), lines[key])
        return documents


@contextmanager
def _private_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Expected an owned private directory')
        yield fd
    finally:
        os.close(fd)


def _owned(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
        raise ValueError(f'Unsafe job file: {path.name}')


def _preflight(out, rows, lines, claimed=()):
    if {p.name for p in out.iterdir()} - JOB_FILES:
        raise ValueError('Unexpected job artifacts')
    if {r['key'] for r in rows if r['state'] == 'attempted'} != set(claimed):
        raise ValueError('Unresolved letter attempt')
    letters = out / 'letters'
    expected = {r['key'] + '.odt' for r in rows if r['state'] == 'verified'}
    if {p.name for p in letters.iterdir()} != expected:
        raise ValueError('Missing, pending or unknown letter on disk')
    for row in rows:
        if row['state'] == 'verified':
            key = row['key']
            path = letters / (key + '.odt')
            _owned(path)
            data = _read(path)
            if (_digest(data) != row['odtSha256'] or odt_paragraphs(data) != lines[key] or
                    _content(lines[key]) != row['contentSha256']):
                raise ValueError(f'Verified letter changed: {key}')


def _content(lines):
    return _digest(('\n'.join(lines) + '\n').encode('utf-8'))


def _receipt(out, directory, index):
    if not os.path.samestat(out.lstat(), os.fstat(directory)):
        raise ValueError('Job directory replaced')
    path = out / 'index.json'
    if os.path.lexists(path):
        _owned(path)
    with tempfile.NamedTemporaryFile(dir=out, delete=False) as stream:
        stream.write((json.dumps(index, sort_keys=True) + '\n').encode())
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name, path)
    os.fsync(directory)


def deliver(observed: Path, out: Path, *, pin, stop_after=None, convert=None) -> dict:
    started = time.monotonic()
    observed, out = Path(observed).absolute(), Path(out).absolute()
    if out.parent.resolve(strict=True) != out.parent or observed.is_relative_to(out):
        raise ValueError('Expected a separate job with a canonical parent')
    if stop_after is not None and (type(stop_after) is not int or not 1 <= stop_after <= 30):
        raise ValueError('Invalid stop limit')
    items = records(_read(observed), pin)
    lines = {r['key']: letter_paragraphs(r, pin) for r in items}
    db, letters = out / 'state.sqlite', out / 'letters'
    fresh = not os.path.lexists(out)
    if fresh:
        out.mkdir(mode=0o700)
    with _private_dir(out) as directory:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if fresh:
            letters.mkdir(mode=0o700)
        else:
            for path in out.iterdir():
                if path.name not in JOB_FILES:
                    raise ValueError('Unexpected job artifact')
                if path != letters:
                    _owned(path)
            if not db.is_file() or not db.stat().st_size:
                raise ValueError('Missing letter ledger')
            with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as prior:
                if prior.execute("SELECT value FROM meta WHERE key='source_pin'").fetchall() != [(pin,)]:
                    raise ValueError('Ledger source mismatch')
        with _private_dir(letters) as dest, closing(LetterState(db, pin, items)) as state:
            os.fsync(directory)
            ledger = db.lstat()

            def check(claimed=()):
                if (not os.path.samestat(out.lstat(), os.fstat(directory)) or
                        not os.path.samestat(letters.lstat(), os.fstat(dest)) or
                        not os.path.samestat(db.lstat(), ledger)):
                    raise ValueError('Job directory or ledger replaced')
                _owned(db)
                if _digest(_read(observed)) != pin:
                    raise ValueError('Capture changed during delivery')
                _preflight(out, state.rows(), lines, claimed)

            rows = state.rows()
            skipped = sum(r['state'] == 'verified' for r in rows)
            pending = [r['key'] for r in rows if r['state'] == 'pending'][:stop_after]
            errors = []
            try:
                check()
                for i in range(0, len(pending), 10):
                    keys = pending[i:i+10]
                    for key in keys:
                        if not state.begin(key):
                            raise ValueError(f'Already claimed: {key}')
                    documents = _batch(keys, lines, convert if convert is not None else _convert_batch)
                    check(keys)
                    for key, data in documents.items():
                        name = key + '.odt'
                        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=dest)
                        with os.fdopen(fd, 'wb') as stream:
                            stream.write(data)
                            stream.flush()
                            os.fsync(stream.fileno())
                        os.fsync(dest)
                        if _read(letters / name) != data:
                            raise ValueError(f'Publication mismatch: {key}')
                        state.verify(key, _digest(data), _content(lines[key]))
                    check()
            except Exception as exc:
                # Leave every uncertain claim consumed. Only the receipt may be replaced.
                errors.append(f'{type(exc).__name__}: {exc}')
            rows = state.rows()
            completed = sum(r['state'] == 'verified' for r in rows)
            status = 'blocked' if errors else 'complete' if completed == len(items) else 'stopped'
            entries = [dict(key=r['key'], file=f"letters/{r['key']}.odt", seed=item['seed'],
                            state=r['state'], sha256=r['odtSha256'], contentSha256=r['contentSha256'])
                       for r, item in zip(rows, items)]
            index = dict(version=1, status=status, sourcePin=pin, sourceKind='captured-chrome-cli',
                         completed=completed, remaining=len(items)-completed, rendered=completed-skipped,
                         skipped=skipped, elapsedSeconds=time.monotonic()-started, entries=entries, errors=errors)
            _receipt(out, directory, index)
            return index


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('observed', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--pin', required=True)
    parser.add_argument('--stop-after', type=int, choices=[10])
    args = parser.parse_args()
    os.umask(0o077)

    def terminate(signum, frame):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        raise SystemExit(143)

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        index = deliver(**vars(args))
    except (ValueError, RuntimeError, OSError, sqlite3.Error) as exc:
        index = dict(status='blocked', rendered=0, errors=[str(exc)])
    finally:
        signal.signal(signal.SIGTERM, previous)
    print(json.dumps(index))
    return {'complete': 0, 'stopped': 2, 'blocked': 1}[index['status']]


if __name__ == '__main__':
    raise SystemExit(main())
