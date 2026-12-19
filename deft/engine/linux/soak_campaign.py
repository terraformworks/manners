"""Three independent Linux workers sharing one synthetic soak ledger."""
import argparse
from contextlib import suppress
import json
import math
import os
from pathlib import Path
import resource
import signal
import subprocess
import sys
import time


def build_spec(start: int, mode: str) -> dict:
    if type(start) is not int or start < 0 or mode not in ('smoke', 'five-hours'):
        raise ValueError('Expected epoch seconds and a fixed campaign mode')
    target, delay = (22, 16) if mode == 'smoke' else (18000, 9000)
    deadline = start + target + 60
    anchor = dict(id='anchor', revision='r1', released=start, deadline=deadline)
    delayed = dict(id='delayed', revision='r1', released=start + delay, deadline=deadline)
    revised = dict(anchor, revision='r2', released=start + target)
    return dict(version=1, mode=mode, startEpoch=start, targetSeconds=target, stages=[
        dict(name='expiry', leaseUntil=start + 8, schedule=[anchor, delayed]),
        dict(name='resume', leaseUntil=deadline, schedule=[anchor.copy(), delayed.copy()]),
        dict(name='revision', leaseUntil=deadline, schedule=[revised, delayed.copy()]),
    ])


def _save(path, record):
    with path.open('x', encoding='utf-8') as stream:
        json.dump(record, stream, allow_nan=False, indent=2)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())


def _terminate(signum, frame):
    # Let both launchers unwind. A second TERM must not interrupt reaping.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise SystemExit(128 + signum)


def _worker():
    signal.signal(signal.SIGTERM, _terminate)
    import soak_run

    root, stage = Path(sys.argv[1]), json.loads(sys.argv[2])
    started, mono = int(time.time()), time.monotonic()
    result = soak_run.run(root / 'job', stage['schedule'], lease_until=stage['leaseUntil'],
                          stopped=lambda: (root / 'STOP').exists())
    peak = max(resource.getrusage(who).ru_maxrss
               for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN))
    print(json.dumps(dict(startedEpoch=started, endedEpoch=int(time.time()),
                          startedMono=mono, endedMono=time.monotonic(),
                          peakRssKiB=peak, result=result)))


def _launch(stage, root, timeout):
    until = time.monotonic() + timeout
    grace = min(2.0, timeout / 4)
    command = [sys.executable, '-B', '-c', 'from soak_campaign import _worker; _worker()',
               str(root), json.dumps(stage)]
    with subprocess.Popen(command, cwd=Path(__file__).resolve().parent, start_new_session=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as child:
        try:
            output, _ = child.communicate(timeout=max(0, until - grace - time.monotonic()))
        except BaseException:
            # The native exam owns another session. Give endurance.run_case
            # time inside the original budget to kill and reap that group.
            if child.poll() is None:
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=max(0, min(grace, until - time.monotonic())))
                except subprocess.TimeoutExpired:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
            raise
        if child.returncode:
            raise RuntimeError(f"{stage['name']} worker {child.pid} exited {child.returncode}")
        return dict(json.loads(output), name=stage['name'], pid=child.pid, exitCode=child.returncode)


def _check_phase(root, spec, phases):
    index = len(phases) - 1
    stage, phase = spec['stages'][index], phases[-1]
    pid = phase['pid']
    if (phase['name'] != stage['name'] or phase['exitCode'] != 0 or
            type(pid) is not int or pid <= 0 or any(p['pid'] == pid for p in phases[:-1])):
        raise ValueError('Expected a fresh successful worker')
    result = phase['result']
    path = root / 'job' / 'result.json'
    if (path.parent.is_symlink() or path.is_symlink() or not path.is_file() or
            json.loads(path.read_text(encoding='utf-8')) != result):
        raise ValueError('Worker and persisted result disagree')
    if result['status'] == 'stopped':
        return 'stopped'
    prior = spec['startEpoch'] if index == 0 else phases[-2]['endedEpoch']
    if not prior <= phase['startedEpoch'] <= result['now'] <= phase['endedEpoch']:
        raise ValueError('Inconsistent worker epoch timestamps')
    expected = {row['id']: row['revision'] for row in stage['schedule']}
    if index == 0:
        del expected['delayed']
    if (result['status'] != ('expired' if index == 0 else 'complete') or
            result['proofs'] != expected or result['dispatches'] != 1 or
            result['metrics']['verified'] != index + 1 or
            result['metrics']['failed'] or result['metrics']['unfinished']):
        raise ValueError('Unexpected dispatch, proof or attempt outcome')
    if index < 2 and result['waitedSeconds'] <= 0:
        raise ValueError('Missing worker wait')
    delayed = stage['schedule'][1]['released']
    if index == 0 and not stage['leaseUntil'] <= result['now'] <= phase['endedEpoch'] < delayed:
        raise ValueError('Expiry was not observed before the delayed release')
    if index == 1 and not phase['startedEpoch'] < delayed <= result['now']:
        raise ValueError('Resume did not span the delayed release')
    return result['status']


