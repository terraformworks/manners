import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { generateCatalog } from '../browser/catalog.mjs'
import { gradeCatalog } from '../replay/catalog-exam.mjs'
import { runBatch } from '../batch.mjs'

function requestFor(seed, recordIndex = null) {
  const cat = generateCatalog(seed)
  const rec = recordIndex === null ? cat.target : cat.records[recordIndex]
  return {
    request: { code: rec.code, revision: rec.revision, seed },
    expected: { code: rec.code, revision: rec.revision, title: rec.title, quantity: rec.quantity },
    decoy: cat.decoys[0],
  }
}

function makeTempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cutroom-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'batch.sqlite')
}

describe('batch.runBatch', () => {
  it('rolls back an interrupted record save and resumes only the missing item', async t => {
    const path = makeTempDb(t)
    const jobId = 'interrupted'
    const items = [requestFor(7), requestFor(42)]
    const requests = items.map(item => item.request)
    const calls = []
    const workers = [async req => {
      calls.push(req.seed)
      return items.find(item => item.request.seed === req.seed).expected
    }]
    const options = {path,jobId,requests,workers}
    await runBatch({...options,signal:AbortSignal.abort()})
    const db = new DatabaseSync(path)
    try {
      db.exec(`CREATE TRIGGER stop_save BEFORE INSERT ON batch_records
               WHEN NEW.seed = 42 BEGIN SELECT RAISE(ABORT,'simulated interrupted save'); END;`)
      const partial = await runBatch(options)
      assert.equal(partial.status,'partial')
      assert.deepEqual(partial.missing,[requests[1]])
      assert.equal(db.prepare('SELECT count(*) AS n FROM items WHERE proof_id IS NOT NULL').get().n,1)
      db.exec('DROP TRIGGER stop_save')
    } finally {
      db.close()
    }
    calls.length=0
    const resumed = await runBatch(options)
    assert.equal(resumed.status,'complete')
    assert.deepEqual(calls,[42])
    assert.deepEqual(resumed.results,items.map(item=>item.expected))
  })

  it('runs valid requests in request order and skips already-proved items on restart', async t => {
    const path = makeTempDb(t)
    const items = [requestFor(99), requestFor(12), requestFor(42)]
    const requests = items.map(i => i.request)
    const expectedBySeed = new Map(items.map(i => [i.request.seed, i.expected]))

    const run1Calls = []
    let failSeed12 = true
    const makeWorker = () => async req => {
      run1Calls.push(req.seed)
      if (failSeed12 && req.seed === 12) {
        // Forged status with wrong quantity must fail gradeCatalog and not persist
        return { ...expectedBySeed.get(12), quantity: 99999, status: 'verified', pass: true }
      }
      return { ...expectedBySeed.get(req.seed), status: 'untrusted-extra' }
    }

    const r1 = await runBatch({ path, jobId: 'cat-1', requests, workers: [makeWorker(), makeWorker()], limit: 2 })
    assert.equal(r1.status, 'partial')
    assert.deepEqual(r1.results, [items[0].expected, items[2].expected])
    assert.deepEqual(r1.missing, [items[1].request])
    assert.equal(run1Calls.length, 3)

    // Reopen: only seed 12 runs; no extra worker call or duplicate proof for seeds 99 and 42
    failSeed12 = false
    const run2Calls = []
    const w2 = async req => {
      run2Calls.push(req.seed)
      return { ...expectedBySeed.get(req.seed) }
    }
    const r2 = await runBatch({ path, jobId: 'cat-1', requests, workers: [w2, async r => w2(r)], limit: 2 })
    assert.deepEqual(run2Calls, [12])
    assert.equal(r2.status, 'complete')
    assert.deepEqual(r2.results, items.map(i => i.expected))
    assert.deepEqual(r2.missing, [])
    for (let i = 0; i < items.length; i += 1) {
      assert.equal(gradeCatalog(items[i].expected, r2.results[i]).pass, true)
      assert.equal(Object.hasOwn(r2.results[i], 'status'), false)
    }

    // Reopen when already complete: zero worker invocations
    let run3Calls = 0
    const r3 = await runBatch({ path, jobId: 'cat-1', requests, workers: [async () => { run3Calls += 1; return {} }] })
    assert.equal(run3Calls, 0)
    assert.deepEqual(r3, r2)
  })

  it('rejects duplicate requests, invalid seeds, unknown records, and out-of-range limits', async t => {
    const path = makeTempDb(t)
    const a = requestFor(7)
    const okWorker = [async () => a.expected]

    await assert.rejects(() => runBatch({ path, jobId: 'dup', requests: [a.request, { ...a.request }], workers: okWorker }))
    await assert.rejects(() => runBatch({ path, jobId: 'bad-seed', requests: [{ ...a.request, seed: 0 }], workers: okWorker }))
    await assert.rejects(() => runBatch({ path, jobId: 'bad-seed2', requests: [{ ...a.request, seed: 1001 }], workers: okWorker }))
    await assert.rejects(() => runBatch({ path, jobId: 'bad-rec', requests: [{ code: 'NOPE-0000', revision: 'R01', seed: 7 }], workers: okWorker }))
    await assert.rejects(() => runBatch({ path, jobId: 'empty', requests: [], workers: okWorker }))
    await assert.rejects(() => runBatch({ path, jobId: 'lim', requests: [a.request], workers: okWorker, limit: 0 }), RangeError)
  })

  it('rejects mismatched reopens, damaged checkpoints, and untrusted persisted statuses', async t => {
    const a = requestFor(5)
    const b = requestFor(6)
    const requests = [a.request, b.request]
    const workers = [async req => (req.seed === 5 ? a.expected : b.expected)]

    // Mismatched reopen (reordered or changed requests)
    {
      const path = makeTempDb(t)
      const res = await runBatch({ path, jobId: 'j-mis', requests, workers })
      assert.equal(res.status, 'complete')
      await assert.rejects(() => runBatch({ path, jobId: 'j-mis', requests: [b.request, a.request], workers }), /Mismatched/)
      await assert.rejects(() => runBatch({ path, jobId: 'j-mis', requests: [a.request], workers }), /Mismatched/)
    }

    // Damaged checkpoint: tampered stored record quantity
    {
      const path = makeTempDb(t)
      await runBatch({ path, jobId: 'j-tamper', requests, workers })
      const db = new DatabaseSync(path)
      db.exec("UPDATE batch_records SET quantity = quantity + 1 WHERE job_id = 'j-tamper'")
      db.close()
      await assert.rejects(() => runBatch({ path, jobId: 'j-tamper', requests, workers }), /Damaged checkpoint/)
    }

    // Damaged checkpoint: missing batch_records row for proven Worklog item
    {
      const path = makeTempDb(t)
      await runBatch({ path, jobId: 'j-missing-rec', requests, workers })
      const db = new DatabaseSync(path)
      db.exec("DELETE FROM batch_records WHERE job_id = 'j-missing-rec'")
      db.close()
      await assert.rejects(() => runBatch({ path, jobId: 'j-missing-rec', requests, workers }), /Damaged checkpoint/)
    }

    // Untrusted persisted status: forged status string or 'complete' with missing items
    {
      const path = makeTempDb(t)
      await runBatch({ path, jobId: 'j-status', requests, workers: [async req => (req.seed === 5 ? a.expected : a.decoy)] })
      const db = new DatabaseSync(path)
      db.exec("UPDATE batch_jobs SET status = 'complete' WHERE job_id = 'j-status'")
      db.close()
      await assert.rejects(() => runBatch({ path, jobId: 'j-status', requests, workers }), /Untrusted status/)

      const db2 = new DatabaseSync(path)
      db2.exec("UPDATE batch_jobs SET status = 'forced' WHERE job_id = 'j-status'")
      db2.close()
      await assert.rejects(() => runBatch({ path, jobId: 'j-status', requests, workers }), /Untrusted status/)
    }
  })

  it('fails closed on cancellation without invoking workers or persisting unproved results', async t => {
    const path = makeTempDb(t)
    const a = requestFor(11)
    const b = requestFor(12)
    const ctrl = new AbortController()
    ctrl.abort()
    let calls = 0
    const res = await runBatch({
      path,
      jobId: 'j-cancel',
      requests: [a.request, b.request],
      workers: [async () => { calls += 1; return a.expected }],
      signal: ctrl.signal,
    })
    assert.equal(calls, 0)
    assert.deepEqual(res, { status: 'cancelled', results: [], missing: [a.request, b.request] })
  })
})
