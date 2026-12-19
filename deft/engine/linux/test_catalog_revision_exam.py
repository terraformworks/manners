"""Independent stdlib unit tests for linux/catalog_revision_exam.py (300-row S001 revision, no Office/producer truth)."""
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
from catalog_revision_exam import grade_revision, run_exam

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
    """300 rows (seeds 300..1), 299 unique codes / 300 unique keys; row 0 (S001) qty=194 packs into part-05."""
    rows = []
    for i in range(300):
        num = i + 1
        if i == 0:
            code, rev, qty = 'CAT-999', 'R01', 194
        elif i == 1:
            code, rev, qty = 'CAT-PAIR', 'R01', 20
        elif i == 250:
            code, rev, qty = 'CAT-PAIR', 'R02', 269
        else:
            code, rev, qty = f'CAT-{i:03d}', f'R{(i % 9) + 1:02d}', 20 + i
        rows.append({
            'seed': 300 - i,
            'code': code,
            'revision': rev,
            'title': f'Revision Part {num:03d}',
            'quantity': qty,
        })
    return {'count': 300, 'verified': 300, 'reopenLookups': 0, 'rows': rows}


def _partition_indices(observed):
    groups = {}
    for idx, row in enumerate(observed['rows']):
        groups.setdefault(row['code'], []).append(idx)
    bins = [[] for _ in range(5)]
    for _code, idxs in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        for bucket in bins:
            if len(bucket) + len(idxs) <= 60:
                bucket.extend(idxs)
                break
        else:
            raise AssertionError('Packing failed')
    return [sorted(b) for b in bins]


def _extra_code(part_idx):
    for k in range(256):
        code = f'EXTRA-B{part_idx + 1:02d}-{k}'
        if sha256(code.encode('utf-8')).digest()[0] % 5 == part_idx:
            return code
    raise AssertionError(f'No EXTRA code for partition {part_idx}')


def _make_old_stock(observed, bins):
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


def _correct_s001(old_stock):
    updated = copy.deepcopy(old_stock)
    for row in updated['rows']:
        if row['sourceKey'] == 'S001':
            assert row['quantity'] == 201
            row['quantity'] = 194
            break
    else:
        raise AssertionError('S001 missing from old stock')
    return updated


def _reconcile(observed, stock, pin, stock_pin):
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


def _write_report(report_dir, rec, *, elapsed=0.9, extra_result=None):
    report_dir.mkdir(mode=0o700, exist_ok=True)
    os.chmod(report_dir, 0o700)
    paras = _paragraphs(rec)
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
        'totals': rec['totals'],
        'sourceHashes': dict(rec['sourceHashes']),
        'odtSha256': files['report.odt'],
        'reconciliationSha256': files['reconciliation.json'],
        'reopenSha256': files['reopen.txt'],
        'elapsedSeconds': elapsed,
        'convertSeconds': round(elapsed * 0.5, 3),
        'reopenSeconds': round(elapsed * 0.4, 3),
    }
    if extra_result:
        result.update(extra_result)
    res_bytes = (json.dumps(result, sort_keys=True) + '\n').encode('utf-8')
    (report_dir / 'result.json').write_bytes(res_bytes)
    files['result.json'] = sha256(res_bytes).hexdigest()
    return files


