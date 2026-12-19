"""Sequential synthetic Linux checks with durable, one-use attempt claims."""
import argparse
from contextlib import closing
import fcntl
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import stat
from tempfile import NamedTemporaryFile
import time

import endurance
from soak_metrics import summarize
from soak_plan import plan
from soak_store import SoakStore


def _epoch(value):
    if type(value) is float and math.isfinite(value) and value >= 0:
        return int(value)
    if type(value) is int and value >= 0:
        return value
    raise ValueError('Expected finite nonnegative epoch seconds')


def _publish(path, value, directory):
    with NamedTemporaryFile('w', dir=path.parent, encoding='utf-8', delete=False) as temp:
        json.dump(value, temp, sort_keys=True)
        temp.write('\n')
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)
    os.fsync(directory)


def _check_files(output):
    present = set()
    for name in ('started.json', 'state.sqlite', 'state.sqlite-wal', 'state.sqlite-shm',
                 'state.sqlite-journal', 'audit.jsonl', 'result.json'):
        try:
            info = (output / name).lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise ValueError('Unsafe soak file: ' + name)
        if name == 'state.sqlite' and info.st_size == 0:
            raise ValueError('Empty soak database')
        present.add(name)
    # A store can be seeded independently. Once a runner has left evidence,
    # never replace a lost ledger, origin or audit with fresh empty state.
    required = {'started.json', 'state.sqlite', 'audit.jsonl'}
    if present - {'state.sqlite'} and not required <= present:
        raise ValueError('Incomplete soak checkpoint')


def _check_audit(path):
    def invalid_constant(value):
        raise ValueError(f'Invalid JSON constant in soak audit: {value}')

    try:
        log = path.open('r', encoding='utf-8', newline='\n')
    except FileNotFoundError:
        return
    with log:
        if not os.fstat(log.fileno()).st_size:
            raise ValueError('Empty soak audit')
        for number, line in enumerate(log, 1):
            if not line.endswith('\n'):
                raise ValueError(f'Unterminated soak audit line {number}')
            if line in ('\n', '\r\n'):
                continue
            if not isinstance(json.loads(line, parse_constant=invalid_constant), dict):
                raise ValueError(f'Expected an object on soak audit line {number}')


