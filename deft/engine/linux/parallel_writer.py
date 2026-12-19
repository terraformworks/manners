"""Compare two synthetic Writer transfers in sequence and on separate Linux seats."""
import argparse
from contextlib import contextmanager, ExitStack, suppress
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

import odt_proof
import writer_transfer
from exam import check


JOBS = ((41, 'Ceramic Encoder Mount (Sealed)', 36),
        (42, 'Milled Torque Collar (Precision)', 75))
TIMEOUT = 90


def interrupt(signum, frame):
    # Unwind the fixture contexts, including Writer's separate process group.
    raise KeyboardInterrupt


def worker(dest, index):
    original = writer_transfer.writer
    timing = {}

    @contextmanager
    def observed_writer(args, env):
        with original(args, env) as app:
            timing.update(display=env['DISPLAY'], writerStartNs=time.monotonic_ns())
            yield app
            timing['writerEndNs'] = time.monotonic_ns()
            check(app.poll() is None, 'Writer exited before proof')

    with patch.object(writer_transfer, 'writer', observed_writer):
        timing['transferStartNs'] = time.monotonic_ns()
        result = writer_transfer.transfer(dest, *JOBS[index])
        timing['transferEndNs'] = time.monotonic_ns()
    print(json.dumps({**result, **timing}))


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=3)


def launch(out, indices):
    children = []
    deadline = time.monotonic() + TIMEOUT
    with tempfile.TemporaryDirectory(prefix='cu-pair-') as scratch:
        with ExitStack() as cleanup:
            for i in indices:
                home = Path(scratch).resolve() / str(i)
                home.mkdir(mode=0o700)
                env = dict(HOME=str(home), TMPDIR=str(home), LANG='C.UTF-8',
                           PATH='/usr/bin:/bin', XVFB=os.environ.get('XVFB', 'Xvfb'))
                cmd = [sys.executable, '-B', str(Path(__file__).resolve()),
                       str(out / f'{i}.odt'), '--worker', str(i)]
                with (out / f'{i}.json').open('x') as log:
                    child = subprocess.Popen(cmd, env=env, start_new_session=True,
                                             stdin=subprocess.DEVNULL, stdout=log)
                    cleanup.callback(stop, child)
                    children.append(child)
            for child in children:
                check(child.wait(timeout=deadline - time.monotonic()) == 0,
                      f'Writer transfer failed in {out.name}')


def overlap(rows, key):
    return max(0, min(r[key + 'EndNs'] for r in rows)
               - max(r[key + 'StartNs'] for r in rows))


def measure(out, parallel):
    out.mkdir(mode=0o700)
    start = time.monotonic_ns()
    if parallel:
        launch(out, (0, 1))
    else:
        launch(out, (0,))
        launch(out, (1,))
    joined = time.monotonic_ns()

    # Both workers have exited. Derive paths and answers from our assignments.
    answers = [[title, f'{qty} units'] for _, title, qty in JOBS]
    rows = []
    for i, (seed, _, _) in enumerate(JOBS):
        dest = out / f'{i}.odt'
        row = json.loads((out / f'{i}.json').read_text())
        check(row['output'] == str(dest) and row['seed'] == seed
              and row['paragraphs'] == answers[i] and row['verified'] is True
              and row['siblingPreserved'] is True, 'Wrong transfer receipt')
        check(odt_proof.check(dest, answers[i]), f'Failed readback of {dest}')
        check(not odt_proof.check(dest, answers[1 - i]), 'Swapped proof accepted')
        rows.append(row)
    end = time.monotonic_ns()
    writer_overlap = overlap(rows, 'writer')
    if parallel:
        check(rows[0]['display'] != rows[1]['display'], 'Shared display')
        check(writer_overlap > 0, 'Writer processes did not overlap')
    else:
        check(overlap(rows, 'transfer') == 0, 'Serial transfers overlapped')
    return dict(wallMs=(end - start) / 1e6, launchToJoinMs=(joined - start) / 1e6,
                transferOverlapMs=overlap(rows, 'transfer') / 1e6,
                writerOverlapMs=writer_overlap / 1e6, branches=rows,
                rereadVerified=True, swappedProofRejected=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--parallel-first', action='store_true',
                        help='Run the parallel pair before the serial pair')
    parser.add_argument('--worker', type=int, choices=(0, 1), help=argparse.SUPPRESS)
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupt)
    if args.worker is not None:
        worker(args.output, args.worker)
        return
    out, _ = writer_transfer.validate_inputs(args.output, *JOBS[0])
    if out is None:
        parser.error('Expected a fresh directory name')
    out.mkdir(mode=0o700)
    order = ['parallel', 'serial'] if args.parallel_first else ['serial', 'parallel']
    runs = {mode: measure(out / mode, mode == 'parallel') for mode in order}
    report = dict(runs, order=order, verified=True,
                  serialOverParallel=runs['serial']['wallMs'] / runs['parallel']['wallMs'])
    with (out / 'result.json').open('x') as fp:
        json.dump(report, fp, indent=2)
    print(json.dumps(report))


if __name__ == '__main__':
    main()
