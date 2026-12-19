import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Worklog } from './worklog.mjs'
import { runReady, MAX_LIMIT } from './jobs.mjs'
import { generateCatalog } from './browser/catalog.mjs'
import { gradeCatalog } from './replay/catalog-exam.mjs'

const VALID_STATUSES = new Set(['complete', 'partial', 'cancelled'])
const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function checkInputs({ path, jobId, requests, workers, limit, signal }) {
  if (typeof path !== 'string' || path.length === 0) throw new TypeError('Invalid path')
  if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 256) throw new TypeError('Invalid jobId')
  if (!Array.isArray(requests) || requests.length === 0) throw new TypeError('Invalid requests')
  if (!Array.isArray(workers) || workers.length === 0 || Array.from(workers).some(w => typeof w !== 'function')) {
    throw new TypeError('Invalid workers')
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be an integer in 1..${MAX_LIMIT}`)
  }
  if (signal !== undefined && (
    !signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean' ||
    typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'
  )) throw new TypeError('Invalid signal')
}

function normalizeRequests(jobId, requests) {
  const catalogs = new Map(), seen = new Set(), entries = []
  for (let index = 0; index < requests.length; index += 1) {
    const raw = requests[index]
    if (!isPlain(raw)) throw Error('Invalid request')
    const { code, revision, seed } = raw
    if (typeof code !== 'string' || code.trim().length === 0 || code.length > 64 ||
        typeof revision !== 'string' || revision.trim().length === 0 || revision.length > 64 ||
        !Number.isSafeInteger(seed) || seed < 1 || seed > 1000) throw Error('Invalid request fields')
    const key = `${seed}/${code}/${revision}`
    if (seen.has(key)) throw Error(`Duplicate request: ${key}`)
    seen.add(key)

    let catalog = catalogs.get(seed)
    if (!catalog) { catalog = generateCatalog(seed); catalogs.set(seed, catalog) }
    const matches = catalog.records.filter(r => r.code === code && r.revision === revision)
    if (matches.length !== 1) throw Error(`Unknown catalog request: ${key}`)
    const rec = matches[0]
    const expected = Object.freeze({ code: rec.code, revision: rec.revision, title: rec.title, quantity: rec.quantity })
    const request = Object.freeze({ code, revision, seed })
    const sourceVersion = sha256(['catalog-item-v1', index, seed, expected.code, expected.revision, expected.title, expected.quantity])
    const proofId = sha256(['catalog-proof-v1', jobId, key, sourceVersion, expected.code, expected.revision, expected.title, expected.quantity])
    entries.push(Object.freeze({ index, key, request, expected, sourceVersion, proofId }))
  }
  const manifestDigest = sha256(['catalog-batch-v1', jobId, entries.map(e => [e.index, e.key, e.sourceVersion])])
  return { entries, byKey: new Map(entries.map(e => [e.key, e])), manifestDigest }
}

function tx(db, fn, mode = 'BEGIN IMMEDIATE') {
  db.exec(mode)
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (err) {
    try { db.exec('ROLLBACK') } catch {}
    throw err
  }
}

function initStore(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS batch_jobs (
      job_id TEXT PRIMARY KEY NOT NULL, manifest_digest TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'partial'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS batch_records (
      job_id TEXT NOT NULL, item_key TEXT NOT NULL, request_index INTEGER NOT NULL CHECK (request_index >= 0),
      seed INTEGER NOT NULL CHECK (seed >= 1 AND seed <= 1000), code TEXT NOT NULL, revision TEXT NOT NULL,
      title TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity >= 0), proof_id TEXT NOT NULL,
      PRIMARY KEY (job_id, item_key),
      FOREIGN KEY (job_id) REFERENCES batch_jobs(job_id) ON DELETE CASCADE
    ) STRICT;
  `)
  return db
}

