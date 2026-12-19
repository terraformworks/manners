"""Independent stdlib unit tests for linux/catalog_bundle_exam.py (300-row bundle, no Office/producer truth)."""
import copy
from hashlib import sha256
import json
import os
import pathlib
import random
import shutil
import sys
import tempfile
import unittest
from unittest import mock
from xml.sax.saxutils import escape as xml_escape
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from catalog_bundle_exam import grade_bundle, run_exam

ODT_MIME = b'application/vnd.oasis.opendocument.text'
ODT_MANIFEST = (
    b'<?xml version="1.0" encoding="UTF-8"?>'
    b'<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" '
    b'manifest:version="1.2">'
    b'<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>'
    b'<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
    b'</manifest:manifest>'
)
ODT_NS = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"'
)


def _make_observed_300():
    """300 rows (seeds 300..1), 299 unique codes / 300 unique keys (CAT-PAIR spans indices 0 and 250)."""
    rows = []
    for i in range(300):
        num = i + 1
        if i == 0:
            code, rev = 'CAT-PAIR', 'R01'
        elif i == 250:
            code, rev = 'CAT-PAIR', 'R02'
        else:
            code, rev = f'CAT-{num:03d}', f'R{(i % 9) + 1:02d}'
        rows.append({
            'seed': 300 - i,
            'code': code,
            'revision': rev,
            'title': f'Bundle Part {num:03d}',
            'quantity': 10 + i,
        })
    return {'count': 300, 'verified': 300, 'reopenLookups': 0, 'rows': rows}


def _partition_indices(observed):
    groups = {}
    for idx, row in enumerate(observed['rows']):
        groups.setdefault(row['code'], []).append(idx)
    ordered = sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    bins = [[] for _ in range(5)]
    for _code, idxs in ordered:
        for bucket in bins:
            if len(bucket) + len(idxs) <= 60:
                bucket.extend(idxs)
                break
        else:
            raise AssertionError('Could not pack code groups into 5 bins of 60')
    for bucket in bins:
        bucket.sort()
    return bins


def _extra_code(part_idx):
    for k in range(256):
        code = f'EXTRA-B{part_idx + 1:02d}-{k}'
        if sha256(code.encode('utf-8')).digest()[0] % 5 == part_idx:
            return code
    raise AssertionError(f'No EXTRA code found for partition {part_idx}')


def _make_stock_305(observed, bins):
    rows = observed['rows']
    counts = {}
    for row in rows:
        counts[row['code']] = counts.get(row['code'], 0) + 1

    qty_set, omit_set, stale_set, dup_set = set(), set(), set(), set()
    for bucket in bins:
        singles = [idx for idx in bucket if counts[rows[idx]['code']] == 1]
        qty_set.add(singles[0])
        omit_set.add(singles[1])
        stale_set.add(singles[2])
        dup_set.add(singles[3])

    stock = []
    for idx, row in enumerate(rows):
        if idx in omit_set:
            continue
        item = {
            'sourceKey': f'S{idx + 1:03d}',
            'code': row['code'],
            'revision': 'STALE-' + row['revision'] if idx in stale_set else row['revision'],
            'quantity': row['quantity'] + 7 if idx in qty_set else row['quantity'],
        }
        stock.append(item)
        if idx in dup_set:
            stock.append({
                'sourceKey': f'S{idx + 1:03d}-DUP',
                'code': row['code'],
                'revision': row['revision'],
                'quantity': row['quantity'] + 1,
            })
    for p in range(5):
        stock.append({
            'sourceKey': f'X{p + 1:02d}',
            'code': _extra_code(p),
            'revision': 'R00',
            'quantity': 11,
        })
    random.Random(17).shuffle(stock)
    return {'version': 1, 'source': 'Synthetic stock register', 'rows': stock}


