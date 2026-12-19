"""Read-only recovery inspector for synthetic Studio transfers. CU lead, 13 Dec 2026.

inspect_job never renders, spawns, claims or writes. It reports one status:
missing    no reservation exists for this Studio generation and revision;
conflict   the pin, case, claim, record or saved outputs disagree;
uncertain  a reservation exists but its outcome cannot be proved (never retry);
held       a recorded hold with no review project or timeline movie;
verified   every pinned output re-hashes and re-validates.
`dispatched` is always False: inspection grants and performs nothing.
"""
from hashlib import sha256
import hmac
import json
import math
import os
from pathlib import Path
import stat
import sys

from roll_review import verified_summary
from studio_claim import _open_root
from studio_handoff import read_handoff

JSON_LIMIT = 1 << 20
MEDIA_LIMIT = 4 << 30
CHUNK = 1 << 20
FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0)
SUMMARY = ('before', 'after', 'delta', 'frames', 'originalPreserved', 'correctedPreserved')
RECORD = {'job', 'handoffSha256', 'case', 'elapsedMs', 'status'}
VERIFIED = RECORD | set(SUMMARY) | {'sequenceVerified', 'reportSha256', 'receiptSha256',
                                    'projectSha256', 'movieSha256'}
HELD = RECORD | {'reason', 'editDispatched'}
PINNED = (('reportSha256', 'result.json', JSON_LIMIT), ('receiptSha256', 'receipt.json', JSON_LIMIT),
          ('projectSha256', 'review.blend', MEDIA_LIMIT), ('movieSha256', 'timeline.mov', MEDIA_LIMIT))


class Outcome(Exception):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status, self.reason = status, reason


def _conflict(condition, reason):
    if not condition:
        raise Outcome('conflict', reason)


def _open_dir(name, dir_fd, missing):
    try:
        return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dir_fd)
    except FileNotFoundError:
        raise Outcome(*missing) from None
    except OSError:
        raise Outcome('conflict', f'{name} is not a plain directory') from None


def _open_file(dir_fd, name, limit, missing):
    try:
        fd = os.open(name, FLAGS, dir_fd=dir_fd)
    except FileNotFoundError:
        raise Outcome(*missing) from None
    except OSError:
        raise Outcome('conflict', f'{name} is not a plain file') from None
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
        os.close(fd)
        raise Outcome('conflict', f'{name} is not a bounded regular file')
    return fd


def _chunks(dir_fd, name, limit, missing):
    fd = _open_file(dir_fd, name, limit, missing)
    try:
        total = 0
        while chunk := os.read(fd, CHUNK):
            total += len(chunk)
            _conflict(total <= limit, f'{name} grew past its limit')
            yield chunk
    finally:
        os.close(fd)


def _hash(dir_fd, name, limit, missing):
    h = sha256()
    for chunk in _chunks(dir_fd, name, limit, missing):
        h.update(chunk)
    return h.hexdigest()


def _unique(pairs):
    names = [name for name, _ in pairs]
    if len(set(names)) != len(names):
        raise ValueError('Duplicate key')
    return dict(pairs)


def _reject_constant(token):
    raise ValueError(token)


def _json(dir_fd, name, missing, malformed):
    raw = b''.join(_chunks(dir_fd, name, JSON_LIMIT, missing))
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError):
        raise Outcome(malformed, f'{name} is not strict JSON') from None
    if type(value) is not dict:
        raise Outcome(malformed, f'{name} is not a JSON object')
    return value, sha256(raw).hexdigest()


def _absent(dir_fd, name):
    try:
        os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
    except FileNotFoundError:
        return
    raise Outcome('conflict', f'Held job has {name}')


def _held(out, record):
    _conflict(set(record) == HELD and record['editDispatched'] is False and type(record['reason']) is str,
              'Malformed held record')
    report, _ = _json(out, 'result.json', ('uncertain', 'Held result missing'), 'conflict')
    _conflict(report.get('status') == 'held' and report.get('editDispatched') is False
              and report.get('reason') == record['reason'], 'Held record differs from the Blender result')
    for name in ('review.blend', 'timeline.mov'):
        _absent(out, name)
    return dict(reason=record['reason'])


