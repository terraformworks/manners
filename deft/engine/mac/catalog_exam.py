"""Independent runner for mac/CatalogBrief.swift using synthetic catalog.json."""
import argparse, json, stat, subprocess as sp, time
from hashlib import sha256
from pathlib import Path


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), 'Duplicate JSON field')
    return obj


def load_record(path, requested_seed=None):
    require(stat.S_ISREG(path.lstat().st_mode), 'Expected a regular catalog file')
    raw = path.read_bytes()
    report = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)
    require(type(report) is dict, 'Expected a catalog object')
    source = report.get('observed', report)
    require(type(source) is dict, 'Expected an observed record')
    record = {key: source.get(key) for key in ('code', 'revision', 'title', 'quantity')}
    for key in ('code', 'revision', 'title'):
        text = record[key]
        require(type(text) is str and text and text == text.strip(), f'Invalid {key}')
    require(type(record['quantity']) is int and 1 <= record['quantity'] <= 999, 'Invalid quantity')
    if requested_seed is None:
        # A document-only exam cannot vouch for a browser request. Never
        # downgrade a preview (including a revoked one) into that mode.
        require(report.get('explanations', []) == [], 'Preview replay needs the original request seed')
        return record

    # Grade exactly the bytes read above. A file replacement cannot change
    # the handoff between validation and the call to the native tool.
    checker = Path(__file__).resolve().parents[1] / 'replay' / 'catalog-handoff.mjs'
    checked = sp.check_output(['node', str(checker), '-', str(requested_seed)], input=raw, timeout=10)
    require(json.loads(checked) == record, 'Record changed during grading')
    return record


