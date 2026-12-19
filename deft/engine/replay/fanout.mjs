// Parallel read-only catalog fan-out: N private readers share one runBatch SQLite ledger.
// Every request is dispatched once, observed, graded independently, then the closed ledger is
// reopened and must answer every row with zero lookups. Writes fanout.json only on full success.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runBatch } from '../batch.mjs'
import { generateCatalog } from '../browser/catalog.mjs'
import { gradeCatalog } from './catalog-exam.mjs'

export const MAX_READERS = 12, MAX_COUNT = 300
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const fields = r => ({ code: r.code, revision: r.revision, title: r.title, quantity: r.quantity })

// Same seed series as the timed live batch: 300, 299, ...
export function fanoutRequests(count) {
  return Array.from({ length: count }, (_, i) => {
    const seed = 300 - i
    const { code, revision } = generateCatalog(seed).target
    return { seed, code, revision }
  })
}

// Nearest-rank percentile.
function percentile(sample, p) {
  const ranked = sample.toSorted((a, b) => a - b)
  return ranked[Math.max(0, Math.ceil(p * ranked.length) - 1)]
}

function gradeAgainstGenerator(seed, record, label) {
  const verdict = gradeCatalog(generateCatalog(seed).target, record)
  assert(verdict.pass, `${label} for seed ${seed} failed: ${verdict.failures?.join('; ')}`)
}

// Reads the ledger directly, with writes refused, after runBatch has closed it.
function readLedger(path, jobId) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA query_only=ON')
    const status = db.prepare('SELECT status FROM batch_jobs WHERE job_id=?').get(jobId)?.status
    const rows = db.prepare(`SELECT request_index, seed, code, revision, title, quantity, proof_id
      FROM batch_records WHERE job_id=? ORDER BY request_index`).all(jobId).map(r => ({ ...r }))
    return { status, rows }
  } finally { db.close() }
}

export async function runFanout({ out, readers, count = 100 } = {}) {
  assert(typeof out === 'string' && out.length > 0 && existsSync(out), 'out must be an existing folder')
  assert(Array.isArray(readers) && readers.length >= 1 && readers.length <= MAX_READERS,
    `readers must be 1..${MAX_READERS} functions`)
  assert(readers.every(r => typeof r === 'function'), 'readers must be functions')
  assert.equal(new Set(readers).size, readers.length, 'readers must be distinct')
  assert(Number.isSafeInteger(count) && count >= 1 && count <= MAX_COUNT, `count must be an integer in 1..${MAX_COUNT}`)
  const path = join(out, 'fanout.sqlite'), report = join(out, 'fanout.json')
  assert(!existsSync(path) && !existsSync(report), 'out must be fresh')

  const t0 = performance.now()
  const workers = readers.length
  const requests = fanoutRequests(count)
  const bySeed = new Map(requests.map((r, i) => [r.seed, i]))
  const jobId = 'chrome-fanout-' + count
  const observations = new Array(count)
  const dispatched = new Set()
  let inFlight = 0, maxInFlight = 0, failures = 0
  const reasons = new Map()

  const wrapped = readers.map((reader, worker) => async (request, signal) => {
    const index = bySeed.get(request?.seed)
    assert(index !== undefined, 'Unknown request')
    assert.deepEqual({ ...request }, requests[index], 'Request differs from manifest')
    assert(!dispatched.has(request.seed), `Duplicate dispatch of seed ${request.seed}`)
    dispatched.add(request.seed)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    const startedMs = performance.now() - t0
    try {
      const observed = await reader({ ...request }, signal)
      const endedMs = performance.now() - t0
      if (isPlain(observed)) observations[index] = { record: fields(observed), worker, startedMs, endedMs }
      return observed
    } catch (err) {
      failures += 1
      if (!reasons.has(worker)) reasons.set(worker, String(err?.message).slice(0, 150))
      throw err
    } finally {
      inFlight -= 1
    }
  })

  const run = await runBatch({ path, jobId, requests, workers: wrapped, limit: workers })
  assert.equal(failures, 0, `${failures} reader failures ${JSON.stringify([...reasons])}`)
  assert.equal(run.status, 'complete', `Batch ended ${run.status} with ${run.missing.length} missing`)
  assert.equal(dispatched.size, count, 'Not every request was dispatched')
  assert.equal(run.results.length, count)

  // Independent grade of every raw observation and every ordered batch result.
  const rows = requests.map((request, i) => {
    const o = observations[i]
    assert(o, `No observation for seed ${request.seed}`)
    gradeAgainstGenerator(request.seed, o.record, 'Observation')
    gradeAgainstGenerator(request.seed, run.results[i], 'Result')
    assert.deepEqual(fields(run.results[i]), o.record, `Result ${i} differs from its observation`)
    assert(Number.isSafeInteger(o.worker) && o.worker >= 0 && o.worker < workers)
    assert(o.startedMs <= o.endedMs)
    return { seed: request.seed, ...o.record, worker: o.worker, startedMs: o.startedMs, endedMs: o.endedMs }
  })
  assert(maxInFlight >= 1 && maxInFlight <= workers, `maxInFlight ${maxInFlight} outside 1..${workers}`)
  if (workers > 1 && count > 1) {
    const ordered = rows.toSorted((a, b) => a.startedMs - b.startedMs)
    let latestEnd = -Infinity, overlap = false
    for (const r of ordered) {
      if (r.startedMs < latestEnd) overlap = true
      latestEnd = Math.max(latestEnd, r.endedMs)
    }
    assert(overlap && maxInFlight > 1, 'No measured overlap between readers')
  }

  // Close (runBatch closed its connection) and reopen: every row must come back with no lookups.
  let reopenLookups = 0
  const refusing = readers.map(() => async () => {
    reopenLookups += 1
    throw Error('Reopen must not look anything up')
  })
  const reopened = await runBatch({ path, jobId, requests, workers: refusing, limit: workers })
  assert.equal(reopenLookups, 0, `Reopen performed ${reopenLookups} lookups`)
  assert.equal(reopened.status, 'complete')
  assert.deepEqual(reopened.missing, [])
  assert.equal(reopened.results.length, count)
  reopened.results.forEach((r, i) => assert.deepEqual(fields(r), fields(rows[i]), `Reopened row ${i} differs`))

  const ledger = readLedger(path, jobId)
  assert.equal(ledger.status, 'complete')
  assert.equal(ledger.rows.length, count)
  assert.equal(new Set(ledger.rows.map(r => r.proof_id)).size, count, 'Ledger proofs are not distinct')
  ledger.rows.forEach((r, i) => {
    assert.equal(r.request_index, i)
    assert.equal(r.seed, requests[i].seed)
    gradeAgainstGenerator(r.seed, fields(r), 'Ledger row')
    assert.deepEqual(fields(r), fields(rows[i]), `Ledger row ${i} differs`)
  })

  const lookups = rows.map(r => r.endedMs - r.startedMs)
  const result = {
    count, workers, maxInFlight, wallMs: performance.now() - t0,
    lookupP50Ms: percentile(lookups, 0.5), lookupP95Ms: percentile(lookups, 0.95),
    verified: ledger.rows.length, reopenLookups, rows,
  }
  writeFileSync(report, JSON.stringify(result, null, 2), { flag: 'wx' })
  return result
}
