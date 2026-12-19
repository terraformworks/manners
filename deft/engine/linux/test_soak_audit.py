"""Independent stdlib unit tests for linux/soak_audit.py (no producer imports)."""
from hashlib import sha256
import json
import os
import pathlib
import sqlite3
import struct
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from soak_audit import grade

START = 1_700_000_000
MONO0 = 1000.0
MODES = {"smoke": (22, 16), "five-hours": (18000, 9000)}

TEXT_CHECK = "typeof({0})='text' AND length({0})>0 AND trim({0})={0}"
SQLITE_SCHEMA = (
    f"""CREATE TABLE manifest(
  id TEXT PRIMARY KEY NOT NULL CHECK({TEXT_CHECK.format('id')}),
  revision TEXT NOT NULL CHECK({TEXT_CHECK.format('revision')}),
  released INTEGER NOT NULL CHECK(typeof(released)='integer' AND released>=0),
  deadline INTEGER NOT NULL CHECK(typeof(deadline)='integer' AND deadline>=released)
) WITHOUT ROWID""",
    f"""CREATE TABLE attempts(
  id TEXT NOT NULL CHECK({TEXT_CHECK.format('id')}),
  revision TEXT NOT NULL CHECK({TEXT_CHECK.format('revision')}),
  started INTEGER NOT NULL CHECK(typeof(started)='integer' AND started>=0),
  finished INTEGER CHECK(finished IS NULL OR (typeof(finished)='integer' AND finished>=started)),
  verified INTEGER CHECK(verified IS NULL OR (typeof(verified)='integer' AND verified IN (0,1))),
  CHECK((finished IS NULL)=(verified IS NULL)),
  PRIMARY KEY(id, revision)
) WITHOUT ROWID""",
)


def _png_chunk(kind, data):
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    )


def _make_png(width, height, rgb):
    raw = (b"\x00" + bytes(rgb) * width) * height
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, level=9))
        + _png_chunk(b"IEND", b"")
    )


BEFORE_PNG = _make_png(960, 540, (30, 80, 160))
AFTER_PNG = _make_png(960, 540, (170, 50, 40))


def _case_dir_name(slot_id, revision):
    return "case-" + sha256(json.dumps([slot_id, revision]).encode("utf-8")).hexdigest()


def _write_json(path, payload):
    path.write_text(json.dumps(payload, sort_keys=True) + "\n", encoding="utf-8")


def _native_result():
    return {
        "platform": "linux",
        "backend": "GTK4/Xvfb/XTest",
        "before": {"split": 180, "revision": 0, "total": 360},
        "after": {"split": 186, "revision": 1, "total": 360},
        "stepMs": [14.2],
        "protectedTrackUnchanged": True,
        "corruptRejected": True,
        "heldIntervalNs": [1000, 2000],
        "recording": False,
    }


