"""Stdlib unit tests for linux/catalog_bundle.py (mocks render only; real reconcile_files)."""
from hashlib import sha256
import json
import math
import os
import pathlib
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from xml.sax.saxutils import escape as xml_escape

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from catalog_bundle import build_bundle
from catalog_reconcile import reconcile, reconcile_files
from catalog_report import paragraphs

MIME = b"application/vnd.oasis.opendocument.text"
MANIFEST_XML = (
    b'<?xml version="1.0" encoding="UTF-8"?>'
    b'<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" '
    b'manifest:version="1.2">'
    b'<manifest:file-entry manifest:full-path="/" '
    b'manifest:media-type="application/vnd.oasis.opendocument.text"/>'
    b'<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
    b"</manifest:manifest>"
)
ODT_NS = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"'
)
REPORT_NAMES = ["full", "part-01", "part-02", "part-03", "part-04", "part-05"]
ARTIFACT_NAMES = {"report.odt", "reconciliation.json", "reopen.txt", "result.json"}


def _write_minimal_odt(path, lines):
    body = "".join(f"<text:p>{xml_escape(line)}</text:p>" for line in lines)
    content = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<office:document-content {ODT_NS} office:version="1.2">'
        f"<office:body><office:text>{body}</office:text></office:body>"
        f"</office:document-content>"
    ).encode("utf-8")
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("mimetype", MIME, compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/manifest.xml", MANIFEST_XML, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("content.xml", content, compress_type=zipfile.ZIP_DEFLATED)


def _make_standard_300():
    # 300 rows (seeds 300..1), 299 unique codes (C299 has R01 and R02) -> 300 unique keys.
    obs_rows = []
    for i in range(298):
        obs_rows.append({
            "seed": 300 - i,
            "code": f"C{i + 1:03d}",
            "revision": "R01",
            "title": f"Component {i + 1:03d}",
            "quantity": 10 + (i % 7),
        })
    obs_rows.append({"seed": 2, "code": "C299", "revision": "R01", "title": "Shared Code Rev 1", "quantity": 12})
    obs_rows.append({"seed": 1, "code": "C299", "revision": "R02", "title": "Shared Code Rev 2", "quantity": 15})
    observed = {"count": 300, "rows": obs_rows}

    stock_rows = []
    for i, row in enumerate(obs_rows):
        skey = f"S{i + 1:03d}"
        if i == 0:
            stock_rows.append({"sourceKey": skey, "code": row["code"], "revision": row["revision"], "quantity": row["quantity"] + 7})
        elif i == 1:
            continue  # missing
        elif i == 2:
            stock_rows.append({"sourceKey": skey, "code": row["code"], "revision": "STALE-" + row["revision"], "quantity": row["quantity"]})
        elif i == 3:
            stock_rows.append({"sourceKey": skey, "code": row["code"], "revision": row["revision"], "quantity": row["quantity"]})
            stock_rows.append({"sourceKey": f"{skey}-DUP", "code": row["code"], "revision": row["revision"], "quantity": row["quantity"] + 1})
        else:
            stock_rows.append({"sourceKey": skey, "code": row["code"], "revision": row["revision"], "quantity": row["quantity"]})
    for b in range(5):
        stock_rows.append({"sourceKey": f"X{b + 1:02d}", "code": f"EXTRA-UNMATCHED-{b}", "revision": "R00", "quantity": 11})
    stock_rows.reverse()  # non-sorted order to verify deterministic handling
    stock = {"version": 1, "source": "Synthetic stock register", "rows": stock_rows}
    return observed, stock


def _make_cross_end_duplicate_300():
    # Index 0 (P001) and index 299 (P300) share exact (DUP-CODE, R01) so contiguous slicing splits them.
    # Index 1 (P002) and index 298 (P299) share code SHARED-REV across R01/R02 with stock only at R01.
    obs_rows = [
        {"seed": 300, "code": "DUP-CODE", "revision": "R01", "title": "Duplicate Head", "quantity": 10},
        {"seed": 299, "code": "SHARED-REV", "revision": "R01", "title": "Shared Rev Primary", "quantity": 8},
    ]
    for i in range(2, 298):
        obs_rows.append({
            "seed": 300 - i,
            "code": f"U{i:03d}",
            "revision": "R01",
            "title": f"Unique Item {i:03d}",
            "quantity": 5 + (i % 5),
        })
    obs_rows.append({"seed": 2, "code": "SHARED-REV", "revision": "R02", "title": "Shared Rev Other", "quantity": 8})
    obs_rows.append({"seed": 1, "code": "DUP-CODE", "revision": "R01", "title": "Duplicate Tail", "quantity": 10})
    observed = {"count": 300, "rows": obs_rows}

    stock_rows = [
        {"sourceKey": "S001", "code": "DUP-CODE", "revision": "R01", "quantity": 10},
        {"sourceKey": "S002", "code": "SHARED-REV", "revision": "R01", "quantity": 8},
    ]
    for i in range(2, 298):
        row = obs_rows[i]
        stock_rows.append({"sourceKey": f"S{i + 1:03d}", "code": row["code"], "revision": row["revision"], "quantity": row["quantity"]})
    stock = {"version": 1, "source": "Synthetic stock register", "rows": stock_rows}
    return observed, stock


class CatalogBundleTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="catalog-bundle-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _write_inputs(self, observed, stock, name="inputs"):
        folder = self.base / name
        folder.mkdir(mode=0o700)
        os.chmod(folder, 0o700)
        obs_path = folder / "observed.json"
        stk_path = folder / "stock.json"
        obs_bytes = (json.dumps(observed, sort_keys=True) + "\n").encode("utf-8")
        stk_bytes = (json.dumps(stock, sort_keys=True) + "\n").encode("utf-8")
        obs_path.write_bytes(obs_bytes)
        stk_path.write_bytes(stk_bytes)
        return (
            obs_path,
            stk_path,
            sha256(obs_bytes).hexdigest(),
            sha256(stk_bytes).hexdigest(),
            obs_bytes,
            stk_bytes,
        )

    def _make_fake_render(self, bundle_out, *, delay=0.02, fail_name=None):
        lock = threading.Lock()
        state = {
            "active": 0,
            "max_active": 0,
            "calls": [],
            "full_reconcile_ready_on_all_calls": True,
        }

        def fake_render(observed, stock, out, *, pin, stock_pin):
            out = pathlib.Path(out)
            with lock:
                state["active"] += 1
                if state["active"] > state["max_active"]:
                    state["max_active"] = state["active"]
                if not (bundle_out / "full-reconciliation.json").is_file():
                    state["full_reconcile_ready_on_all_calls"] = False
                state["calls"].append({
                    "name": out.name,
                    "observed": pathlib.Path(observed),
                    "stock": pathlib.Path(stock),
                    "out": out,
                    "pin": pin,
                    "stock_pin": stock_pin,
                })
            try:
                if delay:
                    time.sleep(delay)
                if fail_name is not None and out.name == fail_name:
                    raise RuntimeError(f"simulated render failure for {out.name}")
                rec = reconcile_files(pathlib.Path(observed), pathlib.Path(stock), pin=pin, stock_pin=stock_pin)
                lines = paragraphs(rec)
                out.mkdir(mode=0o700)
                os.chmod(out, 0o700)
                rec_bytes = (json.dumps(rec, sort_keys=True) + "\n").encode("utf-8")
                (out / "reconciliation.json").write_bytes(rec_bytes)
                _write_minimal_odt(out / "report.odt", lines)
                odt_bytes = (out / "report.odt").read_bytes()
                reopen_bytes = ("\n".join(lines) + "\n").encode("utf-8")
                (out / "reopen.txt").write_bytes(reopen_bytes)
                summary = {
                    "status": "verified",
                    "sourceHashes": {"primary": pin, "secondary": stock_pin},
                    "odtSha256": sha256(odt_bytes).hexdigest(),
                    "reconciliationSha256": sha256(rec_bytes).hexdigest(),
                    "reopenSha256": sha256(reopen_bytes).hexdigest(),
                    "paragraphs": len(lines),
                    "totals": dict(rec["totals"]),
                    "convertSeconds": 0.01,
                    "reopenSeconds": 0.01,
                    "elapsedSeconds": 0.02,
                }
                (out / "result.json").write_text(json.dumps(summary, sort_keys=True) + "\n", encoding="utf-8")
                return summary
            finally:
                with lock:
                    state["active"] -= 1

        return state, fake_render

    def test_full_before_parts_coverage_hashes_lineage_and_concurrency_limit(self):
        observed, stock = _make_standard_300()
        obs_path, stk_path, pin, stock_pin, obs_bytes, stk_bytes = self._write_inputs(observed, stock)
        expected_global = reconcile(observed, stock)
        expected_global["sourceHashes"] = {"primary": pin, "secondary": stock_pin}

        out = self.base / "bundle-ok"
        state, fake_render = self._make_fake_render(out, delay=0.02)
        index = build_bundle(obs_path, stk_path, out, pin=pin, stock_pin=stock_pin, render=fake_render)

        # Full reconciliation happened before any render; concurrency capped at <=2
        self.assertTrue(state["full_reconcile_ready_on_all_calls"])
        self.assertEqual(len(state["calls"]), 6)
        self.assertLessEqual(state["max_active"], 2)
        self.assertGreaterEqual(state["max_active"], 1)

        # Private output dir, persisted full-reconciliation.json and index.json
        self.assertTrue(out.is_dir() and not out.is_symlink())
        self.assertEqual(os.stat(out).st_mode & 0o077, 0)
        full_rec = json.loads((out / "full-reconciliation.json").read_text(encoding="utf-8"))
        self.assertEqual(full_rec, expected_global)
        saved_index = json.loads((out / "index.json").read_text(encoding="utf-8"))
        self.assertEqual(index, saved_index)

        # Top-level index contract
        self.assertEqual(index["version"], 1)
        self.assertEqual(index["status"], "complete")
        self.assertEqual(index["errors"], [])
        self.assertEqual(index["inputHashes"], {"primary": pin, "secondary": stock_pin})
        self.assertEqual(index["totals"], expected_global["totals"])
        elapsed = index["elapsedSeconds"]
        self.assertTrue(isinstance(elapsed, (int, float)) and not isinstance(elapsed, bool))
        self.assertTrue(math.isfinite(elapsed) and elapsed >= 0)
        for forbidden in ("speedRatio", "humanRatio", "speedup", "costUsd"):
            self.assertNotIn(forbidden, index)

        # Six ordered report entries with exact artifact hashes and lineage
        reports = index["reports"]
        self.assertEqual([r["name"] for r in reports], REPORT_NAMES)
        calls_by_name = {c["name"]: c for c in state["calls"]}
        global_by_ref = {row["primaryRef"]: row for row in expected_global["rows"]}
        all_primary_refs = [f"P{i:03d}" for i in range(1, 301)]
        all_secondary_keys = sorted(r["sourceKey"] for r in stock["rows"])

        part_primary_seen = []
        part_secondary_seen = []
        for entry in reports:
            name = entry["name"]
            self.assertEqual(entry["path"], name)
            self.assertEqual(entry["status"], "verified")
            rdir = out / entry["path"]
            self.assertTrue(rdir.is_dir() and not rdir.is_symlink())
            self.assertEqual(set(entry["files"].keys()), ARTIFACT_NAMES)
            for fname, digest in entry["files"].items():
                self.assertEqual(digest, sha256((rdir / fname).read_bytes()).hexdigest())

            call = calls_by_name[name]
            if name == "full":
                self.assertEqual(entry["primaryRefs"], all_primary_refs)
                self.assertEqual(entry["secondaryRefs"], all_secondary_keys)
                self.assertEqual(entry["sourceHashes"], {"primary": pin, "secondary": stock_pin})
            else:
                self.assertEqual(len(entry["primaryRefs"]), 60)
                self.assertEqual(entry["primaryRefs"], sorted(entry["primaryRefs"]))
                self.assertEqual(entry["secondaryRefs"], sorted(entry["secondaryRefs"]))
                part_primary_seen.extend(entry["primaryRefs"])
                part_secondary_seen.extend(entry["secondaryRefs"])

                # Source lineage: derived part files under out/inputs/ match pinned hashes
                part_obs = out / "inputs" / f"{name}-observed.json"
                self.assertTrue(part_obs.is_file() and not part_obs.is_symlink())
                self.assertEqual(call["observed"].resolve(), part_obs.resolve())
                part_stk = call["stock"]
                self.assertTrue(part_stk.is_file() and not part_stk.is_symlink())
                self.assertEqual(part_stk.parent.resolve(), (out / "inputs").resolve())
                self.assertEqual(
                    entry["sourceHashes"],
                    {
                        "primary": sha256(part_obs.read_bytes()).hexdigest(),
                        "secondary": sha256(part_stk.read_bytes()).hexdigest(),
                    },
                )
                part_obs_json = json.loads(part_obs.read_text(encoding="utf-8"))
                self.assertEqual(part_obs_json["count"], 60)
                self.assertEqual(len(part_obs_json["rows"]), 60)

                # Local rows map 1-to-1 to global reconciliation rows with identical statuses
                part_rec = json.loads((rdir / "reconciliation.json").read_text(encoding="utf-8"))
                self.assertEqual(len(part_rec["rows"]), 60)
                for local_row, gref in zip(part_rec["rows"], entry["primaryRefs"]):
                    grow = global_by_ref[gref]
                    for field in ("seed", "code", "revision", "status", "secondaryRefs", "secondaryQuantity", "delta"):
                        self.assertEqual(local_row[field], grow[field], f"{name}/{gref} mismatch on {field}")

        # Exact partition coverage: every global primary ref and stock sourceKey covered once
        self.assertEqual(len(part_primary_seen), 300)
        self.assertEqual(sorted(part_primary_seen), all_primary_refs)
        self.assertEqual(len(part_secondary_seen), len(all_secondary_keys))
        self.assertEqual(sorted(part_secondary_seen), all_secondary_keys)

        # Inputs never mutated
        self.assertEqual(obs_path.read_bytes(), obs_bytes)
        self.assertEqual(stk_path.read_bytes(), stk_bytes)

    def test_duplicate_cross_part_key_and_shared_code_revisions_cannot_disappear(self):
        observed, stock = _make_cross_end_duplicate_300()
        obs_path, stk_path, pin, stock_pin, _, _ = self._write_inputs(observed, stock, name="dup-inputs")
        expected_global = reconcile(observed, stock)
        g_by_ref = {row["primaryRef"]: row for row in expected_global["rows"]}
        self.assertEqual(g_by_ref["P001"]["status"], "ambiguous")
        self.assertEqual(g_by_ref["P300"]["status"], "ambiguous")
        self.assertEqual(g_by_ref["P002"]["status"], "matched")
        self.assertEqual(g_by_ref["P299"]["status"], "wrong_revision")

        out = self.base / "bundle-dup"
        _, fake_render = self._make_fake_render(out, delay=0.0)
        index = build_bundle(obs_path, stk_path, out, pin=pin, stock_pin=stock_pin, render=fake_render)
        self.assertEqual(index["status"], "complete")

        part_entries = [r for r in index["reports"] if r["name"] != "full"]
        dup_owners = [e for e in part_entries if "P001" in e["primaryRefs"] or "P300" in e["primaryRefs"]]
        self.assertEqual(len(dup_owners), 1, "Duplicate exact keys P001 and P300 must stay in the same partition")
        dup_part = dup_owners[0]
        self.assertIn("P001", dup_part["primaryRefs"])
        self.assertIn("P300", dup_part["primaryRefs"])
        dup_rec = json.loads((out / dup_part["path"] / "reconciliation.json").read_text(encoding="utf-8"))
        for gref in ("P001", "P300"):
            local_row = dup_rec["rows"][dup_part["primaryRefs"].index(gref)]
            self.assertEqual(local_row["status"], "ambiguous")
            self.assertEqual(local_row["secondaryRefs"], ["S001"])

        rev_owners = [e for e in part_entries if "P002" in e["primaryRefs"] or "P299" in e["primaryRefs"]]
        self.assertEqual(len(rev_owners), 1, "Same-code revisions P002 and P299 must stay in the same partition")
        rev_part = rev_owners[0]
        rev_rec = json.loads((out / rev_part["path"] / "reconciliation.json").read_text(encoding="utf-8"))
        self.assertEqual(rev_rec["rows"][rev_part["primaryRefs"].index("P002")]["status"], "matched")
        self.assertEqual(rev_rec["rows"][rev_part["primaryRefs"].index("P299")]["status"], "wrong_revision")

    def test_no_overwrite_and_bad_pins_refuse_before_render(self):
        observed, stock = _make_standard_300()
        obs_path, stk_path, pin, stock_pin, obs_bytes, stk_bytes = self._write_inputs(observed, stock, name="guard-inputs")

        existing = self.base / "existing-bundle"
        existing.mkdir(mode=0o700)
        sentinel = existing / "keep.txt"
        sentinel.write_text("untouched", encoding="utf-8")
        state, fake_render = self._make_fake_render(existing, delay=0.0)
        with self.assertRaises((ValueError, OSError)):
            build_bundle(obs_path, stk_path, existing, pin=pin, stock_pin=stock_pin, render=fake_render)
        self.assertEqual(state["calls"], [])
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")

        sym_out = self.base / "sym-bundle"
        sym_out.symlink_to(existing, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            build_bundle(obs_path, stk_path, sym_out, pin=pin, stock_pin=stock_pin, render=fake_render)
        self.assertEqual(state["calls"], [])

        for label, p_arg, s_arg in (
            ("wrong-primary", "0" * 64, stock_pin),
            ("wrong-stock", pin, "f" * 64),
            ("uppercase-pin", pin.upper(), stock_pin),
        ):
            with self.subTest(case=label):
                target = self.base / f"bad-{label}"
                st, fn = self._make_fake_render(target, delay=0.0)
                with self.assertRaises((ValueError, OSError)):
                    build_bundle(obs_path, stk_path, target, pin=p_arg, stock_pin=s_arg, render=fn)
                self.assertEqual(st["calls"], [])
                self.assertFalse(os.path.lexists(target))

        self.assertEqual(obs_path.read_bytes(), obs_bytes)
        self.assertEqual(stk_path.read_bytes(), stk_bytes)

    def test_contradictory_totals_or_counts_fail_before_publication(self):
        observed, stock = _make_standard_300()
        primary, secondary, pin, stock_pin, _, _ = self._write_inputs(observed, stock)
        out = self.base / 'contradictory'
        _, render = self._make_fake_render(out, delay=0)

        def corrupt(obs, stk, folder, **pins):
            result = render(obs, stk, folder, **pins)
            if folder.name == 'full':
                result['totals']['matched'] += 1
            if folder.name == 'part-02':
                result['paragraphs'] += 1
            (folder / 'result.json').write_text(json.dumps(result), encoding='utf-8')
            return result

        index = build_bundle(primary, secondary, out, pin=pin, stock_pin=stock_pin, render=corrupt)
        self.assertEqual(index['status'], 'failed')
        self.assertEqual([e['name'] for e in index['reports'] if e['status'] == 'failed'], ['full', 'part-02'])

    def test_render_failure_marks_index_failed_and_preserves_errors(self):
        observed, stock = _make_standard_300()
        obs_path, stk_path, pin, stock_pin, _, _ = self._write_inputs(observed, stock, name="fail-inputs")
        out = self.base / "bundle-fail"
        _, fake_render = self._make_fake_render(out, delay=0.0, fail_name="part-03")

        returned = None
        try:
            returned = build_bundle(obs_path, stk_path, out, pin=pin, stock_pin=stock_pin, render=fake_render)
        except (RuntimeError, ValueError, OSError):
            pass

        index_path = out / "index.json"
        self.assertTrue(index_path.is_file() and not index_path.is_symlink())
        index = json.loads(index_path.read_text(encoding="utf-8"))
        if returned is not None:
            self.assertEqual(returned, index)

        self.assertEqual(index["status"], "failed")
        self.assertGreater(len(index["errors"]), 0)
        reports = {r["name"]: r for r in index["reports"]}
        self.assertEqual([r["name"] for r in index["reports"]], REPORT_NAMES)
        self.assertEqual(reports["part-03"]["status"], "failed")
        self.assertTrue(
            (isinstance(reports["part-03"].get("error"), str) and bool(reports["part-03"]["error"]))
            or any("part-03" in str(e) or "simulated render failure" in str(e) for e in index["errors"])
        )
        verified_count = sum(1 for r in index["reports"] if r["status"] == "verified")
        self.assertLess(verified_count, 6)


if __name__ == "__main__":
    unittest.main()