function loadAndVerifyCheckpoint(db, worklog, jobId, byKey, manifestDigest) {
  const meta = db.prepare('SELECT manifest_digest, status FROM batch_jobs WHERE job_id=?').get(jobId)
  const snap = worklog.snapshot(jobId)
  if ((!meta && snap.length > 0) || (meta && snap.length === 0)) throw Error('Damaged checkpoint')
  if (!meta) return new Map()
  if (meta.manifest_digest !== manifestDigest) throw Error('Mismatched batch manifest')
  if (!VALID_STATUSES.has(meta.status)) throw Error('Untrusted status')

  const snapByKey = new Map(snap.map(s => [s.key, s]))
  const rows = db.prepare(
    'SELECT item_key, request_index, seed, code, revision, title, quantity, proof_id FROM batch_records WHERE job_id=?',
  ).all(jobId)
  const verified = new Map()
  for (const r of rows) {
    const entry = byKey.get(r.item_key), item = snapByKey.get(r.item_key)
    if (!entry || !item || item.proofId !== entry.proofId || r.proof_id !== entry.proofId ||
        r.request_index !== entry.index || r.seed !== entry.request.seed) throw Error('Damaged checkpoint')
    const rec = { code: r.code, revision: r.revision, title: r.title, quantity: r.quantity }
    if (!gradeCatalog(entry.expected, rec).pass) throw Error('Damaged checkpoint')
    verified.set(r.item_key, rec)
  }
  for (const item of snap) {
    const entry = byKey.get(item.key)
    if (!entry || (item.proofId !== null && (item.proofId !== entry.proofId || !verified.has(item.key)))) {
      throw Error('Damaged checkpoint')
    }
  }
  if (meta.status === 'complete' && verified.size !== byKey.size) throw Error('Untrusted status')
  return verified
}

// Restartable synthetic catalog batch reader composing Worklog + runReady.
// Read-only: validates every worker output via generateCatalog + gradeCatalog,
// persists only checked records in SQLite, and never drives a browser or submits writes.
export async function runBatch({ path, jobId, requests, workers, limit = 2, signal } = {}) {
  checkInputs({ path, jobId, requests, workers, limit, signal })
  const { entries, byKey, manifestDigest } = normalizeRequests(jobId, requests)

  const db = initStore(path)
  try {
    const worklog = new Worklog(db)
    tx(db, () => {
      loadAndVerifyCheckpoint(db, worklog, jobId, byKey, manifestDigest)
      worklog.create(jobId, entries.map(e => ({ key: e.key, dependsOn: [], sourceVersion: e.sourceVersion })))
      db.prepare('INSERT OR IGNORE INTO batch_jobs(job_id, manifest_digest, status) VALUES(?, ?, ?)').run(jobId, manifestDigest, 'partial')
    })

    const pending = new Map()
    const insRecord = db.prepare(`
      INSERT INTO batch_records(job_id, item_key, request_index, seed, code, revision, title, quantity, proof_id)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(job_id, item_key) DO NOTHING
    `)

    const guardedWorklog = {
      snapshot: id => worklog.snapshot(id),
      ready: id => worklog.ready(id),
      begin: (id, key) => worklog.begin(id, key),
      proveAssignment(assignment, proofId) {
        const checked = pending.get(assignment.key)
        if (!checked || checked.entry.proofId !== proofId || !gradeCatalog(checked.entry.expected, checked.record).pass) {
          throw Error('Unchecked catalog result')
        }
        tx(db, () => {
          worklog.proveAssignment(assignment, proofId)
          const { entry, record } = checked
          insRecord.run(
            jobId, entry.key, entry.index, entry.request.seed,
            record.code, record.revision, record.title, record.quantity, entry.proofId,
          )
        })
        pending.delete(assignment.key)
      },
    }

    const wrappedWorkers = Array.from(workers, fn => async (assignment, sig) => {
      const entry = byKey.get(assignment.key)
      if (!entry) throw Error('Unknown assignment key')
      const observed = await fn(entry.request, sig)
      if (sig?.aborted) throw Error('Cancelled')
      if (!isPlain(observed) || !gradeCatalog(entry.expected, observed).pass) throw Error('Catalog grade failed')
      const record = { code: observed.code, revision: observed.revision, title: observed.title, quantity: observed.quantity }
      pending.set(assignment.key, { entry, record })
      return entry.proofId
    })

    const runResult = await runReady({ worklog: guardedWorklog, jobId, workers: wrappedWorkers, limit, signal })
    if (!isPlain(runResult) || !VALID_STATUSES.has(runResult.status)) throw Error('Untrusted status')

    return tx(db, () => {
      const verified = loadAndVerifyCheckpoint(db, worklog, jobId, byKey, manifestDigest)
      const results = [], missing = []
      for (const entry of entries) {
        const rec = verified.get(entry.key)
        if (rec) results.push(rec)
        else missing.push({ ...entry.request })
      }
      if (runResult.status === 'complete' && missing.length > 0) throw Error('Untrusted status')
      const status = (signal?.aborted || runResult.status === 'cancelled')
        ? 'cancelled'
        : (missing.length === 0 && runResult.status === 'complete' ? 'complete' : 'partial')
      db.prepare('UPDATE batch_jobs SET status=? WHERE job_id=?').run(status, jobId)
      return { status, results, missing }
    })
  } finally {
    db.close()
  }
}