def _check_record(phase):
    if type(phase) is not dict or type(phase.get('result')) is not dict:
        raise ValueError('Missing worker result')
    result = phase['result']
    for value in (phase['peakRssKiB'], result['dispatches'], result['waitedSeconds']):
        if type(value) is not int or value < 0:
            raise ValueError('Invalid worker measurement')
    for key in ('startedEpoch', 'endedEpoch', 'startedMono', 'endedMono'):
        value = phase[key]
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError('Invalid worker clock')


def run_campaign(out: Path, mode='smoke', *, launch=None, epoch=time.time,
                 monotonic=time.monotonic, sleep=time.sleep) -> dict:
    root = Path(out).absolute()
    if root.parent.resolve(strict=True) != root.parent:
        raise ValueError('Expected a canonical output parent')
    start, started = int(epoch()), monotonic()
    spec = build_spec(start, mode)
    target = spec['targetSeconds']
    limit = started + target + 65
    root.mkdir(mode=0o700)
    _save(root / 'manifest.json', spec)
    if launch is None:
        launch = _launch
    phases = []
    parent_wait = 0
    failure = None
    status = 'stopped'

    def halted():
        return os.path.lexists(root / 'STOP') or os.path.lexists(root / 'job' / 'STOP')

    try:
        for stage in spec['stages']:
            if stage['name'] == 'revision':
                while not halted():
                    current = monotonic()
                    remaining = max(start + target - epoch(), started + target - current)
                    if remaining <= 0:
                        break
                    if current >= limit:
                        raise TimeoutError('Campaign clock deadline')
                    sleep(min(1, remaining, limit - current))
                    resumed = monotonic()
                    if resumed <= current:
                        raise ValueError('Monotonic clock did not advance')
                    parent_wait += resumed - current
            if halted():
                break
            begin = monotonic()
            if begin >= limit:
                raise TimeoutError('Campaign launch deadline')
            phase = launch(stage, root, limit - begin)
            _check_record(phase)
            phases.append(phase)
            if _check_phase(root, spec, phases) == 'stopped' or halted():
                break
            if not (begin <= phase['startedMono'] <= phase['endedMono'] <= monotonic() <= limit):
                raise ValueError('Worker outside parent clock window')
            if stage['name'] == 'revision' and (phase['startedEpoch'] < start + target or
                                                phase['startedMono'] < started + target):
                raise ValueError('Early revision')
        else:
            status = 'complete'
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        status, failure = 'failed', str(exc)

    end, ended = int(epoch()), monotonic()
    elapsed = ended - started
    if status == 'complete' and not (end >= start + target and target <= elapsed <= target + 65):
        status, failure = 'failed', 'Campaign duration outside required window'
    missing = ['Five-hour endurance'] if mode == 'smoke' else []
    if status != 'complete':
        missing.append('Complete expiry, resume and revision sequence')
    summary = dict(
        version=1, mode=mode, status=status, startEpoch=start, endEpoch=end,
        startedMono=started, endedMono=ended, elapsedSeconds=elapsed,
        dispatches=sum(p['result']['dispatches'] for p in phases),
        waitedSeconds=parent_wait + sum(p['result']['waitedSeconds'] for p in phases),
        peakChildRssKiB=max((p['peakRssKiB'] for p in phases), default=None),
        phases=phases, missingCoverage=missing,
        limitations=['Trusted local telemetry cannot authenticate a coherently forged evidence set.',
                     'Peak RSS is the largest individual process sample. Tree memory and cost are unmeasured.',
                     'Three synthetic checks include idle waits. Smoke never qualifies five-hour endurance.'])
    if failure:
        summary['error'] = failure
    _save(root / 'result.json', summary)
    return summary


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('output', type=Path)
    modes = parser.add_mutually_exclusive_group(required=True)
    for mode in ('smoke', 'five-hours'):
        modes.add_argument('--' + mode, dest='mode', action='store_const', const=mode)
    args = parser.parse_args()
    os.umask(0o077)
    previous = signal.signal(signal.SIGTERM, _terminate)
    try:
        result = run_campaign(args.output, args.mode)
    finally:
        signal.signal(signal.SIGTERM, previous)
    print(json.dumps(result))
    return 0 if result['status'] == 'complete' else 1


if __name__ == '__main__':
    raise SystemExit(main())