def _reconcile_independent(observed, stock, pin, stock_pin):
    by_exact, by_code, sec_by_key = {}, {}, {}
    for row in stock['rows']:
        sec = {
            'sourceKey': row['sourceKey'],
            'code': row['code'],
            'revision': row['revision'],
            'quantity': row['quantity'],
            'primaryRefs': [],
            'used': False,
        }
        sec_by_key[row['sourceKey']] = sec
        by_exact.setdefault((row['code'], row['revision']), []).append(sec)
        by_code.setdefault(row['code'], []).append(sec)

    primary_rows, matched, exceptions = [], [], []
    for i, row in enumerate(observed['rows'], 1):
        pref = f'P{i:03d}'
        exact = sorted(by_exact.get((row['code'], row['revision']), ()), key=lambda r: r['sourceKey'])
        same_code = sorted(by_code.get(row['code'], ()), key=lambda r: r['sourceKey'])
        if len(exact) == 1:
            sec = exact[0]
            sec['primaryRefs'].append(pref)
            sec['used'] = True
            sq = sec['quantity']
            delta = sq - row['quantity']
            status = 'matched' if delta == 0 else 'quantity'
            srefs = [sec['sourceKey']]
        elif len(exact) > 1:
            for sec in exact:
                sec['primaryRefs'].append(pref)
            status, srefs, sq, delta = 'ambiguous', [s['sourceKey'] for s in exact], None, None
        elif same_code:
            for sec in same_code:
                sec['primaryRefs'].append(pref)
            status, srefs, sq, delta = 'wrong_revision', [s['sourceKey'] for s in same_code], None, None
        else:
            status, srefs, sq, delta = 'missing', [], None, None

        (matched if status == 'matched' else exceptions).append(pref)
        primary_rows.append({
            'primaryRef': pref,
            'seed': row['seed'],
            'code': row['code'],
            'revision': row['revision'],
            'title': row['title'],
            'primaryQuantity': row['quantity'],
            'status': status,
            'secondaryRefs': srefs,
            'secondaryQuantity': sq,
            'delta': delta,
        })

    secondary = [sec_by_key[k] for k in sorted(sec_by_key)]
    for sec in secondary:
        sec['primaryRefs'].sort()
    unused = [s['sourceKey'] for s in secondary if not s['used']]
    return {
        'sourceHashes': {'primary': pin, 'secondary': stock_pin},
        'matched': matched,
        'exceptions': exceptions,
        'rows': primary_rows,
        'secondary': secondary,
        'unusedSecondary': unused,
        'totals': {
            'primaryRows': len(primary_rows),
            'secondaryRows': len(secondary),
            'matched': len(matched),
            'exceptions': len(exceptions),
            'unusedSecondary': len(unused),
            'primaryQuantity': sum(r['primaryQuantity'] for r in primary_rows),
            'secondaryQuantity': sum(s['quantity'] for s in secondary),
        },
    }


def _paragraphs(rec):
    def p_line(row):
        sq = '-' if row['secondaryQuantity'] is None else str(row['secondaryQuantity'])
        delta = '-' if row['delta'] is None else str(row['delta'])
        refs = ','.join(row['secondaryRefs']) if row['secondaryRefs'] else '-'
        return (
            f"{row['primaryRef']} | {row['code']}@{row['revision']} | {row['status']} | "
            f"browser={row['primaryQuantity']} | stock={sq} | delta={delta} | "
            f"stock refs={refs} | {row['title']}"
        )

    def s_line(sec):
        refs = ','.join(sec['primaryRefs']) if sec['primaryRefs'] else '-'
        state = 'used' if sec['used'] else 'unused'
        return f"{sec['sourceKey']} | {sec['code']}@{sec['revision']} | quantity={sec['quantity']} | browser refs={refs} | {state}"

    t, h = rec['totals'], rec['sourceHashes']
    by_ref = {r['primaryRef']: r for r in rec['rows']}
    by_key = {s['sourceKey']: s for s in rec['secondary']}
    return [
        'Synthetic stock register reconciliation',
        (
            f"Browser rows: {t['primaryRows']} | Stock rows: {t['secondaryRows']} | "
            f"Matched: {t['matched']} | Exceptions: {t['exceptions']} | "
            f"Unused stock rows: {t['unusedSecondary']}"
        ),
        f"Quantity totals (all rows): browser={t['primaryQuantity']} | stock={t['secondaryQuantity']}",
        f"Browser SHA-256: {h['primary']}",
        f"Stock SHA-256: {h['secondary']}",
        'Exceptions',
        *([p_line(by_ref[ref]) for ref in rec['exceptions']] or ['None']),
        'Unused stock rows',
        *([s_line(by_key[k]) for k in rec['unusedSecondary']] or ['None']),
        'Key-by-key reconciliation',
        *[p_line(r) for r in rec['rows']],
        'Stock row accountability',
        *[s_line(s) for s in rec['secondary']],
    ]


