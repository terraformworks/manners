"""Independent stdlib unit tests for linux/catalog_report_exam.py (no producer imports, no Office)."""
import copy
from hashlib import sha256
import json
import os
import pathlib
import random
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from xml.sax.saxutils import escape as xml_escape
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import catalog_report_exam
from catalog_report_exam import build_stock, grade_report, run_exam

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


def _make_observed():
    rows = []
    for i in range(100):
        num = i + 1
        rows.append({
            'seed': 300 - i,
            'code': f'CAT-{num:03d}',
            'revision': f'R{num:02d}',
            'title': f'Synthetic Part {num:03d}',
            'quantity': 10 + i,
        })
    return {'count': 100, 'verified': 100, 'reopenLookups': 0, 'rows': rows}


def _expected_stock_unshuffled(observed):
    rows = []
    for i, row in enumerate(observed['rows']):
        key = f'S{i + 1:03d}'
        if i == 0:
            rows.append({'sourceKey': key, 'code': row['code'], 'revision': row['revision'], 'quantity': row['quantity'] + 7})
        elif i == 1:
            continue
        elif i == 2:
            rows.append({'sourceKey': key, 'code': row['code'], 'revision': 'STALE-' + row['revision'], 'quantity': row['quantity']})
        elif i == 3:
            rows.append({'sourceKey': key, 'code': row['code'], 'revision': row['revision'], 'quantity': row['quantity']})
            rows.append({'sourceKey': 'S004-DUP', 'code': row['code'], 'revision': row['revision'], 'quantity': row['quantity'] + 1})
        else:
            rows.append({'sourceKey': key, 'code': row['code'], 'revision': row['revision'], 'quantity': row['quantity']})
    rows.append({'sourceKey': 'S999', 'code': 'EXTRA-ONLY', 'revision': 'R00', 'quantity': 11})
    return rows


def _expected_stock(observed):
    rows = _expected_stock_unshuffled(observed)
    random.Random(13).shuffle(rows)
    return {'version': 1, 'source': 'Synthetic stock register', 'rows': rows}


def _expected_reconciliation(observed, stock, pin, stock_pin):
    by_exact = {}
    by_code = {}
    sec_by_key = {}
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

    primary_rows = []
    matched, exceptions = [], []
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


def _primary_line(row):
    sq = '-' if row['secondaryQuantity'] is None else str(row['secondaryQuantity'])
    delta = '-' if row['delta'] is None else str(row['delta'])
    refs = ','.join(row['secondaryRefs']) if row['secondaryRefs'] else '-'
    return (
        f"{row['primaryRef']} | {row['code']}@{row['revision']} | {row['status']} | "
        f"browser={row['primaryQuantity']} | stock={sq} | delta={delta} | "
        f"stock refs={refs} | {row['title']}"
    )


def _secondary_line(sec):
    refs = ','.join(sec['primaryRefs']) if sec['primaryRefs'] else '-'
    state = 'used' if sec['used'] else 'unused'
    return f"{sec['sourceKey']} | {sec['code']}@{sec['revision']} | quantity={sec['quantity']} | browser refs={refs} | {state}"


def _expected_paragraphs(rec):
    t = rec['totals']
    h = rec['sourceHashes']
    rows_by_ref = {r['primaryRef']: r for r in rec['rows']}
    sec_by_key = {s['sourceKey']: s for s in rec['secondary']}
    exc_lines = [_primary_line(rows_by_ref[ref]) for ref in rec['exceptions']] or ['None']
    unused_lines = [_secondary_line(sec_by_key[k]) for k in rec['unusedSecondary']] or ['None']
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
        *exc_lines,
        'Unused stock rows',
        *unused_lines,
        'Key-by-key reconciliation',
        *[_primary_line(r) for r in rec['rows']],
        'Stock row accountability',
        *[_secondary_line(s) for s in rec['secondary']],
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