def run(binary, catalog_path, root, requested_seed=None):
    rec = load_record(catalog_path, requested_seed)
    root = root.absolute()
    require('..' not in root.parts and root.parent.resolve(strict=True) == root.parent,
            'Require an unaliased output path')
    root.mkdir(mode=0o700)
    passed = []

    def invoke(target_dir, payload):
        stdin = payload if isinstance(payload, str) else json.dumps(payload, separators=(',', ':')) + '\n'
        return sp.run([str(binary), '--dir', str(target_dir)], input=stdin.encode('utf-8'),
                      capture_output=True, timeout=15)

    def reject(label, target_dir, payload):
        res = invoke(target_dir, payload)
        require(res.returncode > 0 and not res.stdout,
                f'Expected controlled refusal for {label}')
        passed.append(label)

    def outputs(directory, stdout):
        files = {directory/'brief.rtf', directory/'receipt.json'}
        require(set(directory.iterdir()) == files and all(stat.S_ISREG(p.lstat().st_mode) for p in files),
                'Unexpected output files')
        require(len(stdout.splitlines()) == 1 and stdout.endswith(b'\n') and len(stdout) < 4096,
                'Malformed receipt')
        require((directory/'receipt.json').read_bytes() == stdout, 'Saved receipt differs from stdout')
        return (directory/'brief.rtf').read_bytes()

    work = root / 'brief'
    work.mkdir(mode=0o700)
    start = time.monotonic()
    res = invoke(work, rec)
    elapsed_ms = round((time.monotonic() - start) * 1000, 2)
    require(res.returncode == 0, res.stderr or 'CatalogBrief failed')
    data = outputs(work, res.stdout)
    receipt = json.loads(res.stdout)
    require(receipt.get('code') == rec['code'] and receipt.get('revision') == rec['revision'], 'Receipt mismatch')
    require(isinstance(receipt.get('sha256'), str) and len(receipt['sha256']) == 64, 'Invalid receipt sha256')

    brief = work / 'brief.rtf'
    digest = sha256(data).hexdigest()
    require(data.startswith(b'{\\rtf') and digest == receipt['sha256'], 'RTF header or digest mismatch')
    reopened = sp.check_output(['/usr/bin/textutil', '-convert', 'txt', '-stdout', str(brief)], text=True, timeout=10)
    expected = [rec['title'], '1 unit' if rec['quantity'] == 1 else f"{rec['quantity']} units"]
    require(reopened.splitlines() == expected, 'Reopened text mismatch')
    require(receipt.get('paragraphs') == expected and receipt.get('filename') == 'brief.rtf' and
            receipt.get('bytes') == len(data) and receipt.get('quantity') == rec['quantity'] and
            receipt.get('documentType') == 'rtf' and receipt.get('reopened') is True and
            receipt.get('noOverwrite') is True, 'Incomplete receipt')
    verified_ms = round((time.monotonic() - start) * 1000, 2)
    passed.append('positive')

    # Exercise the private CLI's full syntax independently of the narrower browser fixture.
    boundary = root/'boundary'
    boundary.mkdir(mode=0o700)
    sample = dict(quantity=1, title='Copper Relay', revision='R99', code='AB-1')
    formatted = json.dumps(sample, indent=2).ljust(4096)
    single = invoke(boundary, formatted)
    require(single.returncode == 0, 'Valid 4096-byte handoff rejected')
    single_data = outputs(boundary, single.stdout)
    single_receipt = json.loads(single.stdout)
    require(single_receipt['paragraphs'] == ['Copper Relay', '1 unit'] and
            single_receipt['sha256'] == sha256(single_data).hexdigest(), 'Wrong singular receipt')
    passed.append('formatted-boundary')

    # Reused destination must fail without altering existing bytes.
    alt_qty = rec['quantity'] - 1 if rec['quantity'] > 1 else 2
    reject('reuse-same', work, rec)
    reject('reuse-other', work, {**rec, 'quantity': alt_qty})
    require(outputs(work, res.stdout) == data, 'Existing brief overwritten')

    # Symlink directory targets (existing, leaf, and parent alias) must be rejected.
    scratch = root / 'scratch'
    scratch.mkdir(mode=0o700)
    work_link, leaf_link, alias = root / 'work-link', root / 'leaf-link', root / 'alias'
    work_link.symlink_to(work, target_is_directory=True)
    leaf_link.symlink_to(scratch, target_is_directory=True)
    alias.symlink_to(root, target_is_directory=True)
    try:
        for label, target in [('symlink-existing', work_link), ('symlink-leaf', leaf_link),
                              ('symlink-parent', alias / 'scratch')]:
            reject(label, target, rec)
        require(outputs(work, res.stdout) == data and not list(scratch.iterdir()), 'Symlink call mutated state')

        # Malformed records, wrong types, and invalid quantities.
        bad_payloads = [
            ('malformed-json', '{"code":'), ('malformed-array', '[]'),
            ('missing-field', {k: rec[k] for k in ('code', 'revision', 'title')}),
            ('extra-field', {**rec, 'extra': 1}), ('newline-title', {**rec, 'title': rec['title'] + '\n'}),
            ('wrong-code-type', {**rec, 'code': 123}), ('wrong-rev-type', {**rec, 'revision': 1}),
            ('wrong-title-type', {**rec, 'title': 99}), ('qty-string', {**rec, 'quantity': str(rec['quantity'])}),
            ('qty-bool', {**rec, 'quantity': True}), ('qty-float', {**rec, 'quantity': 42.5}),
            ('qty-null', {**rec, 'quantity': None}), ('qty-zero', {**rec, 'quantity': 0}),
            ('qty-negative', {**rec, 'quantity': -1}),
            ('qty-overflow', {**rec, 'quantity': 1000}),
            ('qty-integral-float', {**rec, 'quantity': 42.0}),
            ('qty-exponent', json.dumps(sample).replace('"quantity": 1', '"quantity": 1e0')),
            ('wrong-code', {**rec, 'code': 'A-1234'}),
            ('wrong-revision', {**rec, 'revision': 'R00'}),
            ('title-whitespace', {**rec, 'title': rec['title'] + ' '}),
            ('title-lookalike', {**rec, 'title': 'Pаrt'}),
            ('duplicate-key', '{"quantity":42,' + json.dumps(rec, sort_keys=True, separators=(',', ':'))[1:]),
            ('duplicate-escaped-key', r'{"\u0063ode":"AB-1",' + json.dumps(sample)[1:]),
            ('trailing-comma', json.dumps(sample)[:-1] + ',}'),
            ('oversized', formatted + ' '),
        ]
        for label, payload in bad_payloads:
            reject(label, scratch, payload)
        require(not list(scratch.iterdir()) and outputs(work,res.stdout) == data, 'Rejected inputs mutated state')
    finally:
        for link in (work_link, leaf_link, alias):
            link.unlink(missing_ok=True)

    return {
        'passed': len(passed), 'checks': passed, 'code': rec['code'], 'revision': rec['revision'],
        'requestVerified': requested_seed is not None,
        'sha256': digest, 'brief': brief.name, 'paragraphs': expected, 'receiptMatchesStdout': True,
        'elapsedMs': elapsed_ms, 'verifiedMs': verified_ms,
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('binary', type=Path)
    parser.add_argument('catalog', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('seed', nargs='?', help='Original request seed for a verified preview replay')
    args = parser.parse_args()
    require(not args.output.exists() and not args.output.is_symlink(), 'Output directory must be fresh')
    root = args.output
    report = run(args.binary.resolve(strict=True), args.catalog, root, args.seed)
    with (root / 'result.json').open('x', encoding='utf-8') as result:
        json.dump(report, result, indent=2)
    print(json.dumps(report))