def _write_odt(path, paragraphs):
    body = ''.join(f'<text:p>{xml_escape(p)}</text:p>' for p in paragraphs)
    content = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<office:document-content {ODT_NS} office:version="1.2">'
        f'<office:body><office:text>{body}</office:text></office:body>'
        f'</office:document-content>'
    ).encode('utf-8')
    with zipfile.ZipFile(path, 'w') as zf:
        zf.writestr('mimetype', ODT_MIME, compress_type=zipfile.ZIP_STORED)
        zf.writestr('META-INF/manifest.xml', ODT_MANIFEST, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr('content.xml', content, compress_type=zipfile.ZIP_DEFLATED)


def _write_report(report_dir, rec, *, paragraphs=None, extra_result=None):
    report_dir.mkdir(mode=0o700, exist_ok=True)
    os.chmod(report_dir, 0o700)
    paras = _paragraphs(rec) if paragraphs is None else paragraphs
    rec_bytes = (json.dumps(rec, sort_keys=True) + '\n').encode('utf-8')
    (report_dir / 'reconciliation.json').write_bytes(rec_bytes)
    _write_odt(report_dir / 'report.odt', paras)
    odt_bytes = (report_dir / 'report.odt').read_bytes()
    reopen_bytes = ('\n'.join(paras) + '\n').encode('utf-8')
    (report_dir / 'reopen.txt').write_bytes(reopen_bytes)

    files = {
        'report.odt': sha256(odt_bytes).hexdigest(),
        'reconciliation.json': sha256(rec_bytes).hexdigest(),
        'reopen.txt': sha256(reopen_bytes).hexdigest(),
    }
    result = {
        'status': 'verified',
        'paragraphs': len(paras),
        'totals': dict(rec['totals']),
        'sourceHashes': dict(rec['sourceHashes']),
        'odtSha256': files['report.odt'],
        'reconciliationSha256': files['reconciliation.json'],
        'reopenSha256': files['reopen.txt'],
        'elapsedSeconds': 0.9,
        'convertSeconds': 0.45,
        'reopenSeconds': 0.35,
    }
    if extra_result:
        result.update(extra_result)
    res_bytes = (json.dumps(result, sort_keys=True) + '\n').encode('utf-8')
    (report_dir / 'result.json').write_bytes(res_bytes)
    files['result.json'] = sha256(res_bytes).hexdigest()
    return files


class CatalogBundleExamTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='catalog-bundle-exam-')
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _fresh_bundle(self, name):
        case_dir = self.base / name
        case_dir.mkdir(mode=0o700)
        os.chmod(case_dir, 0o700)

        obs = _make_observed_300()
        bins = _partition_indices(obs)
        stock = _make_stock_305(obs, bins)

        obs_path = case_dir / 'observed.json'
        stock_path = case_dir / 'stock.json'
        obs_bytes = (json.dumps(obs, sort_keys=True) + '\n').encode('utf-8')
        stock_bytes = (json.dumps(stock, sort_keys=True) + '\n').encode('utf-8')
        obs_path.write_bytes(obs_bytes)
        stock_path.write_bytes(stock_bytes)
        pin = sha256(obs_bytes).hexdigest()
        stock_pin = sha256(stock_bytes).hexdigest()

        bundle = case_dir / 'bundle'
        bundle.mkdir(mode=0o700)
        os.chmod(bundle, 0o700)
        inputs_dir = bundle / 'inputs'
        inputs_dir.mkdir(mode=0o700)
        os.chmod(inputs_dir, 0o700)

        full_rec = _reconcile_independent(obs, stock, pin, stock_pin)
        (bundle / 'full-reconciliation.json').write_bytes(
            (json.dumps(full_rec, sort_keys=True) + '\n').encode('utf-8')
        )
        full_files = _write_report(bundle / 'full', full_rec)

        code_owner = {}
        for p, bucket in enumerate(bins):
            for idx in bucket:
                code_owner[obs['rows'][idx]['code']] = p
        part_stocks = [[] for _ in range(5)]
        for srow in stock['rows']:
            owner = code_owner.get(srow['code'])
            if owner is None:
                owner = sha256(srow['code'].encode('utf-8')).digest()[0] % 5
            part_stocks[owner].append(srow)

        entries = [{
            'name': 'full',
            'path': 'full',
            'primaryRefs': [f'P{i:03d}' for i in range(1, 301)],
            'secondaryRefs': [s['sourceKey'] for s in full_rec['secondary']],
            'sourceHashes': {'primary': pin, 'secondary': stock_pin},
            'status': 'verified',
            'files': full_files,
        }]
        part_recs = {}
        for p, bucket in enumerate(bins):
            pname = f'part-{p + 1:02d}'
            p_obs = {'count': 60, 'rows': [obs['rows'][idx] for idx in bucket]}
            p_stock = {'version': 1, 'source': 'Synthetic stock register', 'rows': part_stocks[p]}
            p_obs_bytes = (json.dumps(p_obs, sort_keys=True) + '\n').encode('utf-8')
            p_stock_bytes = (json.dumps(p_stock, sort_keys=True) + '\n').encode('utf-8')
            (inputs_dir / f'{pname}-observed.json').write_bytes(p_obs_bytes)
            (inputs_dir / f'{pname}-stock.json').write_bytes(p_stock_bytes)
            p_pin = sha256(p_obs_bytes).hexdigest()
            p_stock_pin = sha256(p_stock_bytes).hexdigest()

            p_rec = _reconcile_independent(p_obs, p_stock, p_pin, p_stock_pin)
            part_recs[pname] = p_rec
            p_files = _write_report(bundle / pname, p_rec)
            entries.append({
                'name': pname,
                'path': pname,
                'primaryRefs': [f'P{idx + 1:03d}' for idx in bucket],
                'secondaryRefs': [s['sourceKey'] for s in p_rec['secondary']],
                'sourceHashes': {'primary': p_pin, 'secondary': p_stock_pin},
                'status': 'verified',
                'files': p_files,
            })

        index = {
            'version': 1,
            'status': 'complete',
            'inputHashes': {'primary': pin, 'secondary': stock_pin},
            'totals': full_rec['totals'],
            'elapsedSeconds': 4.25,
            'reports': entries,
            'errors': [],
        }
        (bundle / 'index.json').write_bytes((json.dumps(index, sort_keys=True) + '\n').encode('utf-8'))
        return {
            'dir': case_dir,
            'obs_path': obs_path,
            'stock_path': stock_path,
            'pin': pin,
            'stock_pin': stock_pin,
            'bundle': bundle,
            'index': index,
            'part_recs': part_recs,
            'bins': bins,
        }

    def _assert_invalid(self, fx, *, pin=None, stock_pin=None):
        res = grade_bundle(
            fx['obs_path'], fx['stock_path'], fx['bundle'],
            pin=fx['pin'] if pin is None else pin,
            stock_pin=fx['stock_pin'] if stock_pin is None else stock_pin,
        )
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), False, f'expected invalid: {res!r}')
        self.assertIsInstance(res.get('errors'), list)
        self.assertGreater(len(res['errors']), 0)
        return res

    def test_positive_closed_300_bundle_with_code_pair_passes_readonly(self):
        fx = self._fresh_bundle('valid-300')
        # Verify our synthetic fixture actually co-locates the split-index CAT-PAIR (0 and 250).
        self.assertIn(0, fx['bins'][0])
        self.assertIn(250, fx['bins'][0])
        self.assertEqual(fx['index']['totals']['matched'], 280)
        self.assertEqual(fx['index']['totals']['exceptions'], 20)
        self.assertEqual(fx['index']['totals']['unusedSecondary'], 20)
        self.assertEqual(fx['index']['totals']['secondaryRows'], 305)

        before = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        res = grade_bundle(
            fx['obs_path'], fx['stock_path'], fx['bundle'],
            pin=fx['pin'], stock_pin=fx['stock_pin'],
        )
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), True, f'expected valid: {res!r}')
        self.assertEqual(res.get('errors'), [])
        after = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        self.assertEqual(before, after)

    def test_rejects_swapped_partition_odt_even_when_index_and_result_repinned(self):
        fx = self._fresh_bundle('swap-odt')
        p1_odt = (fx['bundle'] / 'part-01' / 'report.odt').read_bytes()
        p2_dir = fx['bundle'] / 'part-02'
        (p2_dir / 'report.odt').write_bytes(p1_odt)

        res_p2 = json.loads((p2_dir / 'result.json').read_text(encoding='utf-8'))
        res_p2['odtSha256'] = sha256(p1_odt).hexdigest()
        res_p2_bytes = (json.dumps(res_p2, sort_keys=True) + '\n').encode('utf-8')
        (p2_dir / 'result.json').write_bytes(res_p2_bytes)

        idx = copy.deepcopy(fx['index'])
        idx['reports'][2]['files']['report.odt'] = res_p2['odtSha256']
        idx['reports'][2]['files']['result.json'] = sha256(res_p2_bytes).hexdigest()
        (fx['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx)

    def test_rejects_removed_required_outputs(self):
        # Missing one partition ODT
        fx_odt = self._fresh_bundle('missing-odt')
        (fx_odt['bundle'] / 'part-03' / 'report.odt').unlink()
        self._assert_invalid(fx_odt)

        # Missing one partition entry & directory (5 reports instead of 6)
        fx_part = self._fresh_bundle('missing-part')
        shutil.rmtree(fx_part['bundle'] / 'part-05')
        idx = copy.deepcopy(fx_part['index'])
        idx['reports'] = idx['reports'][:-1]
        (fx_part['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_part)

        # Missing full-reconciliation.json
        fx_full = self._fresh_bundle('missing-full-rec')
        (fx_full['bundle'] / 'full-reconciliation.json').unlink()
        self._assert_invalid(fx_full)

    def test_rejects_rehashed_contradictory_receipts(self):
        fx = self._fresh_bundle('summary')
        directory = fx['bundle'] / 'part-01'
        rec = fx['part_recs']['part-01']
        for change in ({'status': 'failed'}, {'paragraphs': 0}, {'paragraphs': 138.0},
                       {'totals': dict(rec['totals'], matched=60, exceptions=0)}):
            with self.subTest(change=change):
                fx['index']['reports'][1]['files'] = _write_report(directory, rec, extra_result=change)
                (fx['bundle'] / 'index.json').write_text(json.dumps(fx['index']), encoding='utf-8')
                self._assert_invalid(fx)

    def test_rejects_wrong_status_in_partition_or_index(self):
        # Partition misclassifies its ambiguous row as matched, with repinned ODT/reopen/result/index + pass flag.
        fx_amb = self._fresh_bundle('wrong-status-part')
        rec = copy.deepcopy(fx_amb['part_recs']['part-01'])
        amb_row = next(r for r in rec['rows'] if r['status'] == 'ambiguous')
        chosen = amb_row['secondaryRefs'][0]
        amb_row.update(status='matched', secondaryRefs=[chosen], secondaryQuantity=amb_row['primaryQuantity'], delta=0)
        rec['matched'].append(amb_row['primaryRef'])
        rec['exceptions'].remove(amb_row['primaryRef'])
        rec['unusedSecondary'].remove(chosen)
        for sec in rec['secondary']:
            if sec['sourceKey'] == chosen:
                sec['used'] = True
        rec['totals'].update(matched=57, exceptions=3, unusedSecondary=3)
        p1_files = _write_report(fx_amb['bundle'] / 'part-01', rec, extra_result={'valid': True, 'pass': True})
        idx = copy.deepcopy(fx_amb['index'])
        idx['reports'][1]['files'] = p1_files
        (fx_amb['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_amb)

        # Index claims complete while a partition entry reports failed.
        fx_idx = self._fresh_bundle('wrong-status-index')
        idx = copy.deepcopy(fx_idx['index'])
        idx['reports'][4]['status'] = 'failed'
        idx['reports'][4]['error'] = 'conversion failed'
        (fx_idx['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_idx)

    def test_rejects_source_hash_mismatch_and_duplicate_or_extra_outputs(self):
        # Wrong primary or secondary trusted pin
        fx_pin = self._fresh_bundle('bad-source-pins')
        self._assert_invalid(fx_pin, pin='0' * 64)
        self._assert_invalid(fx_pin, stock_pin='f' * 64)

        # Tampered inputHashes in index.json
        fx_ih = self._fresh_bundle('bad-input-hash')
        idx = copy.deepcopy(fx_ih['index'])
        idx['inputHashes']['secondary'] = '1' * 64
        (fx_ih['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_ih)

        # Duplicate output path: part-02 points to part-01
        fx_dup_path = self._fresh_bundle('dup-path')
        idx = copy.deepcopy(fx_dup_path['index'])
        idx['reports'][2]['path'] = 'part-01'
        idx['reports'][2]['files'] = dict(idx['reports'][1]['files'])
        (fx_dup_path['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_dup_path)

        # Duplicate primaryRef across partitions (drops coverage of one global row)
        fx_dup_ref = self._fresh_bundle('dup-ref')
        idx = copy.deepcopy(fx_dup_ref['index'])
        idx['reports'][2]['primaryRefs'][0] = idx['reports'][1]['primaryRefs'][0]
        (fx_dup_ref['bundle'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_dup_ref)

        # Extra unexpected output directory inside bundle
        fx_extra = self._fresh_bundle('extra-dir')
        shutil.copytree(fx_extra['bundle'] / 'part-01', fx_extra['bundle'] / 'part-06')
        self._assert_invalid(fx_extra)

    def test_run_exam_refuses_existing_out_and_bad_pin_without_office(self):
        fx = self._fresh_bundle('no-overwrite')
        obs_before = fx['obs_path'].read_bytes()

        existing_out = self.base / 'existing-bundle-out'
        existing_out.mkdir(mode=0o700)
        os.chmod(existing_out, 0o700)
        sentinel = existing_out / 'keep.txt'
        sentinel.write_text('keep\n', encoding='utf-8')

        def forbid_spawn(*_args, **_kwargs):
            raise AssertionError('Subprocess / Office must not run')

        with mock.patch('subprocess.run', side_effect=forbid_spawn), \
             mock.patch('subprocess.Popen', side_effect=forbid_spawn):
            try:
                res = run_exam(fx['obs_path'], fx['pin'], existing_out)
            except (FileExistsError, OSError, ValueError, RuntimeError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'keep\n')
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)

            bad_out = self.base / 'bad-pin-bundle-out'
            try:
                res = run_exam(fx['obs_path'], '0' * 64, bad_out)
            except (ValueError, RuntimeError, OSError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertFalse((bad_out / 'bundle').exists())
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)


if __name__ == '__main__':
    unittest.main()
