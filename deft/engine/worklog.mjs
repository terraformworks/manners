import { DatabaseSync } from 'node:sqlite'
import { createHmac } from 'node:crypto'

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function checkId(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw Error(`Invalid ${label}`)
  }
}

function checkFence(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw Error('Invalid fence')
}

function groupDeps(rows) {
  const byKey = new Map()
  for (const r of rows) {
    let list = byKey.get(r.item_key)
    if (!list) { list = []; byKey.set(r.item_key, list) }
    list.push(r.dep_key)
  }
  for (const list of byKey.values()) list.sort(cmp)
  return byKey
}

function normalizeItems(items) {
  if (!Array.isArray(items)) throw Error('Invalid items')
  const map = new Map()
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Invalid item')
    checkId(item.key, 'key')
    checkId(item.sourceVersion, 'sourceVersion')
    if (!Array.isArray(item.dependsOn)) throw Error('Invalid dependsOn')
    if (map.has(item.key)) throw Error(`Duplicate key: ${item.key}`)
    const depSet = new Set()
    for (const dep of item.dependsOn) {
      checkId(dep, 'dependency')
      if (depSet.has(dep)) throw Error(`Duplicate dependency: ${dep}`)
      depSet.add(dep)
    }
    map.set(item.key, { key: item.key, sourceVersion: item.sourceVersion, dependsOn: [...depSet].sort(cmp) })
  }

  const inDegree = new Map(), children = new Map()
  for (const key of map.keys()) { inDegree.set(key, 0); children.set(key, []) }
  for (const { key, dependsOn } of map.values()) {
    for (const dep of dependsOn) {
      if (!map.has(dep)) throw Error(`Unknown dependency: ${dep}`)
      children.get(dep).push(key)
    }
    inDegree.set(key, dependsOn.length)
  }

  const queue = []
  for (const [key, deg] of inDegree) if (deg === 0) queue.push(key)
  let visited = 0
  for (let i = 0; i < queue.length; i += 1) {
    visited += 1
    for (const next of children.get(queue[i])) {
      const deg = inDegree.get(next) - 1
      inDegree.set(next, deg)
      if (deg === 0) queue.push(next)
    }
  }
  if (visited !== map.size) throw Error('Dependency cycle')
  return map
}

function normalizeAssignment(assignment) {
  if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) {
    throw Error('Invalid assignment')
  }
  checkId(assignment.jobId, 'jobId')
  checkId(assignment.key, 'key')
  checkId(assignment.sourceVersion, 'sourceVersion')
  checkFence(assignment.fence)
  if (!Array.isArray(assignment.deps)) throw Error('Invalid assignment deps')
  const seen = new Set(), deps = []
  for (const d of assignment.deps) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw Error('Invalid assignment dep')
    checkId(d.key, 'dep key')
    checkId(d.sourceVersion, 'dep sourceVersion')
    checkId(d.proofId, 'dep proofId')
    checkFence(d.fence)
    if (seen.has(d.key)) throw Error('Duplicate assignment dep')
    seen.add(d.key)
    deps.push({ key: d.key, sourceVersion: d.sourceVersion, proofId: d.proofId, fence: d.fence })
  }
  deps.sort((a, b) => cmp(a.key, b.key))
  return {
    jobId: assignment.jobId, key: assignment.key,
    sourceVersion: assignment.sourceVersion, fence: assignment.fence, deps,
  }
}

// Crash-safe SQLite task ledger storing dependency, monotonic fence & proof metadata only.
// Independent of effects; holds no authority and performs no input.
export class Worklog {
  #db
  #borrowed
  #assignmentKey

