"""One independently approved synthetic Studio edit per generation and revision."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from snapshot_json import read_snapshot
from studio_claim import reserve
from studio_handoff import read_handoff


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def render(job, packet):
    from blender_exam import run
    from roll_review import verified_summary

    out = job / 'blender'
    before, after = packet['before'], packet['after']
    # The renderer obtains a new, independent screen response for these source
    # frames. A Studio handoff can never serve as this response.
    run(out, full=True, split=before, stream=True, delta=after-before, fast_export=True)
    report = read_snapshot(out/'result.json')
    if report.get('status') == 'held' and report.get('editDispatched') is False:
        return dict(status='held', reason=report['reason'], editDispatched=False)
    summary = verified_summary(report, None, read_snapshot(out/'control.json'), read_snapshot(out/'check.json'))
    if (not summary or (summary['before'], summary['after']) != (before, after)
            or digest(out/'screen.json') != report['screen']['packetSha256']
            or digest(out/'receipt.json') != report['receiptSha256']):
        raise RuntimeError('Missing or inconsistent render proof')
    receipt = read_snapshot(out/'receipt.json')
    if receipt['receipt'] != summary or receipt['packetSha256'] != report['screen']['packetSha256']:
        raise RuntimeError('Mismatched receipt')
    return dict(status='verified', **summary, sequenceVerified=True,
                reportSha256=digest(out/'result.json'), receiptSha256=report['receiptSha256'],
                projectSha256=digest(out/'review.blend'), movieSha256=digest(out/'timeline.mov'))


def transfer(root, path, pin, case):
    start = time.monotonic()
    packet = read_handoff(path, pin, case)
    # Serializing the same request differently or repinning the opposite
    # direction must not allow a second edit from this same Studio revision.
    identity = f"Cutroom/{packet['generation']}/{packet['revision']}"
    job = reserve(root, sha256(identity.encode('ascii')).hexdigest())
    # Leave the reservation in place on cancellation, exceptions or process death.
    with (job/'claim.json').open('x') as f:
        json.dump(dict(handoffSha256=pin, case=case, identity=identity), f)
        f.flush()
        os.fsync(f.fileno())
    outcome = render(job, packet)
    result = dict(outcome, job=job.name, handoffSha256=pin, case=case,
                  elapsedMs=round((time.monotonic()-start)*1000, 2))
    with (job/'transfer.json').open('x') as f:
        json.dump(result, f, indent=2)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('packet', type=Path)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--case', choices=('linger','sooner'), required=True)
    parser.add_argument('--pin', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        result = transfer(args.root, args.packet, args.pin, args.case)
    except (ValueError, OSError, RuntimeError, KeyError, subprocess.SubprocessError) as exc:
        print('CU_TRANSFER refused', type(exc).__name__, file=sys.stderr)
        return 1
    print('CU_TRANSFER', json.dumps(result), file=sys.stderr)
    return 0 if result['status'] == 'verified' else 2


if __name__ == '__main__':
    raise SystemExit(main())
