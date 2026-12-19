"""Bounded synthetic seat lifecycle check. This is not the continuous job exam."""

import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent


def memory_available():
    for line in Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemAvailable:"):
            return int(line.split()[1]) // 1024
    raise RuntimeError("Missing memory telemetry")


def run_case(out, dual):
    command = [sys.executable, "-B", str(HERE / "exam.py"), str(out)]
    if dual:
        command.append("--dual")
    with (out.parent / (out.name + ".log")).open("x") as log:
        child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log,
                                 stderr=log, start_new_session=True)
        try:
            if child.wait(timeout=45):
                raise RuntimeError("Native fixture failed")
        except BaseException:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            raise
    result = json.loads((out / "result.json").read_text())
    if dual and result["overlapNs"] <= 0:
        raise RuntimeError("No overlap")
    branches = result["branches"] if dual else [result]
    expected = [186, 174] if dual else [186]
    if [b["after"]["split"] for b in branches] != expected:
        raise RuntimeError("Wrong boundaries")
    if not all(b["corruptRejected"] and b["protectedTrackUnchanged"] for b in branches):
        raise RuntimeError("Invalid track evidence")
    return [b["stepMs"][0] for b in branches]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--smoke", action="store_true", help="Two immediate runs for harness validation")
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(mode=0o700)
    count, interval = (2, 0) if args.smoke else (13, 300)
    start = time.monotonic()
    passed = 0
    with (output / "checks.jsonl").open("x") as log:
        for i in range(count):
            if (output / "STOP").exists():
                break
            # Deadlines simulate arrivals. UI readiness is checked in exam.py.
            delay = start + i * interval - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            if (output / "STOP").exists():
                break
            dual = i % 3 == 1
            event = dict(slot=i, dual=dual, elapsed=time.monotonic()-start,
                         scheduled=count, availableMiB=memory_available())
            if event["availableMiB"] < (384 if dual else 256) or shutil.disk_usage(output).free < 512*1024**2:
                event["status"] = "resource-hold"
            elif interval and event["elapsed"] - interval*i > 60:
                event["status"] = "deadline-miss"
            else:
                try:
                    event["timingsMs"] = run_case(output / f"slot-{i:02}", dual)
                    event["status"] = "verified"
                    passed += 1
                except (RuntimeError, OSError, subprocess.TimeoutExpired, KeyError, ValueError) as exc:
                    event["status"] = type(exc).__name__
            event["passed"] = passed
            log.write(json.dumps(event) + "\n")
            log.flush()
            os.fsync(log.fileno())
            if event["status"] != "verified":
                break
    return 0 if passed == count else 1


if __name__ == "__main__":
    raise SystemExit(main())