  constructor(path) {
    this.#borrowed = path instanceof DatabaseSync
    if (!this.#borrowed && (typeof path !== 'string' || path.length === 0)) throw Error('Invalid path')
    this.#db = this.#borrowed ? path : new DatabaseSync(path)
    this.#db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS items (
        job_id TEXT NOT NULL, key TEXT NOT NULL, source_version TEXT NOT NULL, proof_id TEXT,
        fence INTEGER NOT NULL DEFAULT 1 CHECK (fence >= 1),
        PRIMARY KEY (job_id, key),
        FOREIGN KEY (job_id) REFERENCES jobs(job_id) ON DELETE CASCADE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS deps (
        job_id TEXT NOT NULL, item_key TEXT NOT NULL, dep_key TEXT NOT NULL,
        PRIMARY KEY (job_id, item_key, dep_key),
        CHECK (item_key <> dep_key),
        FOREIGN KEY (job_id, item_key) REFERENCES items(job_id, key) ON DELETE CASCADE,
        FOREIGN KEY (job_id, dep_key) REFERENCES items(job_id, key) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX IF NOT EXISTS deps_by_dep ON deps (job_id, dep_key);
    `)
    // Serialize schema checks with upgrades by other processes opening this log.
    this.#assignmentKey = this.#tx(() => {
      const cols = this.#db.prepare('PRAGMA table_info(items)').all()
      if (!cols.some(c => c.name === 'fence')) {
        this.#db.exec('ALTER TABLE items ADD COLUMN fence INTEGER NOT NULL DEFAULT 1 CHECK (fence >= 1)')
      }
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS assignment_binding (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          material BLOB NOT NULL CHECK (length(material) = 32)
        ) STRICT;
        INSERT OR IGNORE INTO assignment_binding VALUES (1, randomblob(32));
      `)
      return this.#db.prepare('SELECT material FROM assignment_binding WHERE id=1').get().material
    })
  }

  // Cover the normalized assignment, including job, item, fence and dependency
  // proofs. This guards metadata returned by workers, never authorizes input.
  #tag(assignment) {
    return createHmac('sha256', this.#assignmentKey).update(JSON.stringify(assignment)).digest('hex')
  }

  #tx(fn, mode = 'BEGIN IMMEDIATE') {
    // On a shared connection the caller owns the outer transaction. Releasing
    // this savepoint never commits the caller's half-written result.
    this.#db.exec(this.#borrowed ? 'SAVEPOINT worklog_step' : mode)
    try {
      const out = fn()
      this.#db.exec(this.#borrowed ? 'RELEASE worklog_step' : 'COMMIT')
      return out
    } catch (err) {
      try {
        this.#db.exec(this.#borrowed ? 'ROLLBACK TO worklog_step; RELEASE worklog_step' : 'ROLLBACK')
      } catch {}
      throw err
    }
  }

  #liveDeps(jobId, key) {
    return this.#db.prepare(`
      SELECT dep.key, dep.source_version, dep.proof_id, dep.fence
      FROM deps d JOIN items dep ON dep.job_id=d.job_id AND dep.key=d.dep_key
      WHERE d.job_id=? AND d.item_key=?
    `).all(jobId, key).sort((a, b) => cmp(a.key, b.key))
  }

  create(jobId, items) {
    checkId(jobId, 'jobId')
    const normalized = normalizeItems(items)
    this.#tx(() => {
      if (this.#db.prepare('SELECT 1 FROM jobs WHERE job_id=?').get(jobId)) {
        const rows = this.#db.prepare('SELECT key, source_version FROM items WHERE job_id=?').all(jobId)
        if (rows.length !== normalized.size) throw Error('Mismatched job manifest')
        const existingDeps = groupDeps(this.#db.prepare('SELECT item_key, dep_key FROM deps WHERE job_id=?').all(jobId))
        for (const row of rows) {
          const item = normalized.get(row.key)
          if (!item || item.sourceVersion !== row.source_version) throw Error('Mismatched job manifest')
          const deps = existingDeps.get(row.key) ?? []
          if (deps.length !== item.dependsOn.length || deps.some((d, i) => d !== item.dependsOn[i])) {
            throw Error('Mismatched job manifest')
          }
        }
        return
      }
      this.#db.prepare('INSERT INTO jobs(job_id) VALUES(?)').run(jobId)
      const insItem = this.#db.prepare('INSERT INTO items(job_id, key, source_version, proof_id, fence) VALUES(?, ?, ?, NULL, 1)')
      const insDep = this.#db.prepare('INSERT INTO deps(job_id, item_key, dep_key) VALUES(?, ?, ?)')
      for (const item of normalized.values()) insItem.run(jobId, item.key, item.sourceVersion)
      for (const item of normalized.values()) {
        for (const dep of item.dependsOn) insDep.run(jobId, item.key, dep)
      }
    })
  }

  ready(jobId) {
    checkId(jobId, 'jobId')
    const rows = this.#db.prepare(`
      SELECT i.key FROM items i
      WHERE i.job_id=? AND i.proof_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM deps d JOIN items dep ON dep.job_id=d.job_id AND dep.key=d.dep_key
          WHERE d.job_id=i.job_id AND d.item_key=i.key AND dep.proof_id IS NULL
        )
    `).all(jobId)
    return rows.map(r => r.key).sort(cmp)
  }

  begin(jobId, key) {
    checkId(jobId, 'jobId'); checkId(key, 'key')
    return this.#tx(() => {
      const row = this.#db.prepare('SELECT source_version, proof_id, fence FROM items WHERE job_id=? AND key=?').get(jobId, key)
      if (!row) throw Error('Unknown item')
      if (row.proof_id !== null) throw Error('Item already proven')
      const liveDeps = this.#liveDeps(jobId, key)
      if (liveDeps.some(d => d.proof_id === null)) throw Error('Dependencies not proven')
      const deps = Object.freeze(liveDeps.map(d => Object.freeze({
        key: d.key, sourceVersion: d.source_version, proofId: d.proof_id, fence: d.fence,
      })))
      const assignment = { jobId, key, sourceVersion: row.source_version, fence: row.fence, deps }
      return Object.freeze({ ...assignment, assignmentTag: this.#tag(assignment) })
    }, 'BEGIN')
  }

  proveAssignment(assignment, proofId) {
    const a = normalizeAssignment(assignment)
    if (assignment.assignmentTag !== this.#tag(a)) throw Error('Invalid assignment binding')
    checkId(proofId, 'proofId')
    this.#tx(() => {
      const row = this.#db.prepare('SELECT source_version, proof_id, fence FROM items WHERE job_id=? AND key=?').get(a.jobId, a.key)
      if (!row) throw Error('Unknown item')
      if (row.fence !== a.fence) throw Error('Stale assignment')
      if (row.source_version !== a.sourceVersion) throw Error('Stale sourceVersion')
      const liveDeps = this.#liveDeps(a.jobId, a.key)
      if (liveDeps.some(d => d.proof_id === null)) throw Error('Dependencies not proven')
      if (liveDeps.length !== a.deps.length || liveDeps.some((d, i) =>
        d.key !== a.deps[i].key || d.source_version !== a.deps[i].sourceVersion ||
        d.proof_id !== a.deps[i].proofId || d.fence !== a.deps[i].fence,
      )) throw Error('Stale assignment')
      if (row.proof_id !== null) {
        if (row.proof_id === proofId) return
        throw Error('Proof is immutable')
      }
      const res = this.#db.prepare(
        'UPDATE items SET proof_id=? WHERE job_id=? AND key=? AND source_version=? AND fence=? AND proof_id IS NULL',
      ).run(proofId, a.jobId, a.key, a.sourceVersion, a.fence)
      if (res.changes !== 1) throw Error('Stale assignment')
    })
  }

  prove(jobId, key, sourceVersion, proofId) {
    checkId(jobId, 'jobId'); checkId(key, 'key')
    checkId(sourceVersion, 'sourceVersion'); checkId(proofId, 'proofId')
    this.#tx(() => {
      const row = this.#db.prepare('SELECT source_version, proof_id, fence FROM items WHERE job_id=? AND key=?').get(jobId, key)
      if (!row) throw Error('Unknown item')
      if (row.source_version !== sourceVersion) throw Error('Stale sourceVersion')
      const unproven = this.#db.prepare(`
        SELECT 1 FROM deps d JOIN items dep ON dep.job_id=d.job_id AND dep.key=d.dep_key
        WHERE d.job_id=? AND d.item_key=? AND dep.proof_id IS NULL LIMIT 1
      `).get(jobId, key)
      if (unproven) throw Error('Dependencies not proven')
      if (row.proof_id !== null) {
        if (row.proof_id === proofId) return
        throw Error('Proof is immutable')
      }
      const res = this.#db.prepare(
        'UPDATE items SET proof_id=? WHERE job_id=? AND key=? AND source_version=? AND fence=? AND proof_id IS NULL',
      ).run(proofId, jobId, key, sourceVersion, row.fence)
      if (res.changes !== 1) throw Error('Unable to record proof')
    })
  }

  revise(jobId, key, sourceVersion) {
    checkId(jobId, 'jobId'); checkId(key, 'key'); checkId(sourceVersion, 'sourceVersion')
    this.#tx(() => {
      const row = this.#db.prepare('SELECT 1 FROM items WHERE job_id=? AND key=?').get(jobId, key)
      if (!row) throw Error('Unknown item')
      this.#db.prepare('UPDATE items SET source_version=?, proof_id=NULL, fence=fence+1 WHERE job_id=? AND key=?')
        .run(sourceVersion, jobId, key)
      this.#db.prepare(`
        WITH RECURSIVE descendants(k) AS (
          SELECT item_key FROM deps WHERE job_id=? AND dep_key=?
          UNION
          SELECT d.item_key FROM deps d JOIN descendants ON d.dep_key=descendants.k WHERE d.job_id=?
        )
        UPDATE items SET proof_id=NULL, fence=fence+1 WHERE job_id=? AND key IN (SELECT k FROM descendants)
      `).run(jobId, key, jobId, jobId)
    })
  }

  snapshot(jobId) {
    checkId(jobId, 'jobId')
    return this.#tx(() => {
      const rows = this.#db.prepare('SELECT key, source_version, proof_id FROM items WHERE job_id=?').all(jobId)
      const depsByKey = groupDeps(this.#db.prepare('SELECT item_key, dep_key FROM deps WHERE job_id=?').all(jobId))
      return rows
        .map(r => ({ key: r.key, sourceVersion: r.source_version, proofId: r.proof_id, dependsOn: depsByKey.get(r.key) ?? [] }))
        .sort((a, b) => cmp(a.key, b.key))
    }, 'BEGIN')
  }

  close() { if (!this.#borrowed) this.#db.close() }
}
