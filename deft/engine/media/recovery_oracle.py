"""Exercise read-only Studio recovery against a disposable copy of a completed job."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import stat
import sys
from tempfile import TemporaryDirectory
import time

from studio_handoff import read_handoff


FLIPS = ('review.blend', 'timeline.mov', 'receipt.json', 'screen.json', 'result.json')
FILES = FLIPS + ('original.blend', 'ridge.mov', 'afterglow.mov', 'bed.wav',
                 'control.json', 'check.json')


def copy_file(source, dest, limit):
    # Never traverse a link, even in a parent of the supplied packet or job.
    source = source.absolute()
    if '..' in source.parts:
        raise ValueError('Noncanonical source')
    with ExitStack() as stack:
        parent = None
        for part in source.parent.parts:
            parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            stack.callback(os.close, parent)
        fd = os.open(source.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        src = stack.enter_context(os.fdopen(fd, 'rb'))
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
            raise ValueError('Invalid source')
        with dest.open('xb') as out:
            while chunk := src.read(min(1 << 20, info.st_size + 1 - out.tell())):
                out.write(chunk)
            if out.tell() != info.st_size or os.fstat(fd).st_ctime_ns != info.st_ctime_ns:
                raise OSError('Source changed')


def snapshot(base):
    # Include directory changes and same-size rewrites. Reads may change atime.
    state = {}
    for path in (base, *base.rglob('*')):
        info = path.lstat()
        state[path] = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    return state


def exercise(base, root, packet, pin, case, checks):
    from studio_recovery import inspect_job

    local = base / 'handoff.json'
    copy_file(Path(packet), local, 2048)
    doc = read_handoff(local, pin, case)
    key = sha256(f"Cutroom/{doc['generation']}/1".encode('ascii')).hexdigest()
    claims = base / 'claims'
    job = claims / key
    out = job / 'blender'
    for directory in (claims, job, out):
        directory.mkdir(mode=0o700)
    source = Path(root) / key
    for name in ('claim.json', 'transfer.json'):
        copy_file(source / name, job / name, 1 << 20)
    for name in FILES:
        limit = 8 if name.endswith('.json') else 256
        copy_file(source / 'blender' / name, out / name, limit << 20)

    def check(label):
        row = dict(check=label, passed=False)
        checks.append(row)
        before = snapshot(base)
        try:
            result = inspect_job(claims, local, pin, case)
        finally:
            row['unchanged'] = snapshot(base) == before
        status = result.get('status')
        if status not in ('verified', 'held', 'uncertain', 'conflict', 'missing'):
            raise ValueError('Unexpected recovery status')
        dispatched = result.get('dispatched')
        row.update(status=status, dispatched=dispatched if type(dispatched) is bool else None)
        if not row['unchanged'] or dispatched is not False or (status == 'verified') != (label == 'clean'):
            raise RuntimeError('Recovery check failed')
        row['passed'] = True

    check('clean')
    for name in FLIPS:
        with (out / name).open('r+b', buffering=0) as file:
            offset = os.fstat(file.fileno()).st_size // 2
            file.seek(offset)
            original = file.read(1)
            file.seek(offset)
            file.write(bytes([original[0] ^ 1]))
            try:
                check('flip:' + name)
            finally:
                file.seek(offset)
                file.write(original)
    (job / 'transfer.json').unlink()
    check('missing:transfer.json')


def main():
    started = time.monotonic()
    report = dict(passed=False, checks=[])
    try:
        root, packet, pin, case = sys.argv[1:]
        with TemporaryDirectory(prefix='cu-recovery-') as tmp:
            exercise(Path(tmp).resolve(strict=True), root, packet, pin, case, report['checks'])
        report['passed'] = True
    except Exception as exc:
        report['error'] = type(exc).__name__[:64]
    report['elapsedMs'] = round(1000 * (time.monotonic() - started), 2)
    print(json.dumps(report))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
