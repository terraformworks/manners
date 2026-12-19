"""Independent stdlib unit tests for linux/catalog_letters_exam.py (30-letter delivery, no Office/producer truth)."""
import copy
from hashlib import sha256
import json
import os
import pathlib
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock
from xml.sax.saxutils import escape as xml_escape
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from catalog_letters_exam import grade_delivery, run_exam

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


def _make_observed_100():
    """100 synthetic rows (seeds 300..201); first 30 requested are seeds 300..271."""
    rows = []
    for i in range(100):
        num = i + 1
        rows.append({
            'seed': 300 - i,
            'code': f'CAT-{num:03d}',
            'revision': f'R{num:02d}',
            'title': f'Letter Component {num:03d}',
            'quantity': 10 + i,
        })
    return {'count': 100, 'verified': 100, 'reopenLookups': 0, 'rows': rows}


def _first_30_records(observed):
    out = []
    for row in observed['rows'][:30]:
        out.append({
            'key': f"{row['code']}--{row['revision']}",
            'seed': row['seed'],
            'code': row['code'],
            'revision': row['revision'],
            'title': row['title'],
            'quantity': row['quantity'],
        })
    return out


def _letter_paragraphs(rec, pin):
    return [
        'Synthetic stock note',
        f"Item: {rec['code']}",
        f"Revision: {rec['revision']}",
        f"Description: {rec['title']}",
        f"Quantity: {rec['quantity']} units",
        f"Source seed: {rec['seed']}",
        f"Source SHA-256: {pin}",
    ]


def _content_sha(paragraphs):
    return sha256(('\n'.join(paragraphs) + '\n').encode('utf-8')).hexdigest()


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


def _create_ledger(db_path, source_pin, rows):
    conn = sqlite3.connect(db_path)
    try:
        conn.execute('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)')
        conn.execute(
            'CREATE TABLE letters('
            'key TEXT PRIMARY KEY, position INTEGER UNIQUE, record TEXT, '
            'state TEXT, odt_sha TEXT, content_sha TEXT)'
        )
        conn.execute("INSERT INTO meta(key, value) VALUES('source_pin', ?)", (source_pin,))
        conn.executemany(
            'INSERT INTO letters(key, position, record, state, odt_sha, content_sha) VALUES(?,?,?,?,?,?)',
            rows,
        )
        conn.commit()
    finally:
        conn.close()


class CatalogLettersExamTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='catalog-letters-exam-')
        self.addCleanup(self._tmp.cleanup)
        self.base = pathlib.Path(self._tmp.name).resolve()
        os.chmod(self.base, 0o700)

    def _fresh_delivery(self, name):
        case_dir = self.base / name
        case_dir.mkdir(mode=0o700)
        os.chmod(case_dir, 0o700)

        obs = _make_observed_100()
        obs_bytes = (json.dumps(obs, sort_keys=True) + '\n').encode('utf-8')
        obs_path = case_dir / 'observed.json'
        obs_path.write_bytes(obs_bytes)
        pin = sha256(obs_bytes).hexdigest()

        recs = _first_30_records(obs)
        job = case_dir / 'job'
        job.mkdir(mode=0o700)
        os.chmod(job, 0o700)
        letters_dir = job / 'letters'
        letters_dir.mkdir(mode=0o700)
        os.chmod(letters_dir, 0o700)

        db_rows = []
        entries = []
        for pos, rec in enumerate(recs):
            paras = _letter_paragraphs(rec, pin)
            csha = _content_sha(paras)
            odt_path = letters_dir / f"{rec['key']}.odt"
            _write_odt(odt_path, paras)
            osha = sha256(odt_path.read_bytes()).hexdigest()
            db_rows.append((
                rec['key'], pos, json.dumps(rec, sort_keys=True, separators=(',', ':')),
                'verified', osha, csha,
            ))
            entries.append({
                'key': rec['key'],
                'file': f"letters/{rec['key']}.odt",
                'seed': rec['seed'],
                'state': 'verified',
                'sha256': osha,
                'contentSha256': csha,
            })

        _create_ledger(job / 'state.sqlite', pin, db_rows)
        index = {
            'version': 1,
            'status': 'complete',
            'sourcePin': pin,
            'sourceKind': 'captured-chrome-cli',
            'completed': 30,
            'remaining': 0,
            'rendered': 30,
            'skipped': 0,
            'elapsedSeconds': 1.25,
            'entries': entries,
            'errors': [],
        }
        (job / 'index.json').write_bytes((json.dumps(index, sort_keys=True) + '\n').encode('utf-8'))

        # Same-name sibling outside job/letters with distinct sentinel ODT content.
        sibling_dir = case_dir / 'sibling'
        sibling_dir.mkdir(mode=0o700)
        os.chmod(sibling_dir, 0o700)
        sibling_path = sibling_dir / f"{recs[0]['key']}.odt"
        _write_odt(sibling_path, ['Sibling sentinel', 'Do not overwrite or adopt'])

        return {
            'dir': case_dir,
            'obs_path': obs_path,
            'pin': pin,
            'recs': recs,
            'job': job,
            'letters': letters_dir,
            'index': index,
            'sibling': sibling_path,
        }

    def _mutate_db(self, db_path, sql, params=()):
        conn = sqlite3.connect(db_path)
        try:
            conn.execute(sql, params)
            conn.commit()
        finally:
            conn.close()

    def _assert_invalid(self, fx, *, pin=None):
        res = grade_delivery(fx['obs_path'], fx['job'], pin=fx['pin'] if pin is None else pin)
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), False, f'expected invalid: {res!r}')
        self.assertIsInstance(res.get('errors'), list)
        self.assertGreater(len(res['errors']), 0)
        return res

    def test_positive_closed_30_delivery_passes_readonly_and_preserves_sibling(self):
        fx = self._fresh_delivery('valid-30')
        before = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        res = grade_delivery(fx['obs_path'], fx['job'], pin=fx['pin'])
        self.assertIsInstance(res, dict)
        self.assertIs(res.get('valid'), True, f'expected valid: {res!r}')
        self.assertEqual(res.get('errors'), [])

        after = {
            p.relative_to(fx['dir']): p.read_bytes()
            for p in sorted(fx['dir'].rglob('*')) if p.is_file()
        }
        self.assertEqual(before, after)

    def test_rejects_swapped_omitted_and_extra_odts(self):
        # 1. Swap two ODTs and repin both ledger + index raw hashes -> semantic content check must fail.
        fx_swap = self._fresh_delivery('swapped-odt')
        k0, k1 = fx_swap['recs'][0]['key'], fx_swap['recs'][1]['key']
        p0, p1 = fx_swap['letters'] / f'{k0}.odt', fx_swap['letters'] / f'{k1}.odt'
        b0, b1 = p0.read_bytes(), p1.read_bytes()
        p0.write_bytes(b1)
        p1.write_bytes(b0)
        h0, h1 = sha256(b1).hexdigest(), sha256(b0).hexdigest()
        self._mutate_db(fx_swap['job'] / 'state.sqlite', 'UPDATE letters SET odt_sha=? WHERE key=?', (h0, k0))
        self._mutate_db(fx_swap['job'] / 'state.sqlite', 'UPDATE letters SET odt_sha=? WHERE key=?', (h1, k1))
        idx = copy.deepcopy(fx_swap['index'])
        idx['entries'][0]['sha256'] = h0
        idx['entries'][1]['sha256'] = h1
        (fx_swap['job'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_swap)

        # 2. Missing ODT file in letters/
        fx_omit = self._fresh_delivery('omitted-odt')
        (fx_omit['letters'] / f"{fx_omit['recs'][14]['key']}.odt").unlink()
        self._assert_invalid(fx_omit)

        # 3. Extra unindexed ODT in letters/
        fx_extra = self._fresh_delivery('extra-odt')
        _write_odt(fx_extra['letters'] / 'EXTRA-999--R99.odt', ['Synthetic stock note', 'Extra file'])
        self._assert_invalid(fx_extra)

        # 4. Omitted entry in index.json (29 entries instead of 30)
        fx_short = self._fresh_delivery('short-index')
        idx = copy.deepcopy(fx_short['index'])
        idx['entries'] = idx['entries'][:-1]
        idx['completed'] = 29
        (fx_short['job'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_short)

    def test_rejects_byte_tamper_content_tamper_and_hash_mismatches(self):
        # 1. Single-byte flip in one ODT (retaining ledger/index)
        fx_flip = self._fresh_delivery('byte-flip')
        target = fx_flip['letters'] / f"{fx_flip['recs'][5]['key']}.odt"
        raw = bytearray(target.read_bytes())
        raw[-1] ^= 0xFF
        target.write_bytes(bytes(raw))
        self._assert_invalid(fx_flip)

        # 2. Valid ODT with altered quantity paragraph + repinned odt_sha/content_sha + deceptive pass flag
        fx_qty = self._fresh_delivery('tampered-qty')
        rec = fx_qty['recs'][3]
        bad_paras = _letter_paragraphs({**rec, 'quantity': rec['quantity'] + 5}, fx_qty['pin'])
        target = fx_qty['letters'] / f"{rec['key']}.odt"
        _write_odt(target, bad_paras)
        new_osha = sha256(target.read_bytes()).hexdigest()
        new_csha = _content_sha(bad_paras)
        self._mutate_db(
            fx_qty['job'] / 'state.sqlite',
            'UPDATE letters SET odt_sha=?, content_sha=? WHERE key=?',
            (new_osha, new_csha, rec['key']),
        )
        idx = copy.deepcopy(fx_qty['index'])
        idx['entries'][3]['sha256'] = new_osha
        idx['entries'][3]['contentSha256'] = new_csha
        idx['valid'] = True
        (fx_qty['job'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_qty)

        # 3. Corrupted contentSha256 in SQLite ledger only
        fx_csha = self._fresh_delivery('bad-content-sha')
        self._mutate_db(
            fx_csha['job'] / 'state.sqlite',
            'UPDATE letters SET content_sha=? WHERE key=?',
            ('a' * 64, fx_csha['recs'][2]['key']),
        )
        self._assert_invalid(fx_csha)

    def test_rejects_unsafe_filenames_and_symlink_or_hardlink_aliases(self):
        # 1. Path traversal in index entry file pointing at same-name sibling
        fx_trav = self._fresh_delivery('unsafe-path')
        idx = copy.deepcopy(fx_trav['index'])
        idx['entries'][0]['file'] = f"../sibling/{fx_trav['recs'][0]['key']}.odt"
        (fx_trav['job'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
        self._assert_invalid(fx_trav)

        # 2. Unsafe filename/key containing dots/slashes in ledger
        fx_key = self._fresh_delivery('unsafe-key')
        self._mutate_db(
            fx_key['job'] / 'state.sqlite',
            'UPDATE letters SET key=? WHERE position=0',
            ('../bad.key--R01',),
        )
        self._assert_invalid(fx_key)

        # 3. Symlinked ODT pointing to an identical valid ODT outside job/
        fx_sym = self._fresh_delivery('symlink-odt')
        target = fx_sym['letters'] / f"{fx_sym['recs'][0]['key']}.odt"
        outside = fx_sym['dir'] / 'outside-copy.odt'
        outside.write_bytes(target.read_bytes())
        target.unlink()
        target.symlink_to(outside)
        self._assert_invalid(fx_sym)

        # 4. Hardlinked ODT (nlink == 2) aliased to a file outside job/
        fx_hl = self._fresh_delivery('hardlink-odt')
        target = fx_hl['letters'] / f"{fx_hl['recs'][0]['key']}.odt"
        outside = fx_hl['dir'] / 'hardlink-copy.odt'
        outside.write_bytes(target.read_bytes())
        target.unlink()
        os.link(outside, target)
        self._assert_invalid(fx_hl)

    def test_rejects_wrong_pins_and_non_verified_states(self):
        fx_pin = self._fresh_delivery('bad-pins')
        self._assert_invalid(fx_pin, pin='0' * 64)
        self._assert_invalid(fx_pin, pin=fx_pin['pin'].upper())

        # Wrong source_pin in SQLite meta table
        fx_meta = self._fresh_delivery('bad-meta-pin')
        self._mutate_db(
            fx_meta['job'] / 'state.sqlite',
            "UPDATE meta SET value=? WHERE key='source_pin'",
            ('1' * 64,),
        )
        self._assert_invalid(fx_meta)

        # Unfinished 'attempted' state left in SQLite
        fx_att = self._fresh_delivery('attempted-state')
        self._mutate_db(
            fx_att['job'] / 'state.sqlite',
            "UPDATE letters SET state='attempted', odt_sha=NULL, content_sha=NULL WHERE position=29",
        )
        self._assert_invalid(fx_att)

        # Pending state left in SQLite
        fx_pend = self._fresh_delivery('pending-state')
        self._mutate_db(
            fx_pend['job'] / 'state.sqlite',
            "UPDATE letters SET state='pending', odt_sha=NULL, content_sha=NULL WHERE position=10",
        )
        self._assert_invalid(fx_pend)

        # Non-complete index.json status ('stopped' / 'blocked')
        for bad_status in ('stopped', 'blocked'):
            fx_st = self._fresh_delivery(f'index-{bad_status}')
            idx = copy.deepcopy(fx_st['index'])
            idx['status'] = bad_status
            (fx_st['job'] / 'index.json').write_bytes((json.dumps(idx, sort_keys=True) + '\n').encode('utf-8'))
            self._assert_invalid(fx_st)

    def test_run_exam_refuses_existing_out_and_bad_pin_preserving_sibling_without_office(self):
        fx = self._fresh_delivery('run-exam-guards')
        obs_before = fx['obs_path'].read_bytes()
        sibling_before = fx['sibling'].read_bytes()

        existing_out = self.base / 'existing-letters-out'
        existing_out.mkdir(mode=0o700)
        os.chmod(existing_out, 0o700)
        sentinel = existing_out / 'keep.txt'
        sentinel.write_text('keep\n', encoding='utf-8')

        def forbid_spawn(*_args, **_kwargs):
            raise AssertionError('Subprocess / Office must not run')

        with mock.patch('subprocess.run', side_effect=forbid_spawn), \
             mock.patch('subprocess.Popen', side_effect=forbid_spawn):
            try:
                res = run_exam(fx['obs_path'], existing_out, pin=fx['pin'])
            except (FileExistsError, OSError, ValueError, RuntimeError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertEqual(sentinel.read_text(encoding='utf-8'), 'keep\n')
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)
            self.assertEqual(fx['sibling'].read_bytes(), sibling_before)

            bad_out = self.base / 'bad-pin-letters-out'
            try:
                res = run_exam(fx['obs_path'], bad_out, pin='0' * 64)
            except (ValueError, RuntimeError, OSError):
                pass
            else:
                self.assertIsInstance(res, dict)
                self.assertIs(res.get('valid', False), False)
            self.assertFalse((bad_out / 'job').exists())
            self.assertEqual(fx['obs_path'].read_bytes(), obs_before)
            self.assertEqual(fx['sibling'].read_bytes(), sibling_before)


if __name__ == '__main__':
    unittest.main()
