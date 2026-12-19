"""Independent exam for mac/Scene.swift on the authorized Mac mini. Track T, 14 Dec 2026.
Track AI, 14 Dec 2026: expects the hardened self-test (19 controls, 8 secure) and checks that no emitted label
carries a secret hint, independently of the binary.

Usage: python3 -B mac/scene_exam.py <compiled-Scene-binary> <fresh-output-dir>

Runs the offline --self-test, read-only live captures of Finder (or Dock), and negative CLI cases.
Every stdout is parsed strictly, re-hashed and checked against the layout.mjs control schema.
Writes only inside the fresh output directory. Exit 0 only when every check passed.
"""
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess as sp
import sys
import time
import unicodedata

ENVELOPE = {'version', 'generation', 'frame', 'surface', 'app', 'pid', 'trusted', 'secureInput',
            'controlCount', 'truncated', 'controls', 'sha256'}
CONTROL = {'id', 'role', 'label', 'rect', 'surface', 'visible', 'enabled', 'protected'}
FORBIDDEN_SOURCE = (r'AXUIElementPerformAction', r'AXUIElementSetAttributeValue', r'AXUIElementPostKeyboardEvent',
                    r'\bCGEvent', r'URLSession', r'openApplication', r'launchApplication', r'NSWorkspace\.shared\.open',
                    r'\bProcess\(', r'NSTask', r'kAXValueAttribute', r'(?:text|flag|axCopy)\([^)]*"AXValue"')
NEGATIVES = (
    ['--pid', '-1'], ['--pid', 'abc'], ['--pid', '0'], ['--pid', '+5'], ['--pid', '1x'], ['--pid', '99999999999'],
    ['--pid'], ['--pid', '1', '--pid', '2'], ['--max-nodes', '999'], ['--max-nodes', '0'], ['--max-depth', '13'],
    ['--unknown'], ['--surface', 'bad\u0001x'], ['--surface', '../x'], ['--surface', 'a‮b'],
    ['--self-test', '--self-test'], ['--self-test', '--pid', '1'], ['extra'],
)
SECRET_MARKERS = ('SELFTEST-SECRET', 'hunter2', '842910')
# Independent mirror of Scene.swift secretHint. Format characters are removed before matching.
SECRET_HINT = re.compile(
    r'pass(?:word|code|phrase|key)|passwd|secret|confidential|credential|private[ _-]?key|api[ _-]?key|bearer|cookie|'
    r'\bpin\b|token|\botp\b|\b2fa\b|\bmfa\b|security[ _-]?code|\bcvv\b|\bssn\b', re.IGNORECASE)
SELF_TEST_CONTROLS, SELF_TEST_SECURE = 19, 8


def require(condition, reason):
    if not condition:
        raise AssertionError(reason)


def unique(pairs):
    names = [k for k, _ in pairs]
    require(len(set(names)) == len(names), 'duplicate JSON key')
    return dict(pairs)


def reject_constant(token):
    raise AssertionError(f'non-finite JSON constant {token}')


def unsafe(text):
    return any(unicodedata.category(ch) in ('Cc', 'Cf', 'Zl', 'Zp') for ch in text)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def run(binary, args, timeout=30):
    started = time.monotonic()
    proc = sp.run([str(binary), *args], stdin=sp.DEVNULL, capture_output=True, timeout=timeout)
    return proc, time.monotonic() - started