def _build_bundle_dir(bundle, obs, stock, bins, pin, stock_pin, *, copy_from=None, reuse_names=(), elapsed=0.9):
    bundle.mkdir(mode=0o700)
    os.chmod(bundle, 0o700)
    inputs_dir = bundle / 'inputs'
    inputs_dir.mkdir(mode=0o700)
    os.chmod(inputs_dir, 0o700)

    full_rec = _reconcile(obs, stock, pin, stock_pin)
    (bundle / 'full-reconciliation.json').write_bytes(
        (json.dumps(full_rec, sort_keys=True) + '\n').encode('utf-8')
    )
    full_files = _write_report(bundle / 'full', full_rec, elapsed=elapsed)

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
        p_rec = _reconcile(p_obs, p_stock, p_pin, p_stock_pin)
        part_recs[pname] = p_rec

        if copy_from is not None and pname in reuse_names:
            dst = bundle / pname
            dst.mkdir(mode=0o700)
            os.chmod(dst, 0o700)
            p_files = {}
            for fname in ('report.odt', 'reconciliation.json', 'reopen.txt', 'result.json'):
                raw = (copy_from / pname / fname).read_bytes()
                (dst / fname).write_bytes(raw)
                p_files[fname] = sha256(raw).hexdigest()
        else:
            p_files = _write_report(bundle / pname, p_rec, elapsed=elapsed)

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
        'elapsedSeconds': 3.5,
        'reports': entries,
        'errors': [],
    }
    index_bytes = (json.dumps(index, sort_keys=True) + '\n').encode('utf-8')
    (bundle / 'index.json').write_bytes(index_bytes)
    return index, sha256(index_bytes).hexdigest(), full_rec, part_recs


class CatalogRevisionExamTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='catalog-rev-exam-')
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _fresh_case(self, name):
        case_dir = self.base / name
        case_dir.mkdir(mode=0o700)
        os.chmod(case_dir, 0o700)

        obs = _make_observed_300()
        bins = _partition_indices(obs)
        old_stock = _make_old_stock(obs, bins)
        new_stock = _correct_s001(old_stock)

        baseline = case_dir / 'baseline'
        baseline.mkdir(mode=0o700)
        os.chmod(baseline, 0o700)
        obs_bytes = (json.dumps(obs, sort_keys=True) + '\n').encode('utf-8')
        old_stock_bytes = (json.dumps(old_stock, sort_keys=True) + '\n').encode('utf-8')
        new_stock_bytes = (json.dumps(new_stock, sort_keys=True) + '\n').encode('utf-8')

        (baseline / 'observed.json').write_bytes(obs_bytes)
        (baseline / 'stock.json').write_bytes(old_stock_bytes)
        new_stock_path = case_dir / 'new-stock.json'
        new_stock_path.write_bytes(new_stock_bytes)

        pin = sha256(obs_bytes).hexdigest()
        old_stock_pin = sha256(old_stock_bytes).hexdigest()
        stock_pin = sha256(new_stock_bytes).hexdigest()

        old_bundle = baseline / 'bundle'
        old_index, index_pin, old_full, _ = _build_bundle_dir(
            old_bundle, obs, old_stock, bins, pin, old_stock_pin, elapsed=0.9,
        )

        affected = 'part-05'
        reused = ['part-01', 'part-02', 'part-03', 'part-04']
        incremental = case_dir / 'incremental'
        inc_index, inc_index_sha, inc_full, inc_parts = _build_bundle_dir(
            incremental, obs, new_stock, bins, pin, stock_pin,
            copy_from=old_bundle, reuse_names=reused, elapsed=1.1,
        )
        revision = {
            'version': 1,
            'status': 'verified',
            'inputHashes': {
                'primary': pin,
                'oldStock': old_stock_pin,
                'newStock': stock_pin,
                'oldIndex': index_pin,
            },
            'correction': {
                'sourceKey': 'S001',
                'code': 'CAT-999',
                'revision': 'R01',
                'before': 201,
                'after': 194,
            },
            'affectedPart': affected,
            'rerendered': ['full', affected],
            'reused': reused,
            'renderCalls': 2,
            'reuseCopies': 4,
            'indexSha256': inc_index_sha,
            'elapsedSeconds': 1.8,
            'errors': [],
        }
        (incremental / 'revision.json').write_bytes(
            (json.dumps(revision, sort_keys=True) + '\n').encode('utf-8')
        )

        fresh = case_dir / 'fresh'
        fresh_index, _, _, _ = _build_bundle_dir(
            fresh, obs, new_stock, bins, pin, stock_pin, elapsed=1.3,
        )
        return {
            'dir': case_dir,
            'baseline': baseline,
            'new_stock_path': new_stock_path,
            'new_stock': new_stock,
            'incremental': incremental,
            'fresh': fresh,
            'pin': pin,
            'old_stock_pin': old_stock_pin,
            'index_pin': index_pin,
            'stock_pin': stock_pin,
            'old_index': old_index,
            'inc_index': inc_index,
            'fresh_index': fresh_index,
            'revision': revision,
            'inc_parts': inc_parts,
            'old_full': old_full,
            'inc_full': inc_full,
            'bins': bins,
        }

    def _rewrite_inc_index_and_rev(self, fx, inc_index, revision=None):
        idx_bytes = (json.dumps(inc_index, sort_keys=True) + '\n').encode('utf-8')
        (fx['incremental'] / 'index.json').write_bytes(idx_bytes)
        rev = copy.deepcopy(fx['revision'] if revision is None else revision)
        rev['indexSha256'] = sha256(idx_bytes).hexdigest()
        (fx['incremental'] / 'revision.json').write_bytes(
            (json.dumps(rev, sort_keys=True) + '\n').encode('utf-8')
        )

    def _assert_invalid(self, fx, *, pin=None, old_stock_pin=None, index_pin=None, stock_pin=None):
        res = grade_revision(
            fx['baseline'], fx['new_stock_path'], fx['incremental'], fx['fresh'],
            pin=fx['pin'] if pin is None else pin,
            old_stock_pin=fx['old_stock_pin'] if old_stock_pin is None else old_stock_pin,
            index_pin=fx['index_pin'] if index_pin is None else index_pin,
            stock_pin=fx['stock_pin'] if stock_pin is None else stock_pin,
        )
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), False, f'expected invalid: {res!r}')
        self.assertIsInstance(res.get('errors'), list)
        self.assertGreater(len(res['errors']), 0)
        return res

    def test_positive_closed_300_s001_revision_non_part01_and_readonly(self):
        fx = self._fresh_case('valid-revision')
        # Verify S001 (index 0) packed into part-05 (not part-01) and totals moved 280/20 -> 281/19 (-7 qty).
        self.assertIn(0, fx['bins'][4])
        self.assertEqual(fx['old_full']['totals']['matched'], 280)
        self.assertEqual(fx['inc_full']['totals']['matched'], 281)
        self.assertEqual(fx['inc_full']['totals']['exceptions'], 19)
        self.assertEqual(fx['inc_full']['totals']['unusedSecondary'], 20)
        self.assertEqual(
            fx['old_full']['totals']['secondaryQuantity'] - fx['inc_full']['totals']['secondaryQuantity'], 7,
        )
        self.assertEqual(fx['inc_parts']['part-05']['totals']['matched'], 57)
        self.assertEqual(fx['inc_parts']['part-05']['totals']['exceptions'], 3)

        before = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        res = grade_revision(
            fx['baseline'], fx['new_stock_path'], fx['incremental'], fx['fresh'],
            pin=fx['pin'], old_stock_pin=fx['old_stock_pin'],
            index_pin=fx['index_pin'], stock_pin=fx['stock_pin'],
        )
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), True, f'expected valid: {res!r}')
        self.assertEqual(res.get('errors'), [])
        after = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        self.assertEqual(before, after)

    def test_rejects_reused_part_digest_drift_and_hardlink_or_symlink_alias(self):
        # 1. Reused part digest differs from baseline (re-rendered with different elapsedSeconds)
        fx_drift = self._fresh_case('reused-drift')
        p2_files = _write_report(fx_drift['incremental'] / 'part-02', fx_drift['inc_parts']['part-02'], elapsed=1.5)
        idx = copy.deepcopy(fx_drift['inc_index'])
        idx['reports'][2]['files'] = p2_files
        self._rewrite_inc_index_and_rev(fx_drift, idx)
        self._assert_invalid(fx_drift)

        # 2. Hardlink alias sharing inode (st_nlink > 1) with baseline reused artifact
        fx_hl = self._fresh_case('reused-hardlink')
        dst_odt = fx_hl['incremental'] / 'part-01' / 'report.odt'
        src_odt = fx_hl['baseline'] / 'bundle' / 'part-01' / 'report.odt'
        dst_odt.unlink()
        os.link(src_odt, dst_odt)
        self._assert_invalid(fx_hl)

        # 3. Symlink alias pointing to baseline reused artifact
        fx_sym = self._fresh_case('reused-symlink')
        dst_txt = fx_sym['incremental'] / 'part-03' / 'reopen.txt'
        src_txt = fx_sym['baseline'] / 'bundle' / 'part-03' / 'reopen.txt'
        dst_txt.unlink()
        dst_txt.symlink_to(src_txt)
        self._assert_invalid(fx_sym)

    def test_rejects_misreported_render_counts_and_revision_manifest_errors(self):
        for field, bad_value in (
            ('renderCalls', 6),
            ('renderCalls', 1),
            ('reuseCopies', 3),
            ('affectedPart', 'part-01'),
            ('rerendered', ['full', 'part-01']),
            ('reused', ['part-02', 'part-03', 'part-04', 'part-05']),
            ('status', 'failed'),
        ):
            fx = self._fresh_case(f'bad-rev-{field}-{bad_value}' if not isinstance(bad_value, list) else f'bad-rev-{field}')
            rev = copy.deepcopy(fx['revision'])
            rev[field] = bad_value
            (fx['incremental'] / 'revision.json').write_bytes(
                (json.dumps(rev, sort_keys=True) + '\n').encode('utf-8')
            )
            self._assert_invalid(fx)

    def test_rejects_rehashed_report_claims_in_both_builds(self):
        for target in ('incremental', 'fresh'):
            fx = self._fresh_case('bad-receipt-' + target)
            folder = fx[target]
            path = folder / 'full' / 'result.json'
            original = json.loads(path.read_bytes())
            idx = json.loads((folder / 'index.json').read_bytes())
            for change in [{'status': 'failed'}, {'paragraphs': 0}, {'paragraphs': float(original['paragraphs'])},
                           {'totals': dict(original['totals'], matched=280, exceptions=20)}]:
                with self.subTest(target=target, change=change):
                    mutated = json.dumps({**original, **change}).encode()
                    path.write_bytes(mutated)
                    idx['reports'][0]['files']['result.json'] = sha256(mutated).hexdigest()
                    if target == 'incremental':
                        self._rewrite_inc_index_and_rev(fx, idx)
                    else:
                        (folder / 'index.json').write_text(json.dumps(idx), encoding='utf-8')
                    self._assert_invalid(fx)

    def test_rejects_wrong_status_unapplied_correction_and_coverage_loss(self):
        # 1. Affected part-05 retains stale pre-correction ODT/reconciliation (56/4 instead of 57/3)
        fx_stale = self._fresh_case('stale-affected')
        shutil.rmtree(fx_stale['incremental'] / 'part-05')
        shutil.copytree(fx_stale['baseline'] / 'bundle' / 'part-05', fx_stale['incremental'] / 'part-05')
        idx = copy.deepcopy(fx_stale['inc_index'])
        idx['reports'][5]['files'] = dict(fx_stale['old_index']['reports'][5]['files'])
        idx['reports'][5]['sourceHashes'] = dict(fx_stale['old_index']['reports'][5]['sourceHashes'])
        self._rewrite_inc_index_and_rev(fx_stale, idx)
        self._assert_invalid(fx_stale)

        # 2. Index reports complete while one entry reports failed
        fx_stat = self._fresh_case('wrong-entry-status')
        idx = copy.deepcopy(fx_stat['inc_index'])
        idx['reports'][5]['status'] = 'failed'
        idx['reports'][5]['error'] = 'render error'
        self._rewrite_inc_index_and_rev(fx_stat, idx)
        self._assert_invalid(fx_stat)

        # 3. All-row coverage broken (duplicate global primaryRef in index.json)
        fx_cov = self._fresh_case('broken-coverage')
        idx = copy.deepcopy(fx_cov['inc_index'])
        idx['reports'][2]['primaryRefs'][0] = idx['reports'][1]['primaryRefs'][0]
        self._rewrite_inc_index_and_rev(fx_cov, idx)
        self._assert_invalid(fx_cov)

        # 4. Fresh bundle disagrees (tampered fresh full ODT with repinned fresh index)
        fx_fresh = self._fresh_case('fresh-mismatch')
        stale_full = (fx_fresh['baseline'] / 'bundle' / 'full' / 'report.odt').read_bytes()
        (fx_fresh['fresh'] / 'full' / 'report.odt').write_bytes(stale_full)
        f_res = json.loads((fx_fresh['fresh'] / 'full' / 'result.json').read_text(encoding='utf-8'))
        f_res['odtSha256'] = sha256(stale_full).hexdigest()
        f_res_bytes = (json.dumps(f_res, sort_keys=True) + '\n').encode('utf-8')
        (fx_fresh['fresh'] / 'full' / 'result.json').write_bytes(f_res_bytes)
        f_idx = copy.deepcopy(fx_fresh['fresh_index'])
        f_idx['reports'][0]['files']['report.odt'] = f_res['odtSha256']
        f_idx['reports'][0]['files']['result.json'] = sha256(f_res_bytes).hexdigest()
        (fx_fresh['fresh'] / 'index.json').write_bytes((json.dumps(f_idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_fresh)

    def test_rejects_wrong_pins_and_corrupted_baseline_artifact(self):
        fx = self._fresh_case('bad-pins')
        self._assert_invalid(fx, pin='0' * 64)
        self._assert_invalid(fx, old_stock_pin='1' * 64)
        self._assert_invalid(fx, index_pin='2' * 64)
        self._assert_invalid(fx, stock_pin='3' * 64)

        # Tamper one untouched baseline artifact while keeping index_pin intact.
        fx_corrupt = self._fresh_case('corrupt-baseline-artifact')
        (fx_corrupt['baseline'] / 'bundle' / 'part-04' / 'reopen.txt').write_bytes(b'corrupted\n')
        self._assert_invalid(fx_corrupt)

    def test_run_exam_refuses_existing_out_and_bad_pins_without_office(self):
        fx = self._fresh_case('run-exam-guards')
        obs_before = (fx['baseline'] / 'observed.json').read_bytes()

        existing_out = self.base / 'existing-rev-out'
        existing_out.mkdir(mode=0o700)
        os.chmod(existing_out, 0o700)
        sentinel = existing_out / 'keep.txt'
        sentinel.write_text('do not overwrite\n', encoding='utf-8')

        def forbid_spawn(*_args, **_kwargs):
            raise AssertionError('Subprocess / Office must not run')

        with mock.patch('subprocess.run', side_effect=forbid_spawn), \
             mock.patch('subprocess.Popen', side_effect=forbid_spawn):
            try:
                res = run_exam(
                    fx['baseline'], existing_out,
                    pin=fx['pin'], old_stock_pin=fx['old_stock_pin'], index_pin=fx['index_pin'],
                )
            except (FileExistsError, OSError, ValueError, RuntimeError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'do not overwrite\n')
            self.assertEqual((fx['baseline'] / 'observed.json').read_bytes(), obs_before)

            bad_out = self.base / 'bad-pin-rev-out'
            try:
                res = run_exam(
                    fx['baseline'], bad_out,
                    pin='0' * 64, old_stock_pin=fx['old_stock_pin'], index_pin=fx['index_pin'],
                )
            except (ValueError, RuntimeError, OSError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertFalse((bad_out / 'incremental').exists())
            self.assertFalse((bad_out / 'fresh').exists())
            self.assertEqual((fx['baseline'] / 'observed.json').read_bytes(), obs_before)


if __name__ == '__main__':
    unittest.main()