def _build_fixture(root, mode="smoke", start=START):
    target, delay = MODES[mode]
    deadline = start + target + 60
    sched_initial = [
        {"id": "anchor", "revision": "r1", "released": start, "deadline": deadline},
        {"id": "delayed", "revision": "r1", "released": start + delay, "deadline": deadline},
    ]
    sched_revision = [
        {"id": "anchor", "revision": "r2", "released": start + target, "deadline": deadline},
        {"id": "delayed", "revision": "r1", "released": start + delay, "deadline": deadline},
    ]
    manifest = {
        "version": 1,
        "mode": mode,
        "startEpoch": start,
        "targetSeconds": target,
        "stages": [
            {"name": "expiry", "leaseUntil": start + 8, "schedule": sched_initial},
            {"name": "resume", "leaseUntil": deadline, "schedule": sched_initial},
            {"name": "revision", "leaseUntil": deadline, "schedule": sched_revision},
        ],
    }

    root.mkdir(mode=0o700)
    os.chmod(root, 0o700)
    job = root / "job"
    job.mkdir(mode=0o700)
    os.chmod(job, 0o700)
    _write_json(root / "manifest.json", manifest)
    _write_json(job / "started.json", start)

    d1 = _case_dir_name("anchor", "r1")
    d2 = _case_dir_name("delayed", "r1")
    d3 = _case_dir_name("anchor", "r2")
    for dirname in (d1, d2, d3):
        cdir = job / dirname
        cdir.mkdir(mode=0o700)
        os.chmod(cdir, 0o700)
        _write_json(cdir / "result.json", _native_result())
        (cdir / "before.png").write_bytes(BEFORE_PNG)
        (cdir / "after.png").write_bytes(AFTER_PNG)

    conn = sqlite3.connect(job / "state.sqlite")
    try:
        for stmt in SQLITE_SCHEMA:
            conn.execute(stmt)
        conn.executemany(
            "INSERT INTO manifest(id, revision, released, deadline) VALUES(?,?,?,?)",
            [
                ("anchor", "r2", start + target, deadline),
                ("delayed", "r1", start + delay, deadline),
            ],
        )
        conn.executemany(
            "INSERT INTO attempts(id, revision, started, finished, verified) VALUES(?,?,?,?,?)",
            [
                ("anchor", "r1", start, start + 2, 1),
                ("delayed", "r1", start + delay, start + delay + 2, 1),
                ("anchor", "r2", start + target, start + target + 2, 1),
            ],
        )
        conn.commit()
    finally:
        conn.close()

    res_expiry = {
        "status": "expired",
        "proofs": {"anchor": "r1"},
        "metrics": {
            "verified": 1, "failed": 0, "unfinished": 0,
            "activeSeconds": 2, "idleSeconds": 6, "elapsedSeconds": 8,
            "peakRssKiB": None,
        },
        "started": start,
        "now": start + 8,
        "dispatches": 1,
        "waitedSeconds": 6,
    }
    res_resume = {
        "status": "complete",
        "proofs": {"anchor": "r1", "delayed": "r1"},
        "metrics": {
            "verified": 2, "failed": 0, "unfinished": 0,
            "activeSeconds": 4, "idleSeconds": delay - 2, "elapsedSeconds": delay + 2,
            "peakRssKiB": None,
        },
        "started": start,
        "now": start + delay + 2,
        "dispatches": 1,
        "waitedSeconds": delay - 9,
    }
    res_revision = {
        "status": "complete",
        "proofs": {"anchor": "r2", "delayed": "r1"},
        "metrics": {
            "verified": 3, "failed": 0, "unfinished": 0,
            "activeSeconds": 6, "idleSeconds": target - 4, "elapsedSeconds": target + 2,
            "peakRssKiB": None,
        },
        "started": start,
        "now": start + target + 2,
        "dispatches": 1,
        "waitedSeconds": 0,
    }
    _write_json(job / "result.json", res_revision)

    audit_events = [
        {"event": "open", "now": start, "started": start, "leaseUntil": start + 8, "schedule": sched_initial},
        {"event": "begin", "id": "anchor", "revision": "r1", "now": start, "directory": d1},
        {"event": "finish", "id": "anchor", "revision": "r1", "dispatched": start, "now": start + 2, "verified": True, "error": None},
        {"event": "waiting", "now": start + 2, "wake": start + 8},
        {"event": "woke", "now": start + 8, "wake": start + 8, "waitedSeconds": 6},
        {"event": "result", **res_expiry},
        {"event": "open", "now": start + 9, "started": start, "leaseUntil": deadline, "schedule": sched_initial},
        {"event": "waiting", "now": start + 9, "wake": start + delay},
        {"event": "woke", "now": start + delay, "wake": start + delay, "waitedSeconds": delay - 9},
        {"event": "begin", "id": "delayed", "revision": "r1", "now": start + delay, "directory": d2},
        {"event": "finish", "id": "delayed", "revision": "r1", "dispatched": start + delay, "now": start + delay + 2, "verified": True, "error": None},
        {"event": "result", **res_resume},
        {"event": "open", "now": start + target, "started": start, "leaseUntil": deadline, "schedule": sched_revision},
        {"event": "begin", "id": "anchor", "revision": "r2", "now": start + target, "directory": d3},
        {"event": "finish", "id": "anchor", "revision": "r2", "dispatched": start + target, "now": start + target + 2, "verified": True, "error": None},
        {"event": "result", **res_revision},
    ]
    (job / "audit.jsonl").write_text(
        "".join(json.dumps(ev) + "\n" for ev in audit_events), encoding="utf-8"
    )

    phases = [
        {
            "name": "expiry", "pid": 10101, "exitCode": 0,
            "startedEpoch": start, "endedEpoch": start + 8,
            "startedMono": MONO0, "endedMono": MONO0 + 8.0,
            "peakRssKiB": 32768, "result": res_expiry,
        },
        {
            "name": "resume", "pid": 10202, "exitCode": 0,
            "startedEpoch": start + 9, "endedEpoch": start + delay + 2,
            "startedMono": MONO0 + 9.0, "endedMono": MONO0 + delay + 2.0,
            "peakRssKiB": 40960, "result": res_resume,
        },
        {
            "name": "revision", "pid": 10303, "exitCode": 0,
            "startedEpoch": start + target, "endedEpoch": start + target + 2,
            "startedMono": MONO0 + float(target), "endedMono": MONO0 + target + 2.0,
            "peakRssKiB": 36864, "result": res_revision,
        },
    ]
    summary = {
        "version": 1,
        "mode": mode,
        "status": "complete",
        "startEpoch": start,
        "endEpoch": start + target + 2,
        "startedMono": MONO0,
        "endedMono": MONO0 + target + 2.0,
        "elapsedSeconds": float(target + 2),
        "dispatches": 3,
        "waitedSeconds": float(target - 5),
        "peakChildRssKiB": 40960,
        "phases": phases,
        "missingCoverage": [],
        "limitations": [
            "Trusted local telemetry only; smoke mode never qualifies five-hour endurance."
        ],
    }
    _write_json(root / "result.json", summary)
    return {"root": root, "job": job, "cases": {"anchor:r1": d1, "delayed:r1": d2, "anchor:r2": d3}}


class SoakAuditTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="soak-audit-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _fresh(self, name, mode="smoke"):
        return _build_fixture(self.base / name, mode=mode)

    def _assert_valid(self, root, mode="smoke"):
        res = grade(root, mode=mode)
        self.assertIs(res["valid"], True, f"expected valid for {root.name}: {res!r}")
        self.assertEqual(res["errors"], [])
        return res

    def _assert_invalid(self, root, mode="smoke"):
        res = grade(root, mode=mode)
        self.assertIs(res["valid"], False, f"expected invalid for {root.name}: {res!r}")
        self.assertIsInstance(res["errors"], list)
        self.assertGreater(len(res["errors"]), 0)
        self.assertTrue(all(isinstance(e, str) and e for e in res["errors"]))
        return res

    def test_valid_smoke_and_five_hours_closed_fixtures_pass_readonly(self):
        smoke = self._fresh("valid-smoke", mode="smoke")
        before_files = sorted(p.relative_to(smoke["root"]) for p in smoke["root"].rglob("*"))
        res_default = grade(smoke["root"])
        self.assertIs(res_default["valid"], True, f"default mode failed: {res_default!r}")
        self.assertEqual(res_default["errors"], [])
        self._assert_valid(smoke["root"], mode="smoke")
        after_files = sorted(p.relative_to(smoke["root"]) for p in smoke["root"].rglob("*"))
        self.assertEqual(before_files, after_files)

        five = self._fresh("valid-five", mode="five-hours")
        self._assert_valid(five["root"], mode="five-hours")

        # Cross-mode grading must fail (smoke cannot earn five-hour credit)
        self._assert_invalid(smoke["root"], mode="five-hours")
        self._assert_invalid(five["root"], mode="smoke")

    def _mutate_db(self, db_path, *statements):
        conn = sqlite3.connect(db_path)
        try:
            for sql, params in statements:
                conn.execute(sql, params)
            conn.commit()
        finally:
            conn.close()

    def test_stale_missing_and_extra_proofs_rejected(self):
        # Stale proof: anchor never advanced to r2 in SQLite manifest/attempts
        stale = self._fresh("stale-proof")
        self._mutate_db(
            stale["job"] / "state.sqlite",
            ("DELETE FROM attempts WHERE id='anchor' AND revision='r2'", ()),
            ("UPDATE manifest SET revision='r1', released=? WHERE id='anchor'", (START,)),
        )
        self._assert_invalid(stale["root"])

        # Missing proof: delayed:r1 missing from attempts
        missing = self._fresh("missing-proof")
        self._mutate_db(
            missing["job"] / "state.sqlite",
            ("DELETE FROM attempts WHERE id='delayed' AND revision='r1'", ()),
        )
        self._assert_invalid(missing["root"])

        # Extra proof: unexpected slot attempt inserted in SQLite
        extra = self._fresh("extra-proof")
        self._mutate_db(
            extra["job"] / "state.sqlite",
            (
                "INSERT INTO attempts(id, revision, started, finished, verified) VALUES(?,?,?,?,?)",
                ("bonus", "r1", START + 3, START + 4, 1),
            ),
        )
        self._assert_invalid(extra["root"])

    def test_duplicate_and_incomplete_attempts_rejected(self):
        # Incomplete (unfinished) attempt left open in SQLite
        incomplete = self._fresh("incomplete-attempt")
        self._mutate_db(
            incomplete["job"] / "state.sqlite",
            ("UPDATE attempts SET finished=NULL, verified=NULL WHERE id='anchor' AND revision='r2'", ()),
        )
        self._assert_invalid(incomplete["root"])

        # Failed attempt (verified=0)
        failed = self._fresh("failed-attempt")
        self._mutate_db(
            failed["job"] / "state.sqlite",
            ("UPDATE attempts SET verified=0 WHERE id='delayed' AND revision='r1'", ()),
        )
        self._assert_invalid(failed["root"])

        # Duplicate begin/finish audit pair (4 pairs instead of 3)
        dup = self._fresh("dup-audit")
        audit_path = dup["job"] / "audit.jsonl"
        lines = audit_path.read_text(encoding="utf-8").splitlines()
        dup_begin = json.dumps({"event": "begin", "id": "anchor", "revision": "r1", "now": START + 3, "directory": dup["cases"]["anchor:r1"]})
        dup_finish = json.dumps({"event": "finish", "id": "anchor", "revision": "r1", "dispatched": START + 3, "now": START + 4, "verified": True, "error": None})
        audit_path.write_text("\n".join(lines + [dup_begin, dup_finish]) + "\n", encoding="utf-8")
        self._assert_invalid(dup["root"])

    def test_schedule_manipulation_rejected(self):
        # Rewritten delayed release window in manifest.json
        rewritten = self._fresh("rewritten-window")
        mpath = rewritten["root"] / "manifest.json"
        m = json.loads(mpath.read_text(encoding="utf-8"))
        m["stages"][0]["schedule"][1]["released"] = START + 2
        m["stages"][1]["schedule"][1]["released"] = START + 2
        _write_json(mpath, m)
        self._assert_invalid(rewritten["root"])

        # Dropped delayed ID in revision stage
        dropped = self._fresh("dropped-id")
        mpath = dropped["root"] / "manifest.json"
        m = json.loads(mpath.read_text(encoding="utf-8"))
        m["stages"][2]["schedule"] = [m["stages"][2]["schedule"][0]]
        _write_json(mpath, m)
        self._assert_invalid(dropped["root"])

        # SQLite manifest table disagrees with expected final revision
        db_tamper = self._fresh("db-manifest-tamper")
        self._mutate_db(
            db_tamper["job"] / "state.sqlite",
            ("UPDATE manifest SET deadline=? WHERE id='delayed'", (START + 22 + 120,)),
        )
        self._assert_invalid(db_tamper["root"])

    def test_false_pass_flag_and_short_five_hour_credit_rejected(self):
        # False pass flag: result.json claims complete/passed while phase exitCode!=0
        false_pass = self._fresh("false-pass")
        rpath = false_pass["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["passed"] = True
        s["phases"][2]["exitCode"] = 1
        _write_json(rpath, s)
        self._assert_invalid(false_pass["root"])

        # False pass flag: result.json claims complete/passed while job/result.json failed
        false_job = self._fresh("false-pass-job")
        rpath = false_job["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["passed"] = True
        _write_json(rpath, s)
        jpath = false_job["job"] / "result.json"
        j = json.loads(jpath.read_text(encoding="utf-8"))
        j["status"] = "failed"
        _write_json(jpath, j)
        self._assert_invalid(false_job["root"])

        # Short five-hour credit: five-hours fixture with monotonic duration < 18000s
        short_mono = self._fresh("short-five-mono", mode="five-hours")
        rpath = short_mono["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["endedMono"] = MONO0 + 17999.0
        s["elapsedSeconds"] = 17999.0
        s["phases"][2]["startedMono"] = MONO0 + 17997.0
        s["phases"][2]["endedMono"] = MONO0 + 17999.0
        _write_json(rpath, s)
        self._assert_invalid(short_mono["root"], mode="five-hours")

        # Short five-hour credit: epoch end < start + 18000
        short_epoch = self._fresh("short-five-epoch", mode="five-hours")
        rpath = short_epoch["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["endEpoch"] = START + 17999
        s["phases"][2]["startedEpoch"] = START + 17997
        s["phases"][2]["endedEpoch"] = START + 17999
        _write_json(rpath, s)
        self._assert_invalid(short_epoch["root"], mode="five-hours")

    def test_no_expiry_no_actual_wait_and_duplicate_pids_rejected(self):
        # Expiry stage did not observe status='expired'
        no_exp = self._fresh("no-expiry")
        rpath = no_exp["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["phases"][0]["result"]["status"] = "complete"
        _write_json(rpath, s)
        self._assert_invalid(no_exp["root"])

        # No actual wait: waiting/woke events stripped and waitedSeconds=0
        no_wait = self._fresh("no-wait")
        rpath = no_wait["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["waitedSeconds"] = 0.0
        s["phases"][0]["result"]["waitedSeconds"] = 0
        s["phases"][1]["result"]["waitedSeconds"] = 0
        _write_json(rpath, s)
        apath = no_wait["job"] / "audit.jsonl"
        kept = [
            line for line in apath.read_text(encoding="utf-8").splitlines()
            if json.loads(line)["event"] not in ("waiting", "woke")
        ]
        apath.write_text("\n".join(kept) + "\n", encoding="utf-8")
        self._assert_invalid(no_wait["root"])

        # Duplicate worker PID across phases (must be 3 distinct positive PIDs)
        dup_pid = self._fresh("dup-pid")
        rpath = dup_pid["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["phases"][1]["pid"] = s["phases"][0]["pid"]
        _write_json(rpath, s)
        self._assert_invalid(dup_pid["root"])

    def test_reencoded_same_pixels_and_wrong_dimensions_are_not_evidence(self):
        # The Sub filter stores only horizontal differences after the first
        # pixel. This is the same solid RGB frame as BEFORE_PNG.
        header = struct.pack(">IIBBBBB", 960, 540, 8, 2, 0, 0, 0)
        scanlines = (bytes([1, 30, 80, 160]) + bytes(959 * 3)) * 540
        alternate = (BEFORE_PNG[:8] + _png_chunk(b"IHDR", header)
                     + _png_chunk(b"IDAT", zlib.compress(scanlines)) + _png_chunk(b"IEND", b""))
        self.assertNotEqual(alternate, BEFORE_PNG)
        for name, png in [("sub-filter", alternate), ("wrong-size", _make_png(1, 1, (20, 90, 120)))]:
            with self.subTest(name=name):
                run = self._fresh(name)
                case = run["job"] / run["cases"]["anchor:r2"]
                (case / "after.png").write_bytes(png)
                self._assert_invalid(run["root"])

    def test_missing_or_corrupt_native_artifacts_and_symlinks_rejected(self):
        # Missing PNG
        no_png = self._fresh("missing-png")
        (no_png["job"] / no_png["cases"]["anchor:r2"] / "after.png").unlink()
        self._assert_invalid(no_png["root"])

        # Invalid/empty PNG bytes
        bad_png = self._fresh("bad-png")
        (bad_png["job"] / bad_png["cases"]["delayed:r1"] / "before.png").write_bytes(b"not-a-png")
        self._assert_invalid(bad_png["root"])

        # Tampered native result.json (wrong after split / corruptRejected=False)
        bad_native = self._fresh("bad-native-result")
        npath = bad_native["job"] / bad_native["cases"]["anchor:r1"] / "result.json"
        native = json.loads(npath.read_text(encoding="utf-8"))
        native["after"]["split"] = 180
        native["corruptRejected"] = False
        _write_json(npath, native)
        self._assert_invalid(bad_native["root"])

        # Symlinked PNG inside native case directory
        sym_png = self._fresh("symlink-png")
        outside = self.base / "outside.png"
        outside.write_bytes(AFTER_PNG)
        target_png = sym_png["job"] / sym_png["cases"]["anchor:r2"] / "after.png"
        target_png.unlink()
        target_png.symlink_to(outside)
        self._assert_invalid(sym_png["root"])

        # Symlinked campaign root directory
        real_ok = self._fresh("real-for-symlink")
        link_root = self.base / "symlink-root"
        link_root.symlink_to(real_ok["root"], target_is_directory=True)
        self._assert_invalid(link_root)

        # Path traversal in audit begin directory
        traversal = self._fresh("path-traversal")
        apath = traversal["job"] / "audit.jsonl"
        events = [json.loads(line) for line in apath.read_text(encoding="utf-8").splitlines()]
        for ev in events:
            if ev.get("event") == "begin" and ev.get("id") == "anchor" and ev.get("revision") == "r2":
                ev["directory"] = "../escaped"
        apath.write_text("".join(json.dumps(ev) + "\n" for ev in events), encoding="utf-8")
        self._assert_invalid(traversal["root"])

    def test_png_identity_missing_idat_and_extra_case_dir_rejected(self):
        # Copy before.png over after.png (identical before/after frames)
        same_png = self._fresh("identical-pngs")
        cdir = same_png["job"] / same_png["cases"]["anchor:r2"]
        (cdir / "after.png").write_bytes((cdir / "before.png").read_bytes())
        self._assert_invalid(same_png["root"])

        # CRC-valid IHDR + IEND PNG with no IDAT chunk
        no_idat = self._fresh("png-no-idat")
        ihdr = struct.pack(">IIBBBBB", 960, 540, 8, 2, 0, 0, 0)
        empty_png = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IEND", b"")
        (no_idat["job"] / no_idat["cases"]["anchor:r1"] / "after.png").write_bytes(empty_png)
        self._assert_invalid(no_idat["root"])

        # Unexpected extra case-* directory with complete native artifacts
        extra_case = self._fresh("extra-case-dir")
        rogue = extra_case["job"] / _case_dir_name("extra", "r1")
        rogue.mkdir(mode=0o700)
        os.chmod(rogue, 0o700)
        _write_json(rogue / "result.json", _native_result())
        (rogue / "before.png").write_bytes(BEFORE_PNG)
        (rogue / "after.png").write_bytes(AFTER_PNG)
        self._assert_invalid(extra_case["root"])

    def test_summary_wait_error_and_type_traps_rejected(self):
        # Inflated waitedSeconds (999999) on a 24s run
        huge_wait = self._fresh("huge-wait")
        rpath = huge_wait["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["waitedSeconds"] = 999999
        _write_json(rpath, s)
        self._assert_invalid(huge_wait["root"])

        # Summary carries error='worker failed' while claiming status='complete'
        err_complete = self._fresh("error-while-complete")
        rpath = err_complete["root"] / "result.json"
        s = json.loads(rpath.read_text(encoding="utf-8"))
        s["error"] = "worker failed"
        _write_json(rpath, s)
        self._assert_invalid(err_complete["root"])

        # Manifest bool version and float timestamp traps
        manifest_traps = (
            ("version-bool", lambda m: m.__setitem__("version", True)),
            ("lease-float", lambda m: m["stages"][0].__setitem__("leaseUntil", float(m["stages"][0]["leaseUntil"]))),
            ("released-float", lambda m: m["stages"][0]["schedule"][0].__setitem__("released", float(START))),
            ("deadline-float", lambda m: m["stages"][0]["schedule"][0].__setitem__("deadline", float(START + 82))),
        )
        for label, mutate in manifest_traps:
            with self.subTest(manifest_trap=label):
                fx = self._fresh(f"manifest-{label}")
                mpath = fx["root"] / "manifest.json"
                m = json.loads(mpath.read_text(encoding="utf-8"))
                mutate(m)
                _write_json(mpath, m)
                self._assert_invalid(fx["root"])

        # Native result bool revision (False==0, True==1) and float split traps
        native_traps = (
            ("before-rev-false", lambda n: n["before"].__setitem__("revision", False)),
            ("after-rev-true", lambda n: n["after"].__setitem__("revision", True)),
            ("before-split-float", lambda n: n["before"].__setitem__("split", 180.0)),
            ("after-split-float", lambda n: n["after"].__setitem__("split", 186.0)),
        )
        for label, mutate in native_traps:
            with self.subTest(native_trap=label):
                fx = self._fresh(f"native-{label}")
                npath = fx["job"] / fx["cases"]["anchor:r1"] / "result.json"
                native = json.loads(npath.read_text(encoding="utf-8"))
                mutate(native)
                _write_json(npath, native)
                self._assert_invalid(fx["root"])

        # Saved job/result.json dispatches=True while summary phase keeps int 1
        bool_disp = self._fresh("job-dispatches-bool")
        jpath = bool_disp["job"] / "result.json"
        j = json.loads(jpath.read_text(encoding="utf-8"))
        j["dispatches"] = True
        _write_json(jpath, j)
        self._assert_invalid(bool_disp["root"])

    def test_consistent_wrong_metrics_across_phase_audit_and_job_rejected(self):
        # Wrong active/idle/elapsed replicated identically across phase, audit result, and job/result.json
        bad_metrics_cases = (
            ("wrong-active-idle", {"activeSeconds": 20, "idleSeconds": 4, "elapsedSeconds": 24}),
            ("wrong-elapsed", {"activeSeconds": 6, "idleSeconds": 10, "elapsedSeconds": 16}),
        )
        for label, patch in bad_metrics_cases:
            with self.subTest(metrics_case=label):
                fx = self._fresh(f"metrics-{label}")
                rpath = fx["root"] / "result.json"
                s = json.loads(rpath.read_text(encoding="utf-8"))
                s["phases"][2]["result"]["metrics"].update(patch)
                _write_json(rpath, s)

                jpath = fx["job"] / "result.json"
                j = json.loads(jpath.read_text(encoding="utf-8"))
                j["metrics"].update(patch)
                _write_json(jpath, j)

                apath = fx["job"] / "audit.jsonl"
                events = [json.loads(line) for line in apath.read_text(encoding="utf-8").splitlines()]
                for ev in reversed(events):
                    if ev.get("event") == "result":
                        ev["metrics"].update(patch)
                        break
                apath.write_text("".join(json.dumps(ev) + "\n" for ev in events), encoding="utf-8")
                self._assert_invalid(fx["root"])


if __name__ == "__main__":
    unittest.main()