def check_scene(raw, *, self_test, max_nodes=128, pid=None):
    """Strict schema, integrity and hygiene checks on one stdout."""
    require(raw.endswith(b'\n') and raw.count(b'\n') == 1, 'stdout must be one JSON line')
    text = raw.decode('utf-8')
    scene = json.loads(text, object_pairs_hook=unique, parse_constant=reject_constant)
    require(type(scene) is dict, 'scene must be an object')
    expected = ENVELOPE | ({'selfTest', 'checks'} if self_test else set())
    require(set(scene) == expected, f'envelope keys {sorted(set(scene) ^ expected)}')
    require(text == canonical(scene) + '\n', 'stdout is not canonical sorted compact JSON')
    body = {k: v for k, v in scene.items() if k != 'sha256'}
    require(scene['sha256'] == sha256(canonical(body).encode('utf-8')).hexdigest(), 'sha256 mismatch')
    for key, value in (('version', 1), ('generation', 1), ('frame', 1)):
        require(type(scene[key]) is int and scene[key] == value, f'{key} must be 1')
    require(type(scene['surface']) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', scene['surface']),
            'unsafe surface')
    require(type(scene['app']) is str and re.fullmatch(r'[A-Za-z0-9._-]{1,96}', scene['app']), 'unsafe app')
    require(type(scene['pid']) is int and scene['pid'] >= 0, 'pid must be an int')
    if pid is not None:
        require(scene['pid'] == pid, 'captured a different process')
    require(scene['trusted'] is (not self_test), 'trusted flag')
    require(scene['secureInput'] is False, 'secure input must be off')
    require(type(scene['truncated']) is bool, 'truncated must be bool')
    controls = scene['controls']
    require(type(controls) is list and type(scene['controlCount']) is int and scene['controlCount'] == len(controls),
            'controlCount mismatch')
    require(len(controls) <= max_nodes, 'node cap exceeded')
    ids = set()
    for c in controls:
        require(type(c) is dict and set(c) == CONTROL, 'control keys')
        require(type(c['id']) is str and re.fullmatch(r'ax_[0-9a-f]{16}', c['id']) and c['id'] not in ids, 'control id')
        ids.add(c['id'])
        require(type(c['role']) is str and re.fullmatch(r'[a-z]+|ax:[a-z0-9._-]{0,48}|unknown', c['role']), 'role')
        require(type(c['label']) is str and len(c['label']) <= 120 and not unsafe(c['label']) and
                c['label'] == c['label'].strip(), 'label hygiene')
        require(c['surface'] == scene['surface'], 'control surface')
        for key in ('visible', 'enabled', 'protected'):
            require(type(c[key]) is bool, f'{key} must be bool')
        rect = c['rect']
        require(type(rect) is list and len(rect) == 4 and all(type(v) is int and math.isfinite(v) for v in rect) and
                rect[2] >= 0 and rect[3] >= 0, 'rect must be four finite ints with nonnegative size')
        if c['visible']:
            require(rect[2] > 0 and rect[3] > 0, 'visible control has an empty rect')
        if c['role'] == 'secure':
            require(c['label'] == '' and c['protected'] is True and c['enabled'] is False, 'secure node leaked or enabled')
        if c['protected']:
            require(c['role'] == 'secure', 'only secure nodes are protected')
        hint_text = ''.join(ch for ch in c['label'] if unicodedata.category(ch) != 'Cf')
        require(not SECRET_HINT.search(hint_text), 'a label with a secret hint was not redacted')
    require(not unsafe(text.rstrip('\n')), 'control or bidi character in output')
    return scene


def self_test(binary):
    proc, elapsed = run(binary, ['--self-test'], timeout=20)
    require(proc.returncode == 0, f'self-test exit {proc.returncode}: {proc.stderr[:200]!r}')
    require(not any(m.encode() in proc.stdout for m in SECRET_MARKERS), 'self-test leaked a synthetic secret')
    scene = check_scene(proc.stdout, self_test=True)
    require(scene['selfTest'] is True and scene['pid'] == 0 and scene['surface'] == 'macos:self-test:0', 'self-test identity')
    checks = scene['checks']
    require(type(checks) is dict and checks and all(v is True for v in checks.values()), f'self-test checks {checks}')
    for name in ('noValueReads', 'noSecureLabelReads', 'secureChildrenSkipped', 'noLeakedSecrets', 'cycleVisitedOnce',
                 'secureNodes', 'capTruncates', 'depthTruncates', 'notTruncated', 'hintedChildrenSkipped',
                 'shadowedDescriptionRedacted', 'zeroWidthHintRedacted', 'nonTextHintRedacted', 'exactFitNotTruncated'):
        require(checks.get(name) is True, f'missing self-test check {name}')
    roles = [c['role'] for c in scene['controls']]
    require(roles.count('secure') == SELF_TEST_SECURE and len(roles) == SELF_TEST_CONTROLS and scene['truncated'] is False,
            'self-test node shape')
    labels = {c['label'] for c in scene['controls']}
    require('Save exe.txt now' in labels and 'Search' in labels and 'A' * 120 in labels, 'label cleaning')
    require('Value' not in labels, 'a neutral title shadowed a secret description')
    require(not any('OTP' in label or 'pass' in label.lower() for label in labels), 'a hinted non-text label leaked')
    again, _ = run(binary, ['--self-test'], timeout=20)
    require(again.returncode == 0 and again.stdout == proc.stdout, 'self-test is not deterministic')
    return {'elapsedSeconds': elapsed, 'sha256': scene['sha256'], 'controls': len(roles), 'checks': checks}