def run(output: Path, schedule: list, *, lease_until: int, now=time.time, sleep=time.sleep,
        run_case=endurance.run_case, stopped=lambda: False) -> dict:
    def clock():
        return _epoch(now())

    opened = clock()
    plan(schedule, {}, now=opened, lease_until=lease_until)
    schedule = [row.copy() for row in schedule]
    output = Path(output).absolute()
    if output.parent.resolve(strict=True) != output.parent:
        raise ValueError('Expected a real output parent')
    output.mkdir(mode=0o700, exist_ok=True)
    directory = os.open(output, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Expected a private owned output directory')
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _check_files(output)
        # Opening the store synchronizes revisions, so validate before even opening it.
        _check_audit(output / 'audit.jsonl')
        with closing(SoakStore(output / 'state.sqlite', schedule)) as store, \
                (output / 'audit.jsonl').open('a', encoding='utf-8') as log:
            attempts = store.attempts()
            origin = output / 'started.json'
            # Keep idle time before the first dispatch. Only a preseeded store
            # without a runner epoch needs to use its earliest durable claim.
            earliest = min((a['started'] for a in attempts), default=opened)
            seeded = origin.exists()
            started = json.loads(origin.read_text(encoding='utf-8')) if seeded else earliest
            summarize(attempts, started=started, now=opened)
            if started > earliest:
                raise ValueError('Run start follows a stored attempt')
            if not seeded:
                _publish(origin, started, directory)

            def audit(event, **fields):
                log.write(json.dumps(dict(event=event, **fields)) + '\n')
                log.flush()
                os.fsync(log.fileno())

            audit('open', now=opened, started=started, leaseUntil=lease_until, schedule=schedule)
            os.fsync(directory)
            status, calls, waited = _drive(output, schedule, store, lease_until, clock,
                                           sleep, run_case, stopped, audit)
            end = clock()
            metrics = summarize(store.attempts(), started=started, now=end)
            result = dict(status=status, proofs=store.proofs(), metrics=metrics, started=started,
                          now=end, dispatches=calls, waitedSeconds=waited)
            if metrics['unfinished']:
                result['timingNote'] = (
                    'activeSeconds includes reserved windows for unfinished attempts through now. '
                    'Actual work during those windows is uncertain. CPU time was not measured.'
                )
            audit('result', **result)
            _publish(output / 'result.json', result, directory)
            return result
    finally:
        os.close(directory)


def _drive(output, schedule, store, lease_until, clock, sleep, run_case, stopped, audit):
    slots = {row['id']: row for row in schedule}
    calls = waited = 0

    def decide():
        proofs = store.proofs()
        halt = stopped() or os.path.lexists(output / 'STOP')
        current = clock()
        return current, plan(schedule, proofs, now=current, lease_until=lease_until, stopped=halt)

    while True:
        current, decision = decide()
        status = decision['status']
        if status == 'stopped':
            return status, calls, waited
        # A superseded claim may still be running even if its replacement has proof.
        missing = {(key, slots[key]['revision']) for key in decision['missing']}
        if any(a['finished'] is None or (a['id'], a['revision']) in missing
               for a in store.attempts()):
            return 'blocked', calls, waited
        if status == 'waiting':
            wake = decision['wake']
            audit('waiting', now=current, wake=wake)
            paused = clock()
            if paused >= wake:
                continue
            # Return to decide() every second to observe STOP and lease expiry.
            sleep(min(1, wake - paused))
            resumed = clock()
            if resumed < paused:
                raise ValueError('Clock moved backwards during wait')
            waited += resumed - paused
            audit('woke', now=resumed, wake=wake, waitedSeconds=resumed-paused)
            continue
        if status != 'ready':
            return status, calls, waited

        key = decision['ready'][0]
        revision = slots[key]['revision']
        # IDs are data, never path components. The native case creates its own directory.
        name = 'case-' + sha256(json.dumps([key, revision]).encode()).hexdigest()
        if not store.begin(key, revision, now=current):
            return 'blocked', calls, waited
        audit('begin', id=key, revision=revision, now=current, directory=name)
        # Durable writes can outlast the lease. Never dispatch on the old decision.
        dispatch, live = decide()
        if key not in live['ready'] or dispatch < current:
            return (live['status'] if live['status'] in ('stopped', 'expired', 'late')
                    else 'blocked'), calls, waited
        calls += 1
        error = None
        try:
            run_case(output / name, dual=False)
        except Exception as exc:
            # A hard interruption bypasses this handler and leaves the claim unfinished.
            error = type(exc).__name__
        end = clock()
        if end >= slots[key]['deadline'] or end < dispatch:
            audit('unfinished', id=key, revision=revision, now=end, error=error)
            return ('late' if end >= slots[key]['deadline'] else 'blocked'), calls, waited
        verified = error is None and end < lease_until
        try:
            store.finish(key, revision, now=end, verified=verified)
        except ValueError:
            audit('finish-refused', id=key, revision=revision, now=end)
            return 'blocked', calls, waited
        audit('finish', id=key, revision=revision, dispatched=dispatch, now=end,
              verified=verified, error=error)
        if not verified:
            return ('expired' if end >= lease_until else 'blocked'), calls, waited


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--smoke', required=True, action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    args.output.mkdir(mode=0o700)
    start = _epoch(time.time())
    schedule = [dict(id=f'slot-{i}', revision='r1', released=start+delay, deadline=start+110)
                for i, delay in enumerate((0, 20))]
    calls = []

    def measured(path, dual):
        calls.append([time.monotonic()])
        if len(calls) > 2:
            raise RuntimeError('Unexpected smoke redispatch')
        if len(calls) == 2 and calls[1][0] - calls[0][1] < 2:
            raise RuntimeError('First case left insufficient time for the release gap')
        endurance.run_case(path, dual=dual)
        calls[-1].append(time.monotonic())

    first = run(args.output, schedule, lease_until=start+120, run_case=measured)
    if first['status'] != 'complete' or len(calls) != 2:
        print(json.dumps(first))
        return 1
    gap = calls[1][0] - calls[0][1]
    reopened = run(args.output, schedule, lease_until=start+120, run_case=measured)
    passed = (first['waitedSeconds'] > 0 and gap >= 2 and len(calls) == 2 and
              first['proofs'] == {row['id']: row['revision'] for row in schedule} and
              reopened['status'] == 'complete' and reopened['dispatches'] == 0 and
              reopened['proofs'] == first['proofs'])
    print(json.dumps(dict(smoke=passed, gapSeconds=gap, first=first, reopened=reopened)))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
