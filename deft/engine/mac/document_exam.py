"""Exercise the synthetic RTF helper in a fresh directory on the approved mini."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from secrets import token_hex
import stat
import subprocess as sp
import time


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def run(binary, root):
    root.mkdir(mode=0o700)
    passed = []
    times = []

    def invoke(args):
        return sp.run([str(binary), *args], capture_output=True, text=True,
                      stdin=sp.DEVNULL, timeout=15)

    def reject(label, args):
        result = invoke(args)
        require(result.returncode == 1 and not result.stdout and result.stderr.startswith('error:'),
                f'Expected controlled refusal for {label}')
        passed.append(label)

    for label, nonce, custom in [('default', token_hex(8), None),
                                 ('minimum', 'aB-1', 'a.rtf'),
                                 ('maximum', 'C' * 64, 'x' * 48 + '.rtf')]:
        directory = root / label
        directory.mkdir(mode=0o700)
        name = custom or 'brief.rtf'
        args = ['--dir', str(directory), '--nonce', nonce]
        if custom:
            args += ['--name', custom]
        start = time.monotonic()
        result = invoke(args)
        times.append(round((time.monotonic()-start)*1000, 2))
        require(result.returncode == 0, result.stderr)
        require(len(result.stdout.splitlines()) == 1 and len(result.stdout) < 1024, 'Malformed receipt')
        receipt = json.loads(result.stdout)
        require(receipt['documentType'] == 'rtf' and receipt['filename'] == name and
                receipt['nonce'] == nonce and receipt['lines'] == 3 and receipt['rows'] == 2,
                'Wrong receipt')
        require(all(receipt[k] is True for k in ('reopened','nonceVerified','decoyPreserved','noOverwrite')),
                'Incomplete receipt')
        require(sorted(p.name for p in directory.iterdir()) == ['decoy','target'], 'Extra output')
        hashes = {}
        for entry in ['target', 'decoy']:
            subdir = directory / entry
            require(not subdir.is_symlink() and stat.S_IMODE(subdir.stat().st_mode) == 0o700,
                    'Unsafe directory')
            file = subdir / name
            require(list(subdir.iterdir()) == [file] and stat.S_ISREG(file.lstat().st_mode), 'Unexpected file')
            data = file.read_bytes()
            hashes[file] = sha256(data).hexdigest()
            require(hashes[file] == receipt[entry+'Sha256'], 'Digest mismatch')
            require(data.startswith(b'{\\rtf'), 'Missing RTF header')
            reopened = sp.check_output(['/usr/bin/textutil','-convert','txt','-stdout',str(file)],
                                       text=True,timeout=10)
            if entry == 'target':
                require(len(data) == receipt['bytes'], 'Wrong size')
                expected = [f'Synthetic Brief | Nonce {nonce}',
                            f'Row 1 | Code SYN-101 | Rev R01 | Qty 12 | Nonce {nonce}',
                            f'Row 2 | Code SYN-202 | Rev R02 | Qty 24 | Nonce {nonce}']
            else:
                expected = ['Decoy Brief', 'Row 1 | Code DCY-000 | Rev R00 | Qty 0',
                            'Row 2 | Status Untouched']
            require(reopened.splitlines() == expected, 'Reopened text mismatch')
        require(len(set(hashes.values())) == 2, 'Identical outputs')
        passed.append(label)
        reject(label+'-reuse', args)
        require(all(sha256(p.read_bytes()).hexdigest() == h for p,h in hashes.items()), 'Overwrite detected')

    empty = root / 'empty'
    empty.mkdir(mode=0o700)
    alias = root / 'alias'
    alias.symlink_to(root, target_is_directory=True)
    leaf = root / 'leaf'
    leaf.symlink_to(empty, target_is_directory=True)
    valid = ['--dir',str(empty),'--nonce','safe']
    for label, path in [('parent-link',str(alias/'empty')),('leaf-link',str(leaf)+'/'),
                        ('traversal',str(empty)+'/../empty'),('relative','empty'),('root','/')]:
        reject(label, ['--dir',path,'--nonce','safe'])
    for label, flags in [('name-traversal',['--name','../other.rtf']),
                         ('name-newline',['--name','bad.rtf\n']),
                         ('duplicate',['--nonce','second']),('unknown',['--other','value'])]:
        reject(label,valid+flags)
    for label, value in [('short','abc'),('long','a'*65),('newline','safe\n')]:
        reject(label,valid[:-1]+[value])
    require(not list(empty.iterdir()), 'Rejected inputs changed scratch state')
    alias.unlink()
    leaf.unlink()
    return {'passed': len(passed), 'checks': passed, 'processMs': times}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('binary',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    report = run(args.binary.resolve(strict=True),args.output.absolute())
    (args.output/'result.json').write_text(json.dumps(report,indent=2))
    print(json.dumps(report))