def target_pid():
    for name in ('Finder', 'Dock'):
        found = sp.run(['/usr/bin/pgrep', '-x', name], capture_output=True, text=True, timeout=10)
        pids = [int(p) for p in found.stdout.split() if p.isdigit()]
        if found.returncode == 0 and len(pids) == 1:
            return name, pids[0]
    raise AssertionError('neither Finder nor Dock is running exactly once')


def live(binary):
    name, pid = target_pid()
    results = {}
    for label, args, cap in (('default', ['--pid', str(pid)], 128),
                             ('bounded', ['--pid', str(pid), '--max-nodes', '5', '--max-depth', '2'], 5),
                             ('surface', ['--pid', str(pid), '--surface', 'macos:exam:finder', '--max-nodes', '16'], 16)):
        proc, elapsed = run(binary, args)
        require(proc.returncode == 0,
                f'{label} live capture exit {proc.returncode}: {proc.stderr.decode(errors="replace").strip()[:80]}')
        scene = check_scene(proc.stdout, self_test=False, max_nodes=cap, pid=pid)
        if label == 'surface':
            require(scene['surface'] == 'macos:exam:finder', 'surface override')
        else:
            require(scene['surface'] == f"macos:{scene['app']}:{pid}", 'default surface')
        require(scene['controlCount'] > 0, f'{label} capture saw no elements')
        results[label] = {'elapsedSeconds': elapsed, 'controls': scene['controlCount'], 'truncated': scene['truncated'],
                          'sha256': scene['sha256'], 'app': scene['app'], 'roles': sorted({c['role'] for c in scene['controls']})}
    require(results['bounded']['controls'] <= 5, 'bounded capture exceeded its cap')
    return {'target': name, 'pid': pid, 'captures': results}


def negatives(binary):
    out = []
    for args in NEGATIVES:
        proc, _ = run(binary, args, timeout=20)
        ok = proc.returncode != 0 and proc.stdout == b''
        out.append({'args': [a.encode('unicode_escape').decode() for a in args], 'exit': proc.returncode, 'ok': ok})
        require(ok, f'negative case {args!r} exited {proc.returncode} with {len(proc.stdout)} stdout bytes')
    return out


def source_scan():
    source = Path(__file__).resolve().with_name('Scene.swift')
    require(source.is_file(), 'mac/Scene.swift not found beside the exam')
    text = source.read_text(encoding='utf-8')
    hits = [pattern for pattern in FORBIDDEN_SOURCE if re.search(pattern, text)]
    require(not hits, f'forbidden APIs in Scene.swift: {hits}')
    return {'sha256': sha256(text.encode()).hexdigest(), 'forbiddenHits': hits}


def main(argv):
    if len(argv) != 3:
        print(json.dumps({'valid': False, 'errors': ['usage: scene_exam.py <Scene-binary> <fresh-output-dir>']}))
        return 2
    binary, out = Path(argv[1]).absolute(), Path(argv[2]).absolute()
    info = binary.lstat() if binary.exists() else None
    if info is None or not stat.S_ISREG(info.st_mode) or not os.access(binary, os.X_OK):
        print(json.dumps({'valid': False, 'errors': ['binary must be a regular executable file']}))
        return 2
    try:
        require(out.parent.resolve(strict=True) == out.parent, 'output parent must be canonical')
        out.mkdir(mode=0o700)
    except (AssertionError, OSError) as error:
        print(json.dumps({'valid': False, 'errors': [f'output directory must be new: {error}']}))
        return 2
    os.chmod(out, 0o700)
    score = {'version': 1, 'binarySha256': sha256(binary.read_bytes()).hexdigest(), 'errors': []}
    started = time.monotonic()
    for name, step in (('source', source_scan), ('selfTest', lambda: self_test(binary)),
                       ('negatives', lambda: negatives(binary)), ('live', lambda: live(binary))):
        try:
            score[name] = step()
        except (AssertionError, sp.SubprocessError, OSError, ValueError, UnicodeError) as error:
            score[name] = None
            score['errors'].append(f'{name}: {error}')
    score['elapsedSeconds'] = time.monotonic() - started
    score['valid'] = not score['errors']
    data = (json.dumps(score, sort_keys=True, indent=2) + '\n').encode('utf-8')
    with open(out / 'score.json', 'xb') as stream:
        stream.write(data)
    print(json.dumps({'valid': score['valid'], 'errors': score['errors'], 'score': str(out / 'score.json')}))
    return 0 if score['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv))