def _write_report_dir(report_dir, rec, paragraphs, *, extra_result=None):
    report_dir.mkdir(mode=0o700, exist_ok=True)
    os.chmod(report_dir, 0o700)
    rec_path = report_dir / 'reconciliation.json'
    odt_path = report_dir / 'report.odt'
    reopen_path = report_dir / 'reopen.txt'
    result_path = report_dir / 'result.json'

    rec_bytes = (json.dumps(rec, sort_keys=True) + '\n').encode('utf-8')
    rec_path.write_bytes(rec_bytes)
    _write_odt(odt_path, paragraphs)
    reopen_bytes = ('\n'.join(paragraphs) + '\n').encode('utf-8')
    reopen_path.write_bytes(reopen_bytes)

    result = {
        'status': 'verified',
        'totals': dict(rec['totals']),
        'paragraphs': len(paragraphs),
        'sourceHashes': dict(rec['sourceHashes']),
        'odtSha256': sha256(odt_path.read_bytes()).hexdigest(),
        'reconciliationSha256': sha256(rec_bytes).hexdigest(),
        'reopenSha256': sha256(reopen_bytes).hexdigest(),
        'elapsedSeconds': 1.25,
        'convertSeconds': 0.65,
        'reopenSeconds': 0.45,
    }
    if extra_result:
        result.update(extra_result)
    result_path.write_bytes((json.dumps(result, sort_keys=True) + '\n').encode('utf-8'))
    return result


class CatalogReportExamTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='catalog-exam-')
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _fresh_fixture(self, name):
        case_dir = self.base / name
        case_dir.mkdir(mode=0o700)
        os.chmod(case_dir, 0o700)
        obs = _make_observed()
        stock = _expected_stock(obs)
        obs_path = case_dir / 'observed.json'
        stock_path = case_dir / 'stock.json'
        obs_bytes = (json.dumps(obs, sort_keys=True) + '\n').encode('utf-8')
        stock_bytes = (json.dumps(stock, sort_keys=True) + '\n').encode('utf-8')
        obs_path.write_bytes(obs_bytes)
        stock_path.write_bytes(stock_bytes)
        pin = sha256(obs_bytes).hexdigest()
        stock_pin = sha256(stock_bytes).hexdigest()
        rec = _expected_reconciliation(obs, stock, pin, stock_pin)
        paras = _expected_paragraphs(rec)
        report_dir = case_dir / 'report'
        _write_report_dir(report_dir, rec, paras)
        return {
            'dir': case_dir,
            'obs': obs,
            'stock': stock,
            'obs_path': obs_path,
            'stock_path': stock_path,
            'pin': pin,
            'stock_pin': stock_pin,
            'rec': rec,
            'paragraphs': paras,
            'report_dir': report_dir,
        }

    def _assert_invalid(self, fx, *, pin=None, stock_pin=None):
        res = grade_report(
            fx['obs_path'], fx['stock_path'], fx['report_dir'],
            pin=fx['pin'] if pin is None else pin,
            stock_pin=fx['stock_pin'] if stock_pin is None else stock_pin,
        )
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), False, f'expected invalid: {res!r}')
        self.assertIsInstance(res.get('errors'), list)
        self.assertGreater(len(res['errors']), 0)
        return res

    def _republish(self, fx, rec, paragraphs=None, *, extra_result=None):
        paras = _expected_paragraphs(rec) if paragraphs is None else paragraphs
        _write_report_dir(fx['report_dir'], rec, paras, extra_result=extra_result)

    def test_build_stock_fixed_100_mutations_counts_shuffle_and_invalid_inputs(self):
        obs = _make_observed()
        snapshot = copy.deepcopy(obs)
        stock = build_stock(obs)
        self.assertEqual(obs, snapshot)
        self.assertEqual(set(stock), {'version', 'source', 'rows'})
        self.assertIs(type(stock['version']), int)
        self.assertEqual(stock['version'], 1)
        self.assertEqual(stock['source'], 'Synthetic stock register')
        self.assertEqual(len(stock['rows']), 101)
        self.assertEqual(stock, _expected_stock(obs))
        self.assertEqual(stock, build_stock(obs))

        by_key = {r['sourceKey']: r for r in stock['rows']}
        self.assertEqual(len(by_key), 101)
        # 4 mutation classes: quantity (+7), missing (S002 omitted), wrong_revision (STALE-), ambiguous (S004+S004-DUP), extra (S999)
        self.assertEqual(by_key['S001']['quantity'], obs['rows'][0]['quantity'] + 7)
        self.assertNotIn('S002', by_key)
        self.assertEqual(by_key['S003']['revision'], 'STALE-' + obs['rows'][2]['revision'])
        self.assertEqual(by_key['S004']['quantity'], obs['rows'][3]['quantity'])
        self.assertEqual(by_key['S004-DUP']['code'], obs['rows'][3]['code'])
        self.assertEqual(by_key['S004-DUP']['revision'], obs['rows'][3]['revision'])
        self.assertEqual(by_key['S004-DUP']['quantity'], obs['rows'][3]['quantity'] + 1)
        self.assertEqual(by_key['S999'], {'sourceKey': 'S999', 'code': 'EXTRA-ONLY', 'revision': 'R00', 'quantity': 11})

        rec = _expected_reconciliation(obs, stock, 'a' * 64, 'b' * 64)
        self.assertEqual(rec['totals']['matched'], 96)
        self.assertEqual(rec['totals']['exceptions'], 4)
        self.assertEqual(rec['totals']['secondaryRows'], 101)
        self.assertEqual(rec['unusedSecondary'], ['S003', 'S004', 'S004-DUP', 'S999'])
        self.assertEqual([r['status'] for r in rec['rows'][:4]], ['quantity', 'missing', 'wrong_revision', 'ambiguous'])

        # Reject wrong counts, wrong seed sequence, and duplicate codes.
        short = _make_observed()
        short['rows'].pop()
        short['count'] = 99
        wrong_seeds = _make_observed()
        for i, row in enumerate(wrong_seeds['rows']):
            row['seed'] = i + 1
        dup_code = _make_observed()
        dup_code['rows'][10]['code'] = dup_code['rows'][9]['code']
        for bad in (None, {}, short, wrong_seeds, dup_code):
            with self.assertRaises(ValueError):
                build_stock(bad)

    def test_grade_report_positive_closed_fixture_and_readonly(self):
        fx = self._fresh_fixture('valid-100')
        before = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        res = grade_report(
            fx['obs_path'], fx['stock_path'], fx['report_dir'],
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

    def test_grade_report_rejects_wrongrev_missing_ambiguous_and_quantity_errors(self):
        # 1. wrong_revision falsely marked matched (even with valid internal hashes + stored pass flag)
        fx_rev = self._fresh_fixture('bad-wrongrev')
        rec = copy.deepcopy(fx_rev['rec'])
        rec['rows'][2].update(status='matched', secondaryQuantity=rec['rows'][2]['primaryQuantity'], delta=0)
        rec['matched'].append('P003')
        rec['exceptions'].remove('P003')
        rec['unusedSecondary'].remove('S003')
        for s in rec['secondary']:
            if s['sourceKey'] == 'S003':
                s['used'] = True
        rec['totals'].update(matched=97, exceptions=3, unusedSecondary=3)
        self._republish(fx_rev, rec, extra_result={'valid': True, 'pass': True})
        self._assert_invalid(fx_rev)

        # 2. missing row falsely given matched quantity
        fx_miss = self._fresh_fixture('bad-missing')
        rec = copy.deepcopy(fx_miss['rec'])
        rec['rows'][1].update(status='matched', secondaryQuantity=rec['rows'][1]['primaryQuantity'], delta=0)
        rec['matched'].append('P002')
        rec['exceptions'].remove('P002')
        rec['totals'].update(matched=97, exceptions=3)
        self._republish(fx_miss, rec)
        self._assert_invalid(fx_miss)

        # 3. ambiguous row arbitrarily paired to S004 instead of staying ambiguous
        fx_amb = self._fresh_fixture('bad-ambiguous')
        rec = copy.deepcopy(fx_amb['rec'])
        rec['rows'][3].update(status='matched', secondaryRefs=['S004'], secondaryQuantity=rec['rows'][3]['primaryQuantity'], delta=0)
        rec['matched'].append('P004')
        rec['exceptions'].remove('P004')
        rec['unusedSecondary'].remove('S004')
        for s in rec['secondary']:
            if s['sourceKey'] == 'S004':
                s['used'] = True
        rec['totals'].update(matched=97, exceptions=3, unusedSecondary=3)
        self._republish(fx_amb, rec)
        self._assert_invalid(fx_amb)

        # 4. quantity mismatch with wrong delta sign (-7 instead of +7)
        fx_qty = self._fresh_fixture('bad-quantity')
        rec = copy.deepcopy(fx_qty['rec'])
        rec['rows'][0]['delta'] = -7
        self._republish(fx_qty, rec)
        self._assert_invalid(fx_qty)

    def test_grade_report_rejects_row_omission_and_totals_tamper(self):
        # Omitted primary row across reconciliation, ODT, and reopen.txt
        fx_all = self._fresh_fixture('omit-all')
        rec = copy.deepcopy(fx_all['rec'])
        dropped = rec['rows'].pop()
        rec['matched'].remove(dropped['primaryRef'])
        rec['totals']['primaryRows'] = 99
        rec['totals']['matched'] = 95
        rec['totals']['primaryQuantity'] -= dropped['primaryQuantity']
        self._republish(fx_all, rec, extra_result={'valid': True, 'pass': True})
        self._assert_invalid(fx_all)

        # Omitted paragraph in report.odt only (rehashed in result.json)
        fx_odt = self._fresh_fixture('omit-odt')
        short_paras = [p for p in fx_odt['paragraphs'] if not p.startswith('P050 | ')]
        self.assertEqual(len(short_paras), len(fx_odt['paragraphs']) - 1)
        _write_odt(fx_odt['report_dir'] / 'report.odt', short_paras)
        res_path = fx_odt['report_dir'] / 'result.json'
        result = json.loads(res_path.read_text(encoding='utf-8'))
        result['odtSha256'] = sha256((fx_odt['report_dir'] / 'report.odt').read_bytes()).hexdigest()
        res_path.write_bytes((json.dumps(result, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_odt)

        # Omitted line in reopen.txt only (rehashed in result.json)
        fx_txt = self._fresh_fixture('omit-reopen')
        short_reopen = ('\n'.join(p for p in fx_txt['paragraphs'] if not p.startswith('S999 | ')) + '\n').encode('utf-8')
        (fx_txt['report_dir'] / 'reopen.txt').write_bytes(short_reopen)
        res_path = fx_txt['report_dir'] / 'result.json'
        result = json.loads(res_path.read_text(encoding='utf-8'))
        result['reopenSha256'] = sha256(short_reopen).hexdigest()
        res_path.write_bytes((json.dumps(result, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_txt)

    def test_grade_report_rejects_contradictory_writer_receipts(self):
        fx = self._fresh_fixture('false-summary')
        receipt = fx['report_dir'] / 'result.json'
        original = json.loads(receipt.read_text(encoding='utf-8'))
        for field, bad in [
            ('status', 'failed'), ('status', 'partial'),
            ('paragraphs', 217), ('paragraphs', 218.0),
            ('totals', dict(original['totals'], matched=100, exceptions=0)),
            ('totals', None),
        ]:
            with self.subTest(field=field, bad=bad):
                receipt.write_text(json.dumps({**original, field: bad}), encoding='utf-8')
                self._assert_invalid(fx)

    def test_grade_report_rejects_source_hash_and_swapped_odt_tampers(self):
        # Wrong primary or secondary trusted pin
        fx_pin = self._fresh_fixture('bad-pins')
        self._assert_invalid(fx_pin, pin='0' * 64)
        self._assert_invalid(fx_pin, stock_pin='f' * 64)

        # Source hash mismatch embedded inside reconciliation/ODT/result
        fx_sh = self._fresh_fixture('bad-sourcehash')
        rec = copy.deepcopy(fx_sh['rec'])
        rec['sourceHashes']['secondary'] = '1' * 64
        self._republish(fx_sh, rec)
        self._assert_invalid(fx_sh)

        # Swapped ODT: valid ODT from a stale/different run, even with matching odtSha256 + reopen.txt
        fx_swap = self._fresh_fixture('swapped-odt')
        stale_paras = list(fx_swap['paragraphs'])
        stale_paras[3] = 'Browser SHA-256: ' + ('2' * 64)
        self._republish(fx_swap, fx_swap['rec'], paragraphs=stale_paras)
        self._assert_invalid(fx_swap)

        # Corrupt non-ZIP ODT bytes
        fx_corrupt = self._fresh_fixture('corrupt-odt')
        (fx_corrupt['report_dir'] / 'report.odt').write_bytes(b'not-a-valid-odt')
        self._assert_invalid(fx_corrupt)

        # Symlinked ODT pointing outside report_dir
        fx_sym = self._fresh_fixture('symlink-odt')
        outside = self.base / 'outside.odt'
        outside.write_bytes((fx_sym['report_dir'] / 'report.odt').read_bytes())
        (fx_sym['report_dir'] / 'report.odt').unlink()
        (fx_sym['report_dir'] / 'report.odt').symlink_to(outside)
        self._assert_invalid(fx_sym)

    def test_no_overwrite_scope_and_pin_refusal_without_running_office(self):
        fx = self._fresh_fixture('no-overwrite')
        obs_before = fx['obs_path'].read_bytes()

        existing_out = self.base / 'existing-exam-out'
        existing_out.mkdir(mode=0o700)
        os.chmod(existing_out, 0o700)
        sentinel = existing_out / 'keep.txt'
        sentinel.write_text('do not overwrite\n', encoding='utf-8')

        def forbid_spawn(*_args, **_kwargs):
            raise AssertionError('External process / Office must not be invoked')

        with mock.patch('subprocess.run', side_effect=forbid_spawn), \
             mock.patch('subprocess.Popen', side_effect=forbid_spawn):
            # Existing OUT must never be overwritten.
            try:
                res = run_exam(fx['obs_path'], fx['pin'], existing_out)
            except (FileExistsError, OSError, ValueError, RuntimeError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'do not overwrite\n')
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)

            # Wrong pin must fail before creating report output or spawning Office.
            bad_out = self.base / 'bad-pin-exam-out'
            try:
                res = run_exam(fx['obs_path'], '0' * 64, bad_out)
            except (ValueError, RuntimeError, OSError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertFalse((bad_out / 'report').exists())
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)

    def _make_fake_popen(self, pid, signals_sent, *, exit_on_term=True, initial_exc=None, on_wait=None):
        class FakePopen:
            def __init__(self, *args, **kwargs):
                self.args = args
                self.kwargs = kwargs
                self.pid = pid
                self.returncode = None
                self.waits = []
                self._terminated = False
                self._killed = False

            def deliver(self, sig):
                signals_sent.append((self.pid, sig))
                if sig == signal.SIGTERM:
                    self._terminated = True
                elif sig == signal.SIGKILL:
                    self._killed = True

            def __enter__(self):
                return self

            def __exit__(self, _exc_type, _exc, _tb):
                return False

            def poll(self):
                return self.returncode

            def terminate(self):
                self.deliver(signal.SIGTERM)

            def kill(self):
                self.deliver(signal.SIGKILL)

            def send_signal(self, sig):
                self.deliver(sig)

            def wait(self, timeout=None):
                self.waits.append(timeout)
                if len(self.waits) == 1:
                    if on_wait is not None:
                        on_wait(self)
                    if initial_exc is not None:
                        raise initial_exc
                if self._killed:
                    self.returncode = -signal.SIGKILL
                    return self.returncode
                if self._terminated and exit_on_term:
                    self.returncode = -signal.SIGTERM
                    return self.returncode
                if timeout is not None:
                    raise subprocess.TimeoutExpired(['fake-report'], timeout)
                raise AssertionError('Unbounded wait called on stubborn child before SIGKILL')

        return FakePopen

    def test_invoke_report_sends_sigterm_with_bounded_grace_before_sigkill_fallback(self):
        fx = self._fresh_fixture('cleanup-invoke')

        # 1. Timeout with responsive child: SIGTERM first + bounded grace wait, no SIGKILL, reaped.
        term_out = self.base / 'invoke-timeout-graceful'
        term_out.mkdir(mode=0o700)
        os.chmod(term_out, 0o700)
        signals_1 = []
        created_1 = []
        FakeGraceful = self._make_fake_popen(
            4242, signals_1, exit_on_term=True,
            initial_exc=subprocess.TimeoutExpired(['fake-report'], 30),
        )

        def spawn_1(*args, **kwargs):
            proc = FakeGraceful(*args, **kwargs)
            created_1.append(proc)
            return proc

        def killpg_1(pgid, sig):
            self.assertEqual(pgid, 4242)
            created_1[-1].deliver(sig)

        with mock.patch.object(catalog_report_exam.subprocess, 'Popen', side_effect=spawn_1), \
             mock.patch.object(catalog_report_exam.os, 'killpg', side_effect=killpg_1), \
             mock.patch.object(catalog_report_exam.os, 'getpgid', side_effect=lambda p: p, create=True):
            with self.assertRaises(subprocess.TimeoutExpired):
                catalog_report_exam._invoke_report(
                    fx['obs_path'], fx['stock_path'], term_out / 'report',
                    fx['pin'], fx['stock_pin'], term_out, 'timeout.log', 30,
                )
        self.assertEqual(len(created_1), 1)
        proc1 = created_1[0]
        self.assertIs(proc1.kwargs.get('start_new_session'), True)
        self.assertEqual(signals_1, [(4242, signal.SIGTERM)])
        self.assertGreaterEqual(len(proc1.waits), 2)
        self.assertIsNotNone(proc1.waits[1])
        self.assertGreater(proc1.waits[1], 0)
        self.assertLessEqual(proc1.waits[1], 30)
        self.assertIsNotNone(proc1.returncode)

        # 2. Cancellation with stubborn child: SIGTERM + bounded grace -> SIGKILL fallback -> reaped.
        kill_out = self.base / 'invoke-cancel-stubborn'
        kill_out.mkdir(mode=0o700)
        os.chmod(kill_out, 0o700)
        signals_2 = []
        created_2 = []
        FakeStubborn = self._make_fake_popen(
            4243, signals_2, exit_on_term=False,
            initial_exc=KeyboardInterrupt('cancelled'),
        )

        def spawn_2(*args, **kwargs):
            proc = FakeStubborn(*args, **kwargs)
            created_2.append(proc)
            return proc

        def killpg_2(pgid, sig):
            self.assertEqual(pgid, 4243)
            created_2[-1].deliver(sig)

        with mock.patch.object(catalog_report_exam.subprocess, 'Popen', side_effect=spawn_2), \
             mock.patch.object(catalog_report_exam.os, 'killpg', side_effect=killpg_2), \
             mock.patch.object(catalog_report_exam.os, 'getpgid', side_effect=lambda p: p, create=True):
            with self.assertRaises(KeyboardInterrupt):
                catalog_report_exam._invoke_report(
                    fx['obs_path'], fx['stock_path'], kill_out / 'report',
                    fx['pin'], fx['stock_pin'], kill_out, 'cancel.log', 30,
                )
        self.assertEqual(len(created_2), 1)
        proc2 = created_2[0]
        self.assertEqual(signals_2, [(4243, signal.SIGTERM), (4243, signal.SIGKILL)])
        self.assertGreaterEqual(len(proc2.waits), 3)
        self.assertIsNotNone(proc2.waits[1])
        self.assertGreater(proc2.waits[1], 0)
        self.assertLessEqual(proc2.waits[1], 30)
        self.assertIsNotNone(proc2.returncode)

    def test_main_sigterm_unwinds_active_report_subprocess_and_restores_handler(self):
        fx = self._fresh_fixture('main-sigterm')
        exam_out = self.base / 'main-sigterm-out'
        prev_handler = object()
        installed = {signal.SIGTERM: prev_handler}
        signals_sent = []
        created = []
        saw_handler = []

        def fake_signal(sig, handler):
            old = installed.get(sig, signal.SIG_DFL)
            installed[sig] = handler
            return old

        def fake_getsignal(sig):
            return installed.get(sig, signal.SIG_DFL)

        def deliver_main_sigterm(_proc):
            handler = installed.get(signal.SIGTERM)
            saw_handler.append(handler)
            self.assertTrue(
                callable(handler),
                'main() must install a callable SIGTERM handler before launching report subprocess',
            )
            handler(signal.SIGTERM, None)

        FakeMainChild = self._make_fake_popen(
            5151, signals_sent, exit_on_term=True, on_wait=deliver_main_sigterm,
        )

        def spawn(*args, **kwargs):
            proc = FakeMainChild(*args, **kwargs)
            created.append(proc)
            return proc

        def killpg(pgid, sig):
            self.assertEqual(pgid, 5151)
            created[-1].deliver(sig)

        argv = ['catalog_report_exam.py', str(fx['obs_path']), str(exam_out), '--pin', fx['pin']]
        with mock.patch.object(sys, 'argv', argv), \
             mock.patch.object(catalog_report_exam.os, 'umask', return_value=0o077), \
             mock.patch.object(catalog_report_exam.signal, 'signal', side_effect=fake_signal), \
             mock.patch.object(catalog_report_exam.signal, 'getsignal', side_effect=fake_getsignal), \
             mock.patch.object(catalog_report_exam.subprocess, 'Popen', side_effect=spawn), \
             mock.patch.object(catalog_report_exam.os, 'killpg', side_effect=killpg), \
             mock.patch.object(catalog_report_exam.os, 'getpgid', side_effect=lambda p: p, create=True):
            try:
                exit_code = catalog_report_exam.main()
            except (SystemExit, KeyboardInterrupt) as exc:
                if isinstance(exc, SystemExit):
                    self.assertNotEqual(exc.code, 0)
            else:
                self.assertNotEqual(exit_code, 0)

        self.assertEqual(len(created), 1)
        self.assertEqual(len(saw_handler), 1)
        self.assertEqual(signals_sent, [(5151, signal.SIGTERM)])
        self.assertGreaterEqual(len(created[0].waits), 2)
        self.assertIsNotNone(created[0].waits[1])
        self.assertGreater(created[0].waits[1], 0)
        self.assertIsNotNone(created[0].returncode)
        self.assertIs(installed[signal.SIGTERM], prev_handler)


if __name__ == '__main__':
    unittest.main()
