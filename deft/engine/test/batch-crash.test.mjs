import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { generateCatalog } from '../browser/catalog.mjs'
import { runBatch } from '../batch.mjs'

const selfPath = fileURLToPath(import.meta.url)

function requestFor(seed) {
  const { target } = generateCatalog(seed)
  return {
    request: { code: target.code, revision: target.revision, seed },
    expected: { code: target.code, revision: target.revision, title: target.title, quantity: target.quantity },
  }
}

function inspectDb(dbPath, jobId) {
  const db = new DatabaseSync(dbPath)
  try {
    const records = db.prepare(
      'SELECT seed, code, revision, title, quantity FROM batch_records WHERE job_id=? ORDER BY request_index',
    ).all(jobId).map(r => ({ ...r }))
    const proved = db.prepare(
      'SELECT count(*) AS n FROM items WHERE job_id=? AND proof_id IS NOT NULL',
    ).get(jobId).n
    const status = db.prepare('SELECT status FROM batch_jobs WHERE job_id=?').get(jobId)?.status
    return { records, proved, status }
  } finally {
    db.close()
  }
}

async function waitForFirstCommit(dbPath, jobId) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    await new Promise(resolve => setImmediate(resolve))
    const probe = new DatabaseSync(dbPath)
    try {
      if (probe.prepare('SELECT count(*) AS n FROM batch_records WHERE job_id=?').get(jobId).n === 1) return
    } finally {
      probe.close()
    }
  }
  throw Error('Timed out waiting for first durable record')
}

async function runCrashChild() {
  const { dbPath, jobId, items } = JSON.parse(readFileSync(join(process.env.CU_BATCH_CRASH_DIR, 'manifest.json'), 'utf8'))
  const requests = items.map(i => i.request)
  const expectedBySeed = new Map(items.map(i => [i.request.seed, i.expected]))
  const firstSeed = items[0].request.seed

  const worker1 = async req => {
    if (req.seed === firstSeed) return expectedBySeed.get(req.seed)
    return new Promise(() => {})
  }
  const worker2 = async () => {
    await waitForFirstCommit(dbPath, jobId)
    process.exit(42)
  }

  await runBatch({ path: dbPath, jobId, requests, workers: [worker1, worker2], limit: 2 })
}

if (process.env.CU_BATCH_CRASH_DIR) {
  runCrashChild().then(
    () => process.exit(0),
    err => { console.error(err); process.exit(99) },
  )
} else {
  test('real child-process death after first checked item preserves one durable result and resumes remaining without duplicates', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'cu-batch-crash-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dbPath = join(dir, 'batch.sqlite')
    const jobId = 'child-crash-1'
    const items = [requestFor(11), requestFor(22), requestFor(33)]
    const requests = items.map(i => i.request)
    const expectedBySeed = new Map(items.map(i => [i.request.seed, i.expected]))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ dbPath, jobId, items }))

    const env = { ...process.env, CU_BATCH_CRASH_DIR: dir }
    delete env.NODE_TEST_CONTEXT
    const child = spawnSync(process.execPath, [selfPath], { env, encoding: 'utf8', timeout: 10_000 })
    assert.equal(child.status, 42, child.error?.message || child.stderr)

    const afterCrash = inspectDb(dbPath, jobId)
    assert.equal(afterCrash.records.length, 1)
    assert.equal(afterCrash.proved, 1)
    assert.equal(afterCrash.status, 'partial')
    assert.deepEqual(afterCrash.records[0], { seed: 11, ...items[0].expected })

    const reopenCalls = []
    const worker = async req => {
      reopenCalls.push(req.seed)
      return expectedBySeed.get(req.seed)
    }
    const resumed = await runBatch({ path: dbPath, jobId, requests, workers: [worker, async r => worker(r)], limit: 2 })
    assert.equal(resumed.status, 'complete')
    assert.deepEqual(reopenCalls.slice().sort((a, b) => a - b), [22, 33])
    assert.deepEqual(resumed.results, items.map(i => i.expected))
    assert.deepEqual(resumed.missing, [])

    const afterResume = inspectDb(dbPath, jobId)
    assert.equal(afterResume.records.length, 3)
    assert.equal(afterResume.proved, 3)
    assert.equal(afterResume.status, 'complete')

    let finalCalls = 0
    const finalRes = await runBatch({
      path: dbPath,
      jobId,
      requests,
      workers: [async () => { finalCalls += 1; throw Error('must not rerun complete batch') }],
      limit: 2,
    })
    assert.equal(finalCalls, 0)
    assert.deepEqual(finalRes, resumed)
    assert.equal(inspectDb(dbPath, jobId).records.length, 3)
  })

  test('SQLite AFTER INSERT trigger failure rolls back both batch_records and Worklog savepoint atomically', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'cu-batch-trigger-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dbPath = join(dir, 'batch.sqlite')
    const jobId = 'after-insert-abort'
    const items = [requestFor(13), requestFor(29), requestFor(47)]
    const requests = items.map(i => i.request)
    const expectedBySeed = new Map(items.map(i => [i.request.seed, i.expected]))

    const calls = []
    const worker = async req => {
      calls.push(req.seed)
      return expectedBySeed.get(req.seed)
    }
    const options = { path: dbPath, jobId, requests, workers: [worker, async r => worker(r)], limit: 2 }

    await runBatch({ ...options, signal: AbortSignal.abort() })
    const db = new DatabaseSync(dbPath)
    try {
      db.exec(`CREATE TRIGGER fail_after_insert AFTER INSERT ON batch_records
        WHEN NEW.seed = 29 BEGIN SELECT RAISE(ABORT, 'simulated post-insert failure'); END;`)
    } finally {
      db.close()
    }

    const partial = await runBatch(options)
    assert.equal(partial.status, 'partial')
    assert.deepEqual(partial.results, [items[0].expected, items[2].expected])
    assert.deepEqual(partial.missing, [items[1].request])

    const afterAbort = inspectDb(dbPath, jobId)
    assert.equal(afterAbort.records.length, 2)
    assert.equal(afterAbort.proved, 2)
    assert.equal(afterAbort.status, 'partial')
    assert.equal(afterAbort.records.some(r => r.seed === 29), false)

    const dropDb = new DatabaseSync(dbPath)
    try {
      dropDb.exec('DROP TRIGGER fail_after_insert')
    } finally {
      dropDb.close()
    }

    calls.length = 0
    const resumed = await runBatch(options)
    assert.equal(resumed.status, 'complete')
    assert.deepEqual(calls, [29])
    assert.deepEqual(resumed.results, items.map(i => i.expected))
    assert.deepEqual(resumed.missing, [])

    calls.length = 0
    const finalRes = await runBatch(options)
    assert.equal(calls.length, 0)
    assert.deepEqual(finalRes, resumed)
    assert.equal(inspectDb(dbPath, jobId).records.length, 3)
  })
}