def _verified(out, record, packet):
    _conflict(set(record) == VERIFIED and record['sequenceVerified'] is True, 'Malformed verified record')
    lost = ('uncertain', 'A pinned output is missing')
    for key, name, limit in PINNED:
        _conflict(type(record[key]) is str and hmac.compare_digest(_hash(out, name, limit, lost), record[key]),
                  f'{name} differs from its pin')
    report, report_hash = _json(out, 'result.json', lost, 'conflict')
    _conflict(hmac.compare_digest(report_hash, record['reportSha256']), 'result.json changed while reading')
    snaps = [_json(out, f'{n}.json', ('conflict', f'{n}.json missing'), 'conflict')[0] for n in ('control', 'check')]
    summary = verified_summary(report, None, *snaps)
    _conflict(summary is not None, 'Saved outputs fail the roll review')
    _conflict((summary['before'], summary['after'], summary['delta'])
              == (packet['before'], packet['after'], packet['after'] - packet['before']),
              'Saved edit differs from the requested split and delta')
    _conflict(all(record[k] == summary[k] and type(record[k]) is type(summary[k]) for k in SUMMARY),
              'Record summary differs from the saved outputs')
    screen = report.get('screen')
    screen_hash = _hash(out, 'screen.json', JSON_LIMIT, ('conflict', 'screen.json missing'))
    _conflict(type(screen) is dict and screen.get('packetSha256') == screen_hash, 'Screen packet is not linked')
    receipt, receipt_hash = _json(out, 'receipt.json', lost, 'conflict')
    _conflict(receipt_hash == report.get('receiptSha256') == record['receiptSha256'], 'Receipt is not linked')
    frames = receipt.get('frames')
    _conflict(set(receipt) == {'receipt', 'frames', 'packetSha256'}
              and type(frames) is list and len(frames) == 2 and all(type(f) is str and f for f in frames)
              and type(receipt['receipt']) is dict and set(receipt['receipt']) == set(SUMMARY)
              and all(type(receipt['receipt'][k]) is type(summary[k]) and receipt['receipt'][k] == summary[k]
                      for k in SUMMARY)
              and receipt['packetSha256'] == screen_hash, 'Receipt differs from the saved outputs')
    return dict(summary, screenSha256=screen_hash, **{k: record[k] for k, _, _ in PINNED})


def _inspect(root, packet_path, pin, case):
    try:
        packet = read_handoff(packet_path, pin, case)
    except (ValueError, OSError):
        raise Outcome('conflict', 'Packet, pin or case refused') from None
    # Same identity and job name as studio_transfer.transfer.
    identity = f"Cutroom/{packet['generation']}/{packet['revision']}"
    job = sha256(identity.encode('ascii')).hexdigest()
    _conflict(isinstance(root, Path) and root.is_absolute() and '..' not in root.parts, 'Root must be absolute')
    try:
        root_cm = _open_root(root)
        root_fd = root_cm.__enter__()
    except (OSError, ValueError):
        raise Outcome('uncertain', 'Claim root is unreadable or unsafe') from None
    try:
        job_fd = _open_dir(job, root_fd, ('missing', 'No reservation for this revision'))
        try:
            claim, _ = _json(job_fd, 'claim.json', ('uncertain', 'Reserved without a claim record'), 'uncertain')
            _conflict(set(claim) == {'handoffSha256', 'case', 'identity'} and claim['identity'] == identity,
                      'Claim identity differs')
            _conflict(claim['handoffSha256'] == pin and claim['case'] == case,
                      'Revision was claimed by another handoff or case')
            record, _ = _json(job_fd, 'transfer.json', ('uncertain', 'Claimed without a transfer record'), 'uncertain')
            _conflict(record.get('job') == job and record.get('handoffSha256') == pin and record.get('case') == case,
                      'Transfer record differs from the claim')
            elapsed = record.get('elapsedMs')
            _conflict(type(elapsed) in (int, float) and math.isfinite(elapsed) and elapsed >= 0, 'Bad elapsedMs')
            out = _open_dir('blender', job_fd, ('uncertain', 'Blender outputs are missing'))
            try:
                if record.get('status') == 'held':
                    return 'held', job, _held(out, record)
                _conflict(record.get('status') == 'verified', 'Unknown transfer status')
                return 'verified', job, _verified(out, record, packet)
            finally:
                os.close(out)
        finally:
            os.close(job_fd)
    finally:
        root_cm.__exit__(None, None, None)


def inspect_job(root, packet_path, pin, case):
    base = dict(dispatched=False, case=case, handoffSha256=pin)
    try:
        status, job, detail = _inspect(root, Path(packet_path), pin, case)
        return dict(base, status=status, job=job, **detail)
    except Outcome as outcome:
        return dict(base, status=outcome.status, reason=outcome.reason)
    except (OSError, ValueError, KeyError, TypeError):
        return dict(base, status='uncertain', reason='Inspection failed')


def main(argv):
    if len(argv) != 4:
        print('Usage: python3 -B media/studio_recovery.py ROOT PACKET PIN CASE', file=sys.stderr)
        return 1
    root = Path(argv[0])
    result = inspect_job(root if root.is_absolute() else Path.cwd() / root, Path(argv[1]), argv[2], argv[3])
    print(json.dumps(result, sort_keys=True))
    return {'verified': 0, 'held': 2}.get(result['status'], 1)


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
