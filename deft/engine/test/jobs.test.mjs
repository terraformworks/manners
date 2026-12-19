import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Worklog } from '../worklog.mjs'
import { runReady, MAX_LIMIT } from '../jobs.mjs'

const items = [
  { key: 'd', dependsOn: ['c', 'b'], sourceVersion: 'v1' },
  { key: 'b', dependsOn: ['a'], sourceVersion: 'v1' },
  { key: 'a', dependsOn: [], sourceVersion: 'v1' },
  { key: 'c', dependsOn: ['a'], sourceVersion: 'v1' },
  { key: 'u', dependsOn: [], sourceVersion: 'v1' },
]

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('jobs.runReady', () => {
  it('runs distinct ready items concurrently on disjoint workers within limit and completes DAG', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    worklog.create('job-1', items)

    const gates = new Map(items.map(i => [i.key, deferred()]))
    const activeWorkers = new Set()
    const started = []
    let peak = 0
    const attempts = new Map()

    const makeWorker = id => async assignment => {
      assert.equal(Object.isFrozen(assignment), true)
      assert.equal(activeWorkers.has(id), false)
      activeWorkers.add(id)
      peak = Math.max(peak, activeWorkers.size)
      started.push(`${id}:${assignment.key}`)
      attempts.set(assignment.key, (attempts.get(assignment.key) ?? 0) + 1)
      try {
        await gates.get(assignment.key).promise
        return `proof-${assignment.key}-${assignment.fence}`
      } finally {
        activeWorkers.delete(id)
      }
    }

    const run = runReady({
      worklog, jobId: 'job-1', workers: [makeWorker(0), makeWorker(1), makeWorker(2)], limit: 2,
    })

    // First wave: a and u run concurrently on disjoint workers 0 and 1
    assert.deepEqual(started, ['0:a', '1:u'])
    gates.get('a').resolve()
    await Promise.resolve()
    await Promise.resolve()
    gates.get('u').resolve()
    gates.get('b').resolve()
    gates.get('c').resolve()
    gates.get('d').resolve()

    const res = await run
    assert.deepEqual(res, { status: 'complete', proved: ['a', 'b', 'c', 'd', 'u'], missing: [] })
    assert.equal(peak, 2)
    for (const { key } of items) assert.equal(attempts.get(key), 1)
  })

  it('fails closed on unknown/empty job and out-of-range limit or bad inputs', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    worklog.create('empty', [])
    worklog.create('valid', [{ key: 'a', dependsOn: [], sourceVersion: 'v1' }])
    const ok = [async a => `p-${a.key}`]

    await assert.rejects(() => runReady({ worklog, jobId: 'unknown', workers: ok }))
    await assert.rejects(() => runReady({ worklog, jobId: 'empty', workers: ok }))
    for (const limit of [0, -1, 1.5, Number.NaN, MAX_LIMIT + 1]) {
      await assert.rejects(() => runReady({ worklog, jobId: 'valid', workers: ok, limit }), RangeError)
    }
    await assert.rejects(() => runReady({ worklog, jobId: 'valid', workers: [] }), TypeError)
    await assert.rejects(() => runReady({ worklog, jobId: 'valid', workers: Array(1) }), TypeError)
    await assert.rejects(() => runReady({ worklog, jobId: 'valid', workers: [ok[0], , ok[0]] }), TypeError)
  })

  it('excludes overlapping runs per handle and job, and permits a later resume', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    const gate = deferred()
    const calls = []
    const workers = [async a => {
      calls.push(a.jobId)
      if (a.jobId === 'first') await gate.promise
      return 'proof-' + a.jobId
    }]
    for (const id of ['first', 'second']) worklog.create(id, [items[2]])
    const options = { worklog, jobId: 'first', workers }
    const pending = runReady(options)
    await assert.rejects(runReady(options), /already running/)
    assert.equal((await runReady({ ...options, jobId: 'second' })).status, 'complete')
    gate.resolve()
    assert.equal((await pending).status, 'complete')
    assert.equal((await runReady(options)).status, 'complete')
    assert.deepEqual(calls, ['first', 'second'])
  })

  it('discards a cancelled worker result even after a new run proves the item', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    const jobId = 'resume'
    worklog.create(jobId, [items[2]])
    const gate = deferred()
    const controller = new AbortController()
    const old = runReady({worklog, jobId, workers: [() => gate.promise], signal: controller.signal})
    controller.abort()
    assert.equal((await old).status, 'cancelled')
    const fresh = await runReady({worklog, jobId, workers: [() => 'new-proof']})
    assert.equal(fresh.status, 'complete')
    gate.resolve('late-proof')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(worklog.snapshot(jobId)[0].proofId, 'new-proof')
  })

  it('keeps independent progress on worker failure or missing proof, caps at 1 attempt, and never marks blocked complete', async t => {
    for (const mode of ['throw', 'empty', 'whitespace', 'non-string']) {
      const worklog = new Worklog(':memory:')
      t.after(() => worklog.close())
      worklog.create('job-f', items)
      const attempts = new Map()
      const makeWorker = () => async a => {
        attempts.set(a.key, (attempts.get(a.key) ?? 0) + 1)
        if (a.key === 'a') {
          if (mode === 'throw') throw Error('boom')
          if (mode === 'empty') return ''
          if (mode === 'whitespace') return '   '
          return null
        }
        return `p-${a.key}`
      }

      const res = await runReady({ worklog, jobId: 'job-f', workers: [makeWorker(), makeWorker()], limit: 2 })
      assert.deepEqual(res, { status: 'partial', proved: ['u'], missing: ['a', 'b', 'c', 'd'] })
      assert.equal(attempts.get('a'), 1)
      assert.equal(attempts.get('u'), 1)
      assert.equal(attempts.has('b'), false)
      assert.equal(attempts.has('d'), false)
    }
  })

  it('rejects stale mid-flight results without auto-retry while keeping independent progress', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    worklog.create('job-s', items)
    worklog.prove('job-s', 'a', 'v1', 'pa1')

    const bGate = deferred()
    const uGate = deferred()
    const attempts = new Map()
    const makeWorker = () => async a => {
      attempts.set(a.key, (attempts.get(a.key) ?? 0) + 1)
      if (a.key === 'b') { await bGate.promise; return 'pb-stale' }
      if (a.key === 'u') { await uGate.promise; return 'pu1' }
      return `p-${a.key}-${a.fence}`
    }

    const run = runReady({ worklog, jobId: 'job-s', workers: [makeWorker(), makeWorker()], limit: 2 })
    // Ready initially: ['b', 'c', 'u']; with limit 2, b and c start first
    // Revise and reprove parent a while b is in flight
    worklog.revise('job-s', 'a', 'v2')
    worklog.prove('job-s', 'a', 'v2', 'pa2')
    bGate.resolve()
    uGate.resolve()

    const res = await run
    assert.equal(res.status, 'partial')
    assert.equal(attempts.get('b'), 1)
    assert.equal(res.proved.includes('u'), true)
    assert.equal(res.missing.includes('b'), true)
    assert.equal(res.missing.includes('d'), true)
  })

  it('fails closed on pre-aborted and mid-flight cancellation without proving cancelled work', async t => {
    const worklog = new Worklog(':memory:')
    t.after(() => worklog.close())
    worklog.create('job-c', items)

    const pre = new AbortController()
    pre.abort()
    let called = 0
    const preRes = await runReady({
      worklog, jobId: 'job-c', workers: [async () => { called += 1; return 'p' }], signal: pre.signal,
    })
    assert.deepEqual(preRes, { status: 'cancelled', proved: [], missing: ['a', 'b', 'c', 'd', 'u'] })
    assert.equal(called, 0)

    const mid = new AbortController()
    const aGate = deferred()
    const makeWorker = () => async a => {
      if (a.key === 'a') { await aGate.promise; return 'pa-late' }
      return `p-${a.key}`
    }

    const run = runReady({
      worklog, jobId: 'job-c', workers: [makeWorker(), makeWorker()], signal: mid.signal, limit: 2,
    })
    // Wait a macrotask so u finishes and proves, then abort while a is still pending
    await new Promise(resolve => setImmediate(resolve))
    mid.abort()
    const res = await run
    aGate.resolve()
    await new Promise(resolve => setImmediate(resolve))

    assert.deepEqual(res, { status: 'cancelled', proved: ['u'], missing: ['a', 'b', 'c', 'd'] })
    assert.equal(worklog.snapshot('job-c').find(x => x.key === 'a').proofId, null)
  })
})
