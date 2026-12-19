"""Independent read-only audit of a synthetic soak campaign folder. CU audit lane, 13 Dec 2026.

grade(root, mode) rebuilds the expected manifest from startEpoch and mode, then cross-checks the
campaign summary, each worker phase, job/audit.jsonl, the read-only SQLite ledger, started.json,
job/result.json and the native case artifacts. It imports no campaign or runner code, ignores any
stored pass flag and writes nothing. Limit: this is trusted local telemetry. A coherent forged
evidence set is not authenticated.
"""
from hashlib import sha256
from io import BytesIO
import json
import math
import os
from pathlib import Path
import sqlite3
import stat
import sys

MODES = {'smoke': (22, 16), 'five-hours': (18000, 9000)}
NAMES = ('expiry', 'resume', 'revision')
EXPECTED_ATTEMPTS = (('anchor', 'r1'), ('delayed', 'r1'), ('anchor', 'r2'))
PHASE_KEYS = {'name', 'pid', 'exitCode', 'startedEpoch', 'endedEpoch', 'startedMono', 'endedMono',
              'peakRssKiB', 'result'}
RESULT_KEYS = {'status', 'proofs', 'metrics', 'started', 'now', 'dispatches', 'waitedSeconds'}
EVENTS = {'open', 'begin', 'finish', 'waiting', 'woke', 'result'}
JSON_LIMIT, PNG_LIMIT = 4 << 20, 64 << 20
LIMITATION = ('Trusted local telemetry only: a coherent forged evidence set is not authenticated. '
              'Smoke never qualifies five-hour endurance.')


class Invalid(Exception):
    pass


def _int(v, low=0):
    return type(v) is int and v >= low


def _num(v, low=0):
    return type(v) in (int, float) and math.isfinite(v) and v >= low


