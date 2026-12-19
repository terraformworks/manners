"""Stdlib unit tests for linux/catalog_revision.py (mocks render only; real bundle/reconcile)."""
from hashlib import sha256
import json
import math
import os
import pathlib
import random
import stat
import sys
import tempfile
import threading
import unittest
import zipfile
from xml.sax.saxutils import escape as xml_escape

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from catalog_bundle import build_bundle, partition_indices
from catalog_reconcile import reconcile_files
from catalog_report import paragraphs
from catalog_revision import revise_bundle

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
ARTIFACTS = ("report.odt", "reconciliation.json", "reopen.txt", "result.json")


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


def _snapshot_tree(root):
    snap = {}
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root).as_posix()
        if p.is_symlink():
            snap[rel] = ("symlink", os.readlink(p))
        elif p.is_file():
            snap[rel] = ("file", sha256(p.read_bytes()).hexdigest())
        elif p.is_dir():
            snap[rel] = ("dir", None)
    return snap


def _make_registers():
    # 300 primary rows (seeds 300..1), 299 unique codes (C298 has R01+R02 -> bin 0).
    # Index 0 (P001) uses code Z999-TARGET (qty 194) so alphabetical bin-packing puts S001 in part-05,
    # proving affectedPart is derived from code groups rather than hardcoded to part-01.
    obs_rows = [
        {"seed": 300, "code": "Z999-TARGET", "revision": "R01", "title": "Corrected Target Row", "quantity": 194}
    ]
    for i in range(1, 298):
        obs_rows.append({
            "seed": 300 - i,
            "code": f"C{i:03d}",
            "revision": "R01",
            "title": f"Part {i:03d}",
            "quantity": 10 + (i % 7),
        })
    obs_rows.append({"seed": 2, "code": "C298", "revision": "R01", "title": "Shared Code Rev 1", "quantity": 12})
    obs_rows.append({"seed": 1, "code": "C298", "revision": "R02", "title": "Shared Code Rev 2", "quantity": 15})
    observed = {"count": 300, "rows": obs_rows}

    # 305 stock rows: S001 has qty 201 (delta +7 vs primary 194); plus missing, wrong_rev, dup, 5 extras.
    old_rows = []
    for i, row in enumerate(obs_rows):
        skey = f"S{i + 1:03d}"
        if i == 0:
            old_rows.append({"sourceKey": "S001", "code": row["code"], "revision": row["revision"], "quantity": 201})
        elif i == 1:
            continue
        elif i == 2:
            old_rows.append({"sourceKey": skey, "code": row["code"], "revision": "STALE-" + row["revision"], "quantity": row["quantity"]})
        elif i == 3:
            old_rows.append({"sourceKey": skey, "code": row["code"], "revision": row["revision"], "quantity": row["quantity"]})
            old_rows.append({"sourceKey": f"{skey}-DUP", "code": row["code"], "revision": row["revision"], "quantity": row["quantity"] + 1})
        else:
            old_rows.append({"sourceKey": skey, "code": row["code"], "revision": row["revision"], "quantity": row["quantity"]})
    for k in range(5):
        old_rows.append({"sourceKey": f"X{k + 1:02d}", "code": f"EXTRA-U{k:02d}", "revision": "R00", "quantity": 11})

    new_rows = [
        dict(r, quantity=194) if r["sourceKey"] == "S001" else dict(r)
        for r in old_rows
    ]
    random.Random(29).shuffle(new_rows)  # different row order, same sourceKey set

    old_stock = {"version": 1, "source": "Synthetic stock register", "rows": old_rows}
    new_stock = {"version": 1, "source": "Synthetic stock register", "rows": new_rows}
    return observed, old_stock, new_stock


def _make_fake_render(*, fail_name=None):
    lock = threading.Lock()
    state = {"active": 0, "max_active": 0, "calls": []}

    def fake_render(observed, stock, out, *, pin, stock_pin):
        out = pathlib.Path(out)
        with lock:
            state["active"] += 1
            state["max_active"] = max(state["max_active"], state["active"])
            state["calls"].append({
                "name": out.name,
                "observed": pathlib.Path(observed),
                "stock": pathlib.Path(stock),
                "out": out,
                "pin": pin,
                "stock_pin": stock_pin,
            })
        try:
            if fail_name is not None and out.name == fail_name:
                raise RuntimeError(f"simulated render error in {out.name}")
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


class CatalogRevisionTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="catalog-revision-")
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _build_baseline(self, name="baseline"):
        folder = self.base / name
        folder.mkdir(mode=0o700)
        os.chmod(folder, 0o700)
        observed, old_stock, new_stock = _make_registers()
        obs_path = folder / "observed.json"
        old_stk_path = folder / "old-stock.json"
        new_stk_path = folder / "new-stock.json"
        for p, payload in ((obs_path, observed), (old_stk_path, old_stock), (new_stk_path, new_stock)):
            p.write_bytes((json.dumps(payload, sort_keys=True) + "\n").encode("utf-8"))

        pin = sha256(obs_path.read_bytes()).hexdigest()
        old_stock_pin = sha256(old_stk_path.read_bytes()).hexdigest()
        new_stock_pin = sha256(new_stk_path.read_bytes()).hexdigest()

        old_bundle = folder / "old-bundle"
        _, base_render = _make_fake_render()
        old_index = build_bundle(obs_path, old_stk_path, old_bundle, pin=pin, stock_pin=old_stock_pin, render=base_render)
        self.assertEqual(old_index["status"], "complete")
        index_pin = sha256((old_bundle / "index.json").read_bytes()).hexdigest()

        # Sanity-check our fixture puts index 0 (Z999-TARGET / S001) into part-05.
        bins = partition_indices(observed)
        self.assertIn(0, bins[4])

        return {
            "folder": folder,
            "observed": obs_path,
            "old_stock": old_stk_path,
            "new_stock": new_stk_path,
            "old_bundle": old_bundle,
            "old_index": old_index,
            "pin": pin,
            "old_stock_pin": old_stock_pin,
            "new_stock_pin": new_stock_pin,
            "index_pin": index_pin,
        }

    def test_revise_bundle_two_renders_four_copies_no_hardlinks_and_unchanged_baseline(self):
        fx = self._build_baseline("ok")
        old_tree_before = _snapshot_tree(fx["old_bundle"])
        obs_before = fx["observed"].read_bytes()
        old_stk_before = fx["old_stock"].read_bytes()
        new_stk_before = fx["new_stock"].read_bytes()

        out = self.base / "revised-ok"
        state, rev_render = _make_fake_render()
        manifest = revise_bundle(
            fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], out,
            pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
            index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
            render=rev_render,
        )

        # Exactly 2 render calls (full + affected part-05); <=2 concurrent
        self.assertEqual(len(state["calls"]), 2)
        self.assertEqual({c["name"] for c in state["calls"]}, {"full", "part-05"})
        self.assertLessEqual(state["max_active"], 2)

        # Private output dir and persisted revision.json contract
        self.assertTrue(out.is_dir() and not out.is_symlink())
        self.assertEqual(os.stat(out).st_mode & 0o077, 0)
        saved_manifest = json.loads((out / "revision.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest, saved_manifest)
        self.assertEqual(manifest["version"], 1)
        self.assertEqual(manifest["status"], "verified")
        self.assertEqual(
            manifest["inputHashes"],
            {
                "primary": fx["pin"],
                "oldStock": fx["old_stock_pin"],
                "newStock": fx["new_stock_pin"],
                "oldIndex": fx["index_pin"],
            },
        )
        self.assertEqual(
            manifest["correction"],
            {"sourceKey": "S001", "code": "Z999-TARGET", "revision": "R01", "before": 201, "after": 194},
        )
        self.assertEqual(manifest["affectedPart"], "part-05")
        self.assertEqual(manifest["rerendered"], ["full", "part-05"])
        self.assertEqual(manifest["reused"], ["part-01", "part-02", "part-03", "part-04"])
        self.assertEqual(manifest["renderCalls"], 2)
        self.assertEqual(manifest["reuseCopies"], 4)
        self.assertEqual(manifest["indexSha256"], sha256((out / "index.json").read_bytes()).hexdigest())
        self.assertEqual(manifest["errors"], [])
        elapsed = manifest["elapsedSeconds"]
        self.assertTrue(isinstance(elapsed, (int, float)) and not isinstance(elapsed, bool))
        self.assertTrue(math.isfinite(elapsed) and elapsed >= 0)
        for forbidden in ("speedRatio", "humanRatio", "speedup", "costUsd"):
            self.assertNotIn(forbidden, manifest)

        # Complete index with +1 matched, -1 exceptions, stock total -7, unused unchanged
        new_index = json.loads((out / "index.json").read_text(encoding="utf-8"))
        old_totals, new_totals = fx["old_index"]["totals"], new_index["totals"]
        self.assertEqual(new_index["status"], "complete")
        self.assertEqual(new_index["errors"], [])
        self.assertEqual(new_totals["primaryRows"], 300)
        self.assertEqual(new_totals["secondaryRows"], 305)
        self.assertEqual(new_totals["matched"], old_totals["matched"] + 1)
        self.assertEqual(new_totals["exceptions"], old_totals["exceptions"] - 1)
        self.assertEqual(new_totals["unusedSecondary"], old_totals["unusedSecondary"])
        self.assertEqual(new_totals["secondaryQuantity"], old_totals["secondaryQuantity"] - 7)

        # Four reused parts: exact byte copy, distinct inodes, nlink == 1, no symlinks, matching hashes
        old_by_name = {r["name"]: r for r in fx["old_index"]["reports"]}
        new_by_name = {r["name"]: r for r in new_index["reports"]}
        for part in ("part-01", "part-02", "part-03", "part-04"):
            for fname in ARTIFACTS:
                old_f = fx["old_bundle"] / part / fname
                new_f = out / part / fname
                self.assertEqual(new_f.read_bytes(), old_f.read_bytes(), f"{part}/{fname} bytes differ")
                old_st, new_st = os.lstat(old_f), os.lstat(new_f)
                self.assertTrue(stat.S_ISREG(new_st.st_mode))
                self.assertEqual(new_st.st_nlink, 1, f"{part}/{fname} must not be hardlinked")
                self.assertEqual(old_st.st_nlink, 1, f"old {part}/{fname} link count changed")
                self.assertNotEqual((new_st.st_dev, new_st.st_ino), (old_st.st_dev, old_st.st_ino))
                self.assertEqual(new_by_name[part]["files"][fname], old_by_name[part]["files"][fname])

        # Rerendered reports reflect S001 now matched (194, delta 0)
        full_rec = json.loads((out / "full" / "reconciliation.json").read_text(encoding="utf-8"))
        p001 = next(r for r in full_rec["rows"] if r["primaryRef"] == "P001")
        self.assertEqual(p001["status"], "matched")
        self.assertEqual(p001["secondaryQuantity"], 194)
        self.assertEqual(p001["delta"], 0)
        self.assertNotEqual(
            (out / "full" / "report.odt").read_bytes(),
            (fx["old_bundle"] / "full" / "report.odt").read_bytes(),
        )

        # Baseline bundle and all input files are byte-for-byte unchanged
        self.assertEqual(_snapshot_tree(fx["old_bundle"]), old_tree_before)
        self.assertEqual(fx["observed"].read_bytes(), obs_before)
        self.assertEqual(fx["old_stock"].read_bytes(), old_stk_before)
        self.assertEqual(fx["new_stock"].read_bytes(), new_stk_before)

    def test_tampered_old_artifact_refuses_before_render_never_falls_back(self):
        # Case 1: corrupt one byte of untouched reused artifact while keeping index_pin unchanged
        fx1 = self._build_baseline("tamper-bytes")
        victim = fx1["old_bundle"] / "part-02" / "report.odt"
        raw = bytearray(victim.read_bytes())
        raw[-1] ^= 0xFF
        victim.write_bytes(bytes(raw))
        out1 = self.base / "rev-tamper-bytes"
        st1, fn1 = _make_fake_render()
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx1["observed"], fx1["old_stock"], fx1["old_bundle"], fx1["new_stock"], out1,
                pin=fx1["pin"], old_stock_pin=fx1["old_stock_pin"],
                index_pin=fx1["index_pin"], stock_pin=fx1["new_stock_pin"],
                render=fn1,
            )
        self.assertEqual(st1["calls"], [])
        self.assertFalse(os.path.lexists(out1))

        # Case 2: symlink replacing an old artifact must refuse before render
        fx2 = self._build_baseline("tamper-symlink")
        outside = self.base / "outside-reopen.txt"
        reopen = fx2["old_bundle"] / "part-01" / "reopen.txt"
        outside.write_bytes(reopen.read_bytes())
        reopen.unlink()
        reopen.symlink_to(outside)
        out2 = self.base / "rev-tamper-symlink"
        st2, fn2 = _make_fake_render()
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx2["observed"], fx2["old_stock"], fx2["old_bundle"], fx2["new_stock"], out2,
                pin=fx2["pin"], old_stock_pin=fx2["old_stock_pin"],
                index_pin=fx2["index_pin"], stock_pin=fx2["new_stock_pin"],
                render=fn2,
            )
        self.assertEqual(st2["calls"], [])
        self.assertFalse(os.path.lexists(out2))

        # Case 3: hardlinked old artifact (nlink > 1) must refuse before render
        fx3 = self._build_baseline("tamper-hardlink")
        alias = self.base / "hardlink-alias.json"
        os.link(fx3["old_bundle"] / "part-03" / "result.json", alias)
        out3 = self.base / "rev-tamper-hardlink"
        st3, fn3 = _make_fake_render()
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx3["observed"], fx3["old_stock"], fx3["old_bundle"], fx3["new_stock"], out3,
                pin=fx3["pin"], old_stock_pin=fx3["old_stock_pin"],
                index_pin=fx3["index_pin"], stock_pin=fx3["new_stock_pin"],
                render=fn3,
            )
        self.assertEqual(st3["calls"], [])
        self.assertFalse(os.path.lexists(out3))

    def test_pins_no_overwrite_and_path_guards_refuse_before_render(self):
        fx = self._build_baseline("guards")
        old_tree_before = _snapshot_tree(fx["old_bundle"])

        # Existing output dir preserved, zero renders
        existing = self.base / "existing-rev"
        existing.mkdir(mode=0o700)
        sentinel = existing / "keep.txt"
        sentinel.write_text("untouched", encoding="utf-8")
        st, fn = _make_fake_render()
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], existing,
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
                render=fn,
            )
        self.assertEqual(st["calls"], [])
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")

        # out inside old_bundle must be refused
        nested = fx["old_bundle"] / "nested-out"
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], nested,
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
                render=fn,
            )
        self.assertEqual(st["calls"], [])
        self.assertFalse(os.path.lexists(nested))

        # Symlink old_bundle and symlink out refused
        sym_old = self.base / "sym-old-bundle"
        sym_old.symlink_to(fx["old_bundle"], target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx["observed"], fx["old_stock"], sym_old, fx["new_stock"], self.base / "out-sym-old",
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
                render=fn,
            )
        sym_out = self.base / "sym-rev-out"
        sym_out.symlink_to(existing, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            revise_bundle(
                fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], sym_out,
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
                render=fn,
            )
        self.assertEqual(st["calls"], [])

        # Wrong/uppercase pins refuse before output or render
        bad_pins = (
            ("wrong-primary", "0" * 64, fx["old_stock_pin"], fx["index_pin"], fx["new_stock_pin"]),
            ("wrong-old-stock", fx["pin"], "0" * 64, fx["index_pin"], fx["new_stock_pin"]),
            ("wrong-index", fx["pin"], fx["old_stock_pin"], "0" * 64, fx["new_stock_pin"]),
            ("wrong-new-stock", fx["pin"], fx["old_stock_pin"], fx["index_pin"], "0" * 64),
            ("uppercase-index", fx["pin"], fx["old_stock_pin"], fx["index_pin"].upper(), fx["new_stock_pin"]),
        )
        for label, p_arg, os_arg, i_arg, ns_arg in bad_pins:
            with self.subTest(pin_case=label):
                target = self.base / f"bad-{label}"
                with self.assertRaises((ValueError, OSError)):
                    revise_bundle(
                        fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], target,
                        pin=p_arg, old_stock_pin=os_arg, index_pin=i_arg, stock_pin=ns_arg,
                        render=fn,
                    )
                self.assertFalse(os.path.lexists(target))
        self.assertEqual(st["calls"], [])

        # Non-resolving / no-op correction (passing old_stock as new_stock) refused before render
        noop_out = self.base / "noop-out"
        with self.assertRaises(ValueError):
            revise_bundle(
                fx["observed"], fx["old_stock"], fx["old_bundle"], fx["old_stock"], noop_out,
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["old_stock_pin"],
                render=fn,
            )
        self.assertEqual(st["calls"], [])
        self.assertFalse(os.path.lexists(noop_out))
        self.assertEqual(_snapshot_tree(fx["old_bundle"]), old_tree_before)

    def test_render_failure_marks_revision_failed_not_verified(self):
        fx = self._build_baseline("render-fail")
        old_tree_before = _snapshot_tree(fx["old_bundle"])
        out = self.base / "rev-render-fail"
        _, fail_render = _make_fake_render(fail_name="part-05")

        returned = None
        try:
            returned = revise_bundle(
                fx["observed"], fx["old_stock"], fx["old_bundle"], fx["new_stock"], out,
                pin=fx["pin"], old_stock_pin=fx["old_stock_pin"],
                index_pin=fx["index_pin"], stock_pin=fx["new_stock_pin"],
                render=fail_render,
            )
        except (RuntimeError, ValueError, OSError):
            pass

        if returned is not None:
            self.assertEqual(returned["status"], "failed")
            self.assertGreater(len(returned["errors"]), 0)
        rev_path = out / "revision.json"
        if rev_path.is_file():
            saved = json.loads(rev_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["status"], "failed")
            self.assertGreater(len(saved["errors"]), 0)
            if returned is not None:
                self.assertEqual(returned, saved)
        idx_path = out / "index.json"
        if idx_path.is_file():
            idx = json.loads(idx_path.read_text(encoding="utf-8"))
            self.assertEqual(idx["status"], "failed")
        self.assertEqual(_snapshot_tree(fx["old_bundle"]), old_tree_before)


if __name__ == "__main__":
    unittest.main()
