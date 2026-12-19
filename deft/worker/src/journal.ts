import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash, verify } from 'node:crypto';
import { lockLookbackMs, type LockObservation, type LockReason } from './lock-reason.ts';
import type { Pass } from './vision.ts';

export type State = 'queued' | 'running' | 'paused' | 'approval' | 'uncertain' | 'stopped' | 'done';
export interface Job {
  id: string;
  request: string;
  profile: string;
  state: State;
  reason: string;
  pending: string | null;
  updated: number;
}
export interface Fact {
  seq: number;
  at: number;
  kind: string;
  data: string;
}
export interface Intent {
  generation?: number;
  version?: 2;
  nonce: string;
  task: string;
  machine: string;
  action: string;
  effect: string;
  expires: number;
}
export const digest = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export class Journal {
  db: DatabaseSync;
  machine: string;
  clock: () => number;
  constructor(file: string, machine: string, clock = Date.now) {
    this.machine = machine;
    this.clock = clock;
    this.db = new DatabaseSync(file);
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2500;' +
        'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,key TEXT UNIQUE,request TEXT,profile TEXT,state TEXT,reason TEXT,pending TEXT,updated INTEGER);' +
        'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,task TEXT,at INTEGER,kind TEXT,data TEXT);' +
        'CREATE INDEX IF NOT EXISTS events_by_task ON events(task,seq);' +
        'CREATE TABLE IF NOT EXISTS single_sends(task TEXT PRIMARY KEY,nonce TEXT UNIQUE NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS console_events(seq INTEGER PRIMARY KEY,observed_at INTEGER NOT NULL,received_at INTEGER NOT NULL,state TEXT NOT NULL,source TEXT NOT NULL,changed INTEGER NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS console_lock_reasons(console_seq INTEGER PRIMARY KEY REFERENCES console_events(seq) ON DELETE CASCADE, symbol TEXT NOT NULL, logged_at INTEGER NOT NULL, pid INTEGER NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS grants(task TEXT PRIMARY KEY,pass TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS machine(id INTEGER PRIMARY KEY CHECK(id=1),hold TEXT);' +
        "INSERT OR IGNORE INTO machine VALUES(1,'');",
    );
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }
  event(task: string, kind: string, data: unknown) {
    return Number(
      this.db
        .prepare('INSERT INTO events(task,at,kind,data) VALUES(?,?,?,?)')
        .run(task, this.clock(), kind, JSON.stringify(data)).lastInsertRowid,
    );
  }
  get(id: string): Job {
    const j = this.db
      .prepare('SELECT id,request,profile,state,reason,pending,updated FROM jobs WHERE id=?')
      .get(id);
    if (!j) throw Error('unknown task');
    return j as unknown as Job;
  }
  pass(id: string): Pass | undefined {
    const row = this.db.prepare('SELECT pass FROM grants WHERE task=?').get(id);
    return row ? JSON.parse(String(row.pass)) : undefined;
  }
  enqueue(key: string, request: string, profile: string, pass?: Pass, locked = false) {
    return this.tx(() => {
      const old = this.db.prepare('SELECT id FROM jobs WHERE key=?').get(key);
      if (old) {
        const job = this.get(String(old.id));
        if (
          job.request !== request ||
          job.profile !== profile ||
          JSON.stringify(this.pass(job.id)) !== JSON.stringify(pass)
        )
          throw Error('idempotency conflict');
        return job;
      }
      const id = randomUUID();
      this.db
        .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,NULL,?)')
        .run(id, key, request, profile, 'queued', 'submitted', this.clock());
      if (pass) this.db.prepare('INSERT INTO grants VALUES(?,?)').run(id, JSON.stringify(pass));
      this.event(id, 'queued', { profile });
      if (locked)
        this.set(id, 'paused', 'console locked at submission; unlock the worker and resume');
      return this.get(id);
    });
  }
  recordConsole(data: Record<string, unknown>, active?: string): LockObservation | undefined {
    if (
      !['locked', 'unlocked', 'inactive', 'unknown'].includes(String(data.state)) ||
      !Number.isSafeInteger(data.observedAt) ||
      ![
        'initial',
        'CGSession poll',
        'com.apple.screenIsLocked',
        'com.apple.screenIsUnlocked',
      ].includes(String(data.source))
    )
      return;
    return this.tx(() => {
      const previous = this.db
        .prepare('SELECT state FROM console_events ORDER BY seq DESC LIMIT 1')
        .get();
      const changed = previous?.state !== data.state;
      if (!changed && data.source === 'CGSession poll') return;
      this.db
        .prepare(
          'INSERT INTO console_events(observed_at,received_at,state,source,changed) VALUES(?,?,?,?,?)',
        )
        .run(
          Number(data.observedAt),
          this.clock(),
          String(data.state),
          String(data.source),
          changed ? 1 : 0,
        );
      if (active) this.event(active, 'console-state', { ...data, changed });
      if (data.state === 'locked' && (changed || data.source === 'initial'))
        return this.pendingLockObservation();
    });
  }
  private pendingLockObservation(): LockObservation | undefined {
    const row = this.db
      .prepare(
        `SELECT c.*, r.symbol, (SELECT observed_at FROM console_events WHERE seq<c.seq AND (changed=1 OR source='initial') ORDER BY seq DESC LIMIT 1) AS preceding
       FROM console_events c LEFT JOIN console_lock_reasons r ON r.console_seq=c.seq
       WHERE c.changed=1 ORDER BY c.seq DESC LIMIT 1`,
      )
      .get();
    if (
      !row ||
      row.state !== 'locked' ||
      row.symbol ||
      !['com.apple.screenIsLocked', 'CGSession poll'].includes(String(row.source))
    )
      return;
    return {
      seq: Number(row.seq),
      observedAt: Number(row.observed_at),
      since: Number(row.preceding ?? 0),
    };
  }
  private lockAt(at: number) {
    // An initial sample is a continuity boundary: the helper may have missed an
    // unlock and a second lock while it was offline. Never carry a cause across it.
    return this.db
      .prepare(
        `SELECT c.seq,r.symbol FROM console_events c LEFT JOIN console_lock_reasons r ON r.console_seq=c.seq
       WHERE (c.changed=1 OR c.source='initial') AND COALESCE(r.logged_at,c.observed_at)<=?
       ORDER BY c.seq DESC LIMIT 1`,
      )
      .get(at);
  }
  recordLockReason(observation: LockObservation, evidence: LockReason) {
    if (
      !/^kLWLock[A-Z][A-Za-z0-9]{0,79}$/.test(evidence.symbol) ||
      !Number.isSafeInteger(evidence.loggedAt) ||
      !Number.isSafeInteger(evidence.pid) ||
      evidence.pid <= 0 ||
      evidence.loggedAt < Math.max(observation.since, observation.observedAt - lockLookbackMs) ||
      evidence.loggedAt > observation.observedAt
    )
      return;
    this.tx(() => {
      const inserted = this.db
        .prepare(
          `INSERT OR IGNORE INTO console_lock_reasons(console_seq,symbol,logged_at,pid)
         SELECT seq,?,?,? FROM console_events WHERE seq=? AND observed_at=? AND state='locked' AND changed=1 AND source IN ('com.apple.screenIsLocked','CGSession poll')`,
        )
        .run(
          evidence.symbol,
          evidence.loggedAt,
          evidence.pid,
          observation.seq,
          observation.observedAt,
        );
      if (!inserted.changes) return;
      const paused = this.db
        .prepare(
          "SELECT id,reason,updated FROM jobs WHERE state IN ('paused','uncertain') AND reason LIKE 'console locked%'",
        )
        .all();
      for (const job of paused) {
        if (Number(this.lockAt(Number(job.updated))?.seq) !== observation.seq) continue;
        const reason = String(job.reason) + ' · loginwindow ' + evidence.symbol;
        this.db.prepare('UPDATE jobs SET reason=? WHERE id=?').run(reason, job.id);
        this.event(String(job.id), 'lock-reason', {
          reason,
          consoleSeq: observation.seq,
          loggedAt: evidence.loggedAt,
        });
      }
    });
  }
  consoleHistory(after = 0) {
    return this.db
      .prepare(
        `SELECT c.*,r.symbol AS loginwindow_reason,r.logged_at AS loginwindow_at
        FROM console_events c LEFT JOIN console_lock_reasons r ON r.console_seq=c.seq WHERE c.seq>? ORDER BY c.seq LIMIT 100`,
      )
      .all(after);
  }
  logs(id: string, after = 0, limit = 100): Fact[] {
    this.get(id);
    return this.db
      .prepare('SELECT seq,at,kind,data FROM events WHERE task=? AND seq>? ORDER BY seq LIMIT ?')
      .all(id, after, limit) as unknown as Fact[];
  }
  recent(id: string, kind: string, limit = 10): Fact[] {
    return (
      this.db
        .prepare(
          'SELECT seq,at,kind,data FROM events WHERE task=? AND kind=? ORDER BY seq DESC LIMIT ?',
        )
        .all(id, kind, limit) as unknown as Fact[]
    ).reverse();
  }
  set(id: string, state: State, reason: string, pending: string | null = null) {
    const at = this.clock();
    if ((state === 'paused' || state === 'uncertain') && reason.startsWith('console locked')) {
      const cause = this.lockAt(at)?.symbol;
      if (cause && !reason.includes(' · loginwindow ')) reason += ' · loginwindow ' + String(cause);
    }
    this.db
      .prepare('UPDATE jobs SET state=?,reason=?,pending=?,updated=? WHERE id=?')
      .run(state, reason, pending, at, id);
    this.event(id, state, { reason });
  }
  hold(reason: string) {
    this.db.prepare('UPDATE machine SET hold=? WHERE id=1').run(reason);
  }
  held(): string {
    return String(this.db.prepare('SELECT hold FROM machine WHERE id=1').get()!.hold);
  }
  recover() {
    this.tx(() => {
      for (const row of this.db
        .prepare("SELECT id FROM jobs WHERE state IN ('running','approval')")
        .all()) {
        const job = this.get(String(row.id));
        if (job.state === 'approval') this.set(job.id, 'paused', 'approval expired on restart');
        else if (job.pending) {
          const intent: Intent = JSON.parse(job.pending);
          const issued = this.db
            .prepare(
              "SELECT 1 FROM events WHERE task=? AND kind IN ('execution','dispatch') AND json_extract(data,'$.nonce')=? LIMIT 1",
            )
            .get(job.id, intent.nonce);
          if (intent.version === 2 && !issued)
            this.set(
              job.id,
              'queued',
              'pre-dispatch checkpoint; fresh observation and approval required',
            );
          else
            this.set(job.id, 'uncertain', 'inspect pending action before continuing', job.pending);
        } else this.set(job.id, 'queued', 'recover from checkpoint');
      }
    });
  }
  claim(): Job | undefined {
    if (this.held()) return;
    return this.tx(() => {
      const row = this.db
        .prepare("SELECT id FROM jobs WHERE state='queued' ORDER BY rowid LIMIT 1")
        .get();
      if (!row) return;
      const id = String(row.id);
      this.set(id, 'running', 'observing desktop');
      return this.get(id);
    });
  }
  requireRunning(id: string) {
    if (this.get(id).state !== 'running' || this.held()) throw Error('task interrupted');
    const pass = this.pass(id);
    if (pass && pass.until <= this.clock()) throw Error('Vision pass expired');
  }
  intent(id: string, action: string, effect: string, needsOK: boolean, generation?: number) {
    return this.tx(() => {
      this.requireRunning(id);
      const pass = this.pass(id);
      if (pass && !pass.allow.includes(action)) throw Error('Vision pass forbids this action');
      const intent: Intent = {
        nonce: randomUUID(),
        ...(generation === undefined ? {} : { generation, version: 2 as const }),
        task: id,
        machine: this.machine,
        action,
        effect,
        expires: this.clock() + 300_000,
      };
      this.event(id, 'intent', { ...intent, requiresOwner: needsOK });
      this.set(
        id,
        needsOK ? 'approval' : 'running',
        needsOK ? 'one-time OK required' : 'executing ' + action,
        JSON.stringify(intent),
      );
      return intent;
    });
  }
  approve(id: string, signature: string, pub: string) {
    this.tx(() => {
      const j = this.get(id);
      if (j.state !== 'approval' || !j.pending || this.held()) throw Error('no live approval');
      const intent: Intent = JSON.parse(j.pending);
      if (
        intent.expires <= this.clock() ||
        !verify(null, Buffer.from(j.pending), pub, Buffer.from(signature, 'base64'))
      )
        throw Error('invalid or expired approval');
      this.event(id, 'approval-consumed', { nonce: intent.nonce, fingerprint: digest(j.pending) });
      this.set(id, 'running', 'approved for dispatch', j.pending);
    });
  }
  receipt(id: string, action: string, result: unknown) {
    return this.tx(() => {
      this.requireRunning(id);
      const pending = this.get(id).pending;
      const nonce = pending ? JSON.parse(pending).nonce : null;
      this.db
        .prepare('UPDATE jobs SET pending=NULL,reason=?,updated=? WHERE id=?')
        .run('verified ' + action, this.clock(), id);
      return this.event(id, 'verified', { action, result, nonce });
    });
  }
  interrupt(id: string, reason: string, stop = false) {
    this.tx(() => {
      const j = this.get(id);
      if (j.state === 'done' || j.state === 'stopped') return;
      const uncertain = j.state === 'uncertain' || (j.state === 'running' && !!j.pending);
      this.set(
        id,
        stop ? 'stopped' : uncertain ? 'uncertain' : 'paused',
        reason,
        uncertain ? j.pending : null,
      );
    });
  }
  resume(id: string) {
    this.tx(() => {
      const j = this.get(id);
      if (j.state !== 'paused' && j.state !== 'queued')
        throw Error('resume requires a paused or queued task');
      this.hold('');
      this.set(id, 'queued', 'owner resumed');
    });
  }
  lastResult(id: string, action: string) {
    return this.db
      .prepare(
        "SELECT seq FROM events WHERE task=? AND kind='verified' AND json_extract(data,'$.action')=? ORDER BY seq DESC LIMIT 1",
      )
      .get(id, action);
  }
  prune() {
    const cutoff = this.clock() - 30 * 86400_000;
    this.db
      .prepare(
        'DELETE FROM console_events WHERE received_at<? AND seq<(SELECT max(seq) FROM console_events)',
      )
      .run(cutoff);
    this.tx(() => {
      this.db
        .prepare(
          "DELETE FROM events WHERE task IN (SELECT id FROM jobs WHERE updated<? AND state IN ('done','stopped'))",
        )
        .run(cutoff);
      this.db
        .prepare(
          "DELETE FROM grants WHERE task IN (SELECT id FROM jobs WHERE updated<? AND state IN ('done','stopped'))",
        )
        .run(cutoff);
      this.db
        .prepare("DELETE FROM jobs WHERE updated<? AND state IN ('done','stopped')")
        .run(cutoff);
    });
  }
}