def _unique(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise Invalid(f'Duplicate JSON key {key!r}')
        out[key] = value
    return out


def _no_constant(token):
    raise Invalid(f'Non-finite JSON constant {token}')


def _loads(text, label):
    try:
        return json.loads(text, object_pairs_hook=_unique, parse_constant=_no_constant)
    except (ValueError, RecursionError) as error:
        raise Invalid(f'{label} is not strict JSON') from error


def _read(path, limit, label):
    """Bounded read of a regular, non-symlink file."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0))
    except FileNotFoundError:
        raise Invalid(f'{label} is missing') from None
    except OSError:
        raise Invalid(f'{label} is not a plain file') from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise Invalid(f'{label} is not a bounded regular file')
        chunks, total = [], 0
        while chunk := os.read(fd, min(1 << 20, limit + 1 - total)):
            chunks.append(chunk)
            total += len(chunk)
            if total > limit:
                raise Invalid(f'{label} is too large')
        return b''.join(chunks)
    finally:
        os.close(fd)


def _json(path, label):
    raw = _read(path, JSON_LIMIT, label)
    try:
        return _loads(raw.decode('utf-8'), label)
    except UnicodeDecodeError:
        raise Invalid(f'{label} is not UTF-8') from None


def _plain_dir(path, label):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        raise Invalid(f'{label} is missing') from None
    if not stat.S_ISDIR(info.st_mode):
        raise Invalid(f'{label} is not a plain directory')


def _case_name(slot_id, revision):
    return 'case-' + sha256(json.dumps([slot_id, revision]).encode('utf-8')).hexdigest()


def expected_manifest(start, mode):
    target, delay = MODES[mode]
    deadline = start + target + 60
    anchor = {'id': 'anchor', 'revision': 'r1', 'released': start, 'deadline': deadline}
    delayed = {'id': 'delayed', 'revision': 'r1', 'released': start + delay, 'deadline': deadline}
    revised = {'id': 'anchor', 'revision': 'r2', 'released': start + target, 'deadline': deadline}
    return {'version': 1, 'mode': mode, 'startEpoch': start, 'targetSeconds': target, 'stages': [
        {'name': 'expiry', 'leaseUntil': start + 8, 'schedule': [anchor, delayed]},
        {'name': 'resume', 'leaseUntil': deadline, 'schedule': [anchor, delayed]},
        {'name': 'revision', 'leaseUntil': deadline, 'schedule': [revised, delayed]},
    ]}


def _same(a, b):
    """Deep equality that also requires identical types (True != 1, 8.0 != 8)."""
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(map(_same, a, b))
    return a == b


def _png_pixels(data):
    """Verify and unfilter the native fixture PNG before comparing its pixels."""
    from PIL import Image
    try:
        with Image.open(BytesIO(data), formats=('PNG',)) as image:
            if image.size != (960, 540) or image.mode != 'RGB' or image.is_animated:
                return None
            image.verify()
        # Pillow requires a new image after verify(). Comparing decompressed
        # scanlines directly would count two filter choices as a frame change.
        with Image.open(BytesIO(data), formats=('PNG',)) as image:
            return image.tobytes()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return None


class Audit:
    def __init__(self, root, mode):
        self.root, self.mode, self.errors, self.facts = root, mode, [], {}

    def need(self, condition, message):
        if not condition:
            self.errors.append(message)
        return bool(condition)

    # --- campaign summary and manifest -------------------------------------------------
    def summary_and_manifest(self):
        summary = _json(self.root / 'result.json', 'result.json')
        manifest = _json(self.root / 'manifest.json', 'manifest.json')
        if type(summary) is not dict or type(manifest) is not dict:
            raise Invalid('Summary and manifest must be JSON objects')
        start = summary.get('startEpoch')
        if not _int(start) or manifest.get('startEpoch') != start or type(manifest.get('startEpoch')) is not int:
            raise Invalid('startEpoch is missing or differs between summary and manifest')
        expected = expected_manifest(start, self.mode)
        self.need(_same(manifest, expected),
                  'manifest.json differs from the independently rebuilt schedule')
        return summary, expected

    def summary(self, s, spec):
        target, start = spec['targetSeconds'], spec['startEpoch']
        need, baseline = self.need, len(self.errors)
        need(s.get('version') == 1 and type(s.get('version')) is int, 'Summary version must be 1')
        need(s.get('mode') == self.mode, 'Summary mode differs from the graded mode')
        need(s.get('status') == 'complete', 'Campaign status is not complete')
        for key in ('endEpoch',):
            need(_int(s.get(key)), f'{key} must be integer epoch seconds')
        for key in ('startedMono', 'endedMono', 'elapsedSeconds', 'waitedSeconds'):
            need(_num(s.get(key)), f'{key} must be a finite nonnegative number')
        if len(self.errors) > baseline:
            raise Invalid('Summary fields are malformed')
        elapsed = s['endedMono'] - s['startedMono']
        need(abs(s['elapsedSeconds'] - elapsed) <= 1e-6, 'elapsedSeconds differs from endedMono - startedMono')
        need(target <= elapsed <= target + 65, f'Monotonic duration {elapsed:.3f}s is outside [{target}, {target + 65}]')
        need(s['endEpoch'] >= start + target, 'Epoch end is before start + targetSeconds')
        slack = max(2.0, elapsed / 1000)
        need(abs((s['endEpoch'] - start) - elapsed) <= slack, 'Epoch and monotonic durations disagree')
        need(s['waitedSeconds'] > 0, 'No measured wait')
        need('error' not in s, 'A complete summary must not carry an error')
        coverage = [v for k in ('missingCoverage', 'limitations') if k in s for v in [s[k]]]
        need(all(type(v) is list and all(type(x) is str and x for x in v) for v in coverage) and
             any(coverage), 'Summary must disclose a nonempty coverage or limitations list')
        text = ' '.join(x for v in coverage if type(v) is list for x in v if type(x) is str).lower()
        if self.mode == 'smoke':
            need('five-hour' in text, 'Smoke summary must disclose that it is not five-hour qualification')
        return elapsed

    # --- worker phases --------------------------------------------------------------------
    def phases(self, s, spec):
        phases = s.get('phases')
        if type(phases) is not list or len(phases) != 3:
            raise Invalid('Expected exactly three phase records')
        start, target = spec['startEpoch'], spec['targetSeconds']
        delayed_release = spec['stages'][0]['schedule'][1]['released']
        need, baseline = self.need, len(self.errors)
        for index, (phase, stage) in enumerate(zip(phases, spec['stages'])):
            label = f'phase {index} ({stage["name"]})'
            if type(phase) is not dict or set(phase) != PHASE_KEYS:
                raise Invalid(f'{label} has unexpected fields')
            need(phase['name'] == stage['name'], f'{label} is out of order')
            need(_int(phase['pid'], 1), f'{label} pid must be a positive integer')
            need(phase['exitCode'] == 0 and type(phase['exitCode']) is int, f'{label} exitCode is not 0')
            need(_int(phase['peakRssKiB'], 1), f'{label} peakRssKiB must be a positive integer')
            for key in ('startedEpoch', 'endedEpoch'):
                need(_int(phase[key]), f'{label} {key} must be integer epoch seconds')
            for key in ('startedMono', 'endedMono'):
                need(_num(phase[key]), f'{label} {key} must be finite')
            r = phase['result']
            if type(r) is not dict or set(r) != RESULT_KEYS or type(r['metrics']) is not dict:
                raise Invalid(f'{label} result has unexpected fields')
            need(_int(r['started']) and _int(r['now']) and _int(r['dispatches']) and _num(r['waitedSeconds']),
                 f'{label} result has malformed numbers')
            m = r['metrics']
            need(m.get('verified') == index + 1 and type(m.get('verified')) is int and
                 m.get('failed') == 0 and type(m.get('failed')) is int and
                 m.get('unfinished') == 0 and type(m.get('unfinished')) is int,
                 f'{label} metrics must show {index + 1} verified and no failed or unfinished attempts')
            need(r['dispatches'] == 1, f'{label} must dispatch exactly once')
            proofs = {row['id']: row['revision'] for row in stage['schedule']}
            if index == 0:
                del proofs['delayed']
            need(_same(r['proofs'], proofs), f'{label} proofs differ from {proofs}')
            need(r['status'] == ('expired' if index == 0 else 'complete'),
                 f'{label} status must be {"expired" if index == 0 else "complete"}')
        if len(self.errors) > baseline:
            raise Invalid('Phase records are malformed')

        pids = [p['pid'] for p in phases]
        need(len(set(pids)) == 3, 'Worker PIDs must be three distinct processes')
        epochs = [s['startEpoch']] + [v for p in phases for v in (p['startedEpoch'], p['endedEpoch'])] + [s['endEpoch']]
        monos = [s['startedMono']] + [v for p in phases for v in (p['startedMono'], p['endedMono'])] + [s['endedMono']]
        need(epochs == sorted(epochs), 'Phase epoch times are out of order')
        need(monos == sorted(monos), 'Phase monotonic times are out of order')
        for index, p in enumerate(phases):
            r = p['result']
            need(p['startedEpoch'] <= r['now'] <= p['endedEpoch'], f'phase {index} result time is outside its process')
            mono = p['endedMono'] - p['startedMono']
            need(abs((p['endedEpoch'] - p['startedEpoch']) - mono) <= max(2.0, mono / 1000),
                 f'phase {index} epoch and monotonic durations disagree')
        expiry, resume, revision = phases
        need(expiry['result']['now'] >= spec['stages'][0]['leaseUntil'], 'Expiry phase did not reach its lease end')
        need(expiry['endedEpoch'] < delayed_release, 'Expiry phase ended after the delayed release')
        need(resume['startedEpoch'] < delayed_release <= resume['result']['now'],
             'Resume phase did not span the delayed release')
        for p in (expiry, resume):
            need(p['result']['waitedSeconds'] > 0, f'{p["name"]} phase did not wait')
        need(revision['startedEpoch'] >= start + target and revision['startedMono'] >= s['startedMono'] + target,
             'Revision phase started before both clocks reached targetSeconds')
        need(s.get('dispatches') == 3 and type(s.get('dispatches')) is int, 'Summary dispatches must be 3')
        for p in phases:
            # Worker waits are sums of integer epoch steps inside the worker's own epoch span.
            need(p['result']['waitedSeconds'] <= p['endedEpoch'] - p['startedEpoch'],
                 f'{p["name"]} phase wait exceeds its own duration')
        # The parent waits only between the resume and revision workers.
        parent = s['waitedSeconds'] - sum(p['result']['waitedSeconds'] for p in phases)
        need(0 <= parent <= revision['startedMono'] - resume['endedMono'] + 1e-6,
             'Summary wait does not match the worker waits plus the parent gap')
        need(s.get('peakChildRssKiB') == max(p['peakRssKiB'] for p in phases) and
             type(s.get('peakChildRssKiB')) is int, 'peakChildRssKiB must be the largest phase peak')
        started = {p['result']['started'] for p in phases}
        need(len(started) == 1 and s['startEpoch'] <= expiry['startedEpoch'] <= next(iter(started)),
             'Phase results disagree on the run origin')
        return phases

    # --- audit log ------------------------------------------------------------------------
    def audit_log(self, job, spec, phases, origin):
        raw = _read(job / 'audit.jsonl', JSON_LIMIT * 4, 'job/audit.jsonl')
        try:
            text = raw.decode('utf-8')
        except UnicodeDecodeError:
            raise Invalid('job/audit.jsonl is not UTF-8') from None
        if not text.endswith('\n'):
            raise Invalid('job/audit.jsonl has an unterminated line')
        events = []
        for number, line in enumerate(text.split('\n')[:-1], 1):
            event = _loads(line, f'audit line {number}')
            if type(event) is not dict or event.get('event') not in EVENTS or not _int(event.get('now')):
                raise Invalid(f'audit line {number} is not a known timed event')
            events.append(event)
        need = self.need
        nows = [e['now'] for e in events]
        need(nows == sorted(nows), 'Audit timestamps go backwards')
        segments, current = [], None
        for event in events:
            if event['event'] == 'open':
                if current is not None:
                    raise Invalid('Audit run opened before the previous run recorded a result')
                current = [event]
            elif current is None:
                raise Invalid('Audit event outside an opened run')
            else:
                current.append(event)
                if event['event'] == 'result':
                    segments.append(current)
                    current = None
        if current is not None or len(segments) != 3:
            raise Invalid('Expected exactly three complete audited runs')
        starts = {}
        for index, (segment, stage, phase) in enumerate(zip(segments, spec['stages'], phases)):
            label = f'audit run {index} ({stage["name"]})'
            opened, result = segment[0], segment[-1]
            need(set(opened) == {'event', 'now', 'started', 'leaseUntil', 'schedule'} and
                 _same(opened['leaseUntil'], stage['leaseUntil']) and _same(opened['schedule'], stage['schedule']),
                 f'{label} opened with a different lease or schedule')
            need(_same(opened['started'], origin), f'{label} has a different origin')
            need(phase['startedEpoch'] <= opened['now'], f'{label} opened before its worker started')
            if index == 0:
                need(opened['now'] == origin, 'First audited run does not match started.json')
            need(_same({k: v for k, v in result.items() if k != 'event'}, phase['result']),
                 f'{label} result differs from the phase record')
            slot_id, revision = EXPECTED_ATTEMPTS[index]
            row = next(r for r in stage['schedule'] if r['id'] == slot_id)
            body = segment[1:-1]
            begins = [e for e in body if e['event'] == 'begin']
            finishes = [e for e in body if e['event'] == 'finish']
            if not need(len(begins) == 1 and len(finishes) == 1, f'{label} must hold exactly one begin/finish pair'):
                continue
            b, f = begins[0], finishes[0]
            need(body.index(b) < body.index(f), f'{label} finish precedes begin')
            need(set(b) == {'event', 'id', 'revision', 'now', 'directory'} and
                 (b['id'], b['revision']) == (slot_id, revision), f'{label} began an unexpected attempt')
            need(type(b.get('directory')) is str and b['directory'] == _case_name(slot_id, revision),
                 f'{label} case directory is not the expected contained name')
            need(set(f) == {'event', 'id', 'revision', 'dispatched', 'now', 'verified', 'error'} and
                 (f['id'], f['revision']) == (slot_id, revision) and f['verified'] is True and f['error'] is None,
                 f'{label} did not finish its attempt verified')
            need(row['released'] <= b['now'] <= f.get('dispatched', -1) <= f['now'] < min(row['deadline'], stage['leaseUntil']),
                 f'{label} attempt is outside its release, lease or deadline window')
            # Only the independently computed contained name is ever opened.
            starts[(slot_id, revision)] = (b['now'], f['now'], _case_name(slot_id, revision))
            woke = waited = 0
            wake = {0: stage['leaseUntil'], 1: row['released'], 2: row['released']}[index]
            for position, e in enumerate(body):
                if e['event'] == 'waiting':
                    need(set(e) == {'event', 'now', 'wake'} and e['wake'] == wake and e['now'] < wake,
                         f'{label} waited for an unexpected wake time')
                elif e['event'] == 'woke':
                    prior = body[position - 1] if position else None
                    need(set(e) == {'event', 'now', 'wake', 'waitedSeconds'} and _num(e['waitedSeconds']) and
                         prior is not None and prior['event'] == 'waiting' and prior['wake'] == e['wake'] and
                         e['now'] - e['waitedSeconds'] >= prior['now'] and e['waitedSeconds'] > 0,
                         f'{label} has an unpaired or inconsistent wake')
                    if _num(e.get('waitedSeconds')):
                        waited += e['waitedSeconds']
                        woke += 1
            need(waited == result.get('waitedSeconds'), f'{label} audited waits differ from its result')
            if index < 2:
                need(woke > 0 and waited > 0, f'{label} shows no actual wait')
        need(segments[0][-1].get('now', 0) >= spec['stages'][0]['leaseUntil'], 'Expiry was not observed')
        return starts

    # --- SQLite ledger --------------------------------------------------------------------
    def ledger(self, job, spec, starts, final_proofs):
        path = job / 'state.sqlite'
        try:
            info = os.lstat(path)
        except FileNotFoundError:
            raise Invalid('job/state.sqlite is missing') from None
        if not stat.S_ISREG(info.st_mode) or info.st_size == 0:
            raise Invalid('job/state.sqlite is not a plain nonempty file')
        for sidecar in ('-journal', '-wal'):
            if os.path.lexists(str(path) + sidecar):
                raise Invalid('job/state.sqlite has an uncommitted sidecar')
        try:
            db = sqlite3.connect(path.absolute().as_uri() + '?mode=ro', uri=True)
        except sqlite3.Error:
            raise Invalid('job/state.sqlite cannot be opened read-only') from None
        try:
            db.execute('PRAGMA query_only=ON')
            if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise Invalid('job/state.sqlite fails quick_check')
            tables = {name for (name,) in db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")}
            if tables != {'manifest', 'attempts'}:
                raise Invalid(f'Unexpected ledger tables {sorted(tables)}')
            for table, cols in (('manifest', ['id', 'revision', 'released', 'deadline']),
                                ('attempts', ['id', 'revision', 'started', 'finished', 'verified'])):
                if [row[1] for row in db.execute(f'PRAGMA table_info({table})')] != cols:
                    raise Invalid(f'Ledger table {table} has unexpected columns')
            manifest = db.execute('SELECT id, revision, released, deadline FROM manifest').fetchall()
            attempts = db.execute('SELECT id, revision, started, finished, verified FROM attempts').fetchall()
        except sqlite3.Error:
            raise Invalid('job/state.sqlite could not be read') from None
        finally:
            db.close()
        final = {(r['id'], r['revision'], r['released'], r['deadline']) for r in spec['stages'][2]['schedule']}
        self.need(len(manifest) == 2 and set(manifest) == final, 'Ledger manifest differs from the final schedule')
        keys = [(a[0], a[1]) for a in attempts]
        self.need(sorted(keys) == sorted(EXPECTED_ATTEMPTS) and len(set(keys)) == 3,
                  'Ledger must hold exactly anchor:r1, delayed:r1 and anchor:r2 attempts')
        for slot_id, revision, started, finished, verified in attempts:
            label = f'ledger attempt {slot_id}:{revision}'
            if not self.need(type(started) is int and type(finished) is int and type(verified) is int and verified == 1,
                             f'{label} is not finished and verified'):
                continue
            audited = starts.get((slot_id, revision))
            self.need(audited is not None and audited[:2] == (started, finished),
                      f'{label} times differ from the audit log')
        current = {r[0]: r[1] for r in manifest}
        proofs = {a[0]: a[1] for a in attempts if a[4] == 1 and type(a[4]) is int and current.get(a[0]) == a[1]}
        self.need(_same(proofs, {'anchor': 'r2', 'delayed': 'r1'}) and _same(final_proofs, proofs),
                  'Current ledger proofs must be anchor:r2 and delayed:r1')

    # --- native case artifacts ------------------------------------------------------------
    def native(self, job, starts):
        for slot_id, revision in EXPECTED_ATTEMPTS:
            label = f'native case {slot_id}:{revision}'
            entry = starts.get((slot_id, revision))
            if not self.need(entry is not None, f'{label} has no audited directory'):
                continue
            case = job / entry[2]
            try:
                _plain_dir(case, label)
                result = _json(case / 'result.json', label + ' result.json')
                pngs = {name: _read(case / name, PNG_LIMIT, f'{label} {name}') for name in ('before.png', 'after.png')}
            except Invalid as error:
                self.errors.append(str(error))
                continue
            if not self.need(type(result) is dict, f'{label} result is not an object'):
                continue
            self.need(result.get('backend') == 'GTK4/Xvfb/XTest', f'{label} backend is not GTK4/Xvfb/XTest')
            self.need(_same(result.get('before'), {'split': 180, 'revision': 0, 'total': 360}),
                      f'{label} before state differs')
            self.need(_same(result.get('after'), {'split': 186, 'revision': 1, 'total': 360}),
                      f'{label} after state differs')
            for key in ('protectedTrackUnchanged', 'corruptRejected'):
                self.need(result.get(key) is True, f'{label} {key} is not true')
            steps = result.get('stepMs')
            self.need(type(steps) is list and steps and all(_num(x) and x > 0 for x in steps),
                      f'{label} has no measured step times')
            decoded = {name: _png_pixels(data) for name, data in pngs.items()}
            for name, pixels in decoded.items():
                self.need(pixels is not None, f'{label} {name} is not a valid PNG with decoded image data')
            self.need(pngs['before.png'] != pngs['after.png'] and
                      (None in decoded.values() or decoded['before.png'] != decoded['after.png']),
                      f'{label} before and after images are identical')

    def untracked_cases(self, job):
        # exam runs leave only the three audited case folders and their sibling .log files.
        allowed = {_case_name(*key) + suffix for key in EXPECTED_ATTEMPTS for suffix in ('', '.log')}
        extra = sorted(name for name in os.listdir(job) if name.startswith('case-') and name not in allowed)
        self.need(not extra, f'Untracked case evidence under job: {extra[:5]}')

    def metrics(self, phases, starts, origin):
        """Recompute each phase's interval-union metrics from the audited attempt prefix."""
        for index, phase in enumerate(phases):
            r, now = phase['result'], phase['result']['now']
            spans = []
            for key in EXPECTED_ATTEMPTS[:index + 1]:
                if key not in starts:
                    return
                begin, end = starts[key][:2]
                low, high = max(begin, origin), min(end, now)
                if low < high:
                    spans.append((low, high))
            active, reach = 0, origin
            for low, high in sorted(spans):
                if high > reach:
                    active += high - max(low, reach)
                    reach = high
            elapsed = now - origin
            m = r['metrics']
            self.need(set(m) == {'verified', 'failed', 'unfinished', 'activeSeconds', 'idleSeconds',
                                 'elapsedSeconds', 'peakRssKiB'} and
                      _same([m.get('activeSeconds'), m.get('idleSeconds'), m.get('elapsedSeconds')],
                            [active, elapsed - active, elapsed]) and
                      (m.get('peakRssKiB') is None or _int(m.get('peakRssKiB'), 1)),
                      f'phase {index} metrics differ from the recomputed {active}s active of {elapsed}s')

    def run(self):
        root = self.root
        _plain_dir(root, 'campaign root')
        if stat.S_IMODE(os.lstat(root).st_mode) & 0o077:
            self.errors.append('campaign root is not private')
        summary, spec = self.summary_and_manifest()
        if type(summary) is not dict:
            raise Invalid('result.json is not an object')
        self.facts['elapsedSeconds'] = self.summary(summary, spec)
        phases = self.phases(summary, spec)
        job = root / 'job'
        _plain_dir(job, 'job directory')
        origin = _json(job / 'started.json', 'job/started.json')
        if not _int(origin):
            raise Invalid('job/started.json is not integer epoch seconds')
        self.need(_same(phases[0]['result']['started'], origin), 'Phase origin differs from job/started.json')
        self.need(_same(_json(job / 'result.json', 'job/result.json'), phases[2]['result']),
                  'job/result.json differs from the revision phase result')
        starts = self.audit_log(job, spec, phases, origin)
        self.ledger(job, spec, starts, phases[2]['result']['proofs'])
        self.metrics(phases, starts, origin)
        self.untracked_cases(job)
        self.native(job, starts)
        self.facts.update(startEpoch=spec['startEpoch'], targetSeconds=spec['targetSeconds'],
                          pids=[p['pid'] for p in phases], dispatches=summary['dispatches'])


def grade(root: Path, mode='smoke') -> dict:
    if mode not in MODES:
        return dict(valid=False, errors=[f'Unknown mode {mode!r}'], mode=mode, limitations=[LIMITATION])
    audit = Audit(Path(root).absolute(), mode)
    try:
        audit.run()
    except Invalid as error:
        audit.errors.append(str(error))
    except (OSError, ValueError, KeyError, TypeError, IndexError, StopIteration) as error:
        audit.errors.append(f'Audit could not complete: {type(error).__name__}')
    errors = list(dict.fromkeys(audit.errors))
    return dict(valid=not errors, errors=errors, mode=mode, root=str(audit.root),
                checked=audit.facts if not errors else {}, limitations=[LIMITATION])


def main(argv):
    modes = {'--smoke': 'smoke', '--five-hours': 'five-hours'}
    roots = [a for a in argv if not a.startswith('--')]
    flags = [a for a in argv if a.startswith('--')]
    if len(roots) != 1 or len(flags) != 1 or flags[0] not in modes:
        print(json.dumps(dict(valid=False, errors=['Usage: python3 -B linux/soak_audit.py ROOT --smoke|--five-hours'])))
        return 2
    result = grade(Path(roots[0]), modes[flags[0]])
    print(json.dumps(result, sort_keys=True))
    return 0 if result['valid'] else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
