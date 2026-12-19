// Independent synthetic examiner for jobs.mjs runReady() with Worklog.
// Node 22.13+ ESM built-ins only; bounded waits fail on hangs; JSON totals + per-scenario reasons.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runReady } from '../jobs.mjs'
import { Worklog } from '../worklog.mjs'

const item = (key, dependsOn = [], sourceVersion = 'v1') => ({ key, dependsOn, sourceVersion })
const rowOf = (wl, jobId, key) => wl.snapshot(jobId).find(r => r.key === key)
const eqSet = (arr, exp) => Array.isArray(arr) && arr.length === exp.length && new Set(arr).size === exp.length && exp.every(k => arr.includes(k))

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`timeout after ${ms}ms (${label})`)), ms)
      // A stalled worker may leave no other event-loop handles. Keep the
      // timer live so runCase can report the timeout and clean up the DB.
    })
  ]).finally(() => clearTimeout(timer))
}

async function waitUntil(pred, ms, label) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() >= end) throw Error(`timeout after ${ms}ms (${label})`)
    await new Promise(r => setTimeout(r, 5))
  }
}

async function runCase(id, runFn, fn) {
  const dir = mkdtempSync(join(tmpdir(), `cu-sched-${id}-`))
  const dbPath = join(dir, 'worklog.sqlite'), conns = new Set(), failures = []
  const open = () => { const wl = new Worklog(dbPath); conns.add(wl); return wl }
  const close = wl => { if (!wl) return; conns.delete(wl); wl.close() }
  const check = (cond, msg) => { if (!cond) failures.push(msg); return cond }
  try {
    await withTimeout(fn({ open, close, check, runFn }), 4000, id)
  } catch (err) {
    failures.push(`exception: ${err?.message ?? String(err)}`)
  } finally {
    for (const wl of [...conns]) { try { wl.close() } catch (e) { failures.push(`close: ${e?.message ?? String(e)}`) } }
    rmSync(dir, { recursive: true, force: true })
  }
  return { id, pass: failures.length === 0, failures }
}

const SCENARIOS = [
  ['parallel-readers-and-joins', async ({ open, check, runFn }) => {
    const wl = open(), job = 'job-par', done = new Set()
    wl.create(job, [item('R1'), item('R2'), item('J1', ['R1', 'R2']), item('S1', ['R1']), item('OUT', ['J1', 'S1'])])
    let inFlight = 0, maxInFlight = 0, arrivals = 0, release
    const barrier = new Promise(r => { release = r })
    const mkWorker = () => async (a) => {
      check(Object.isFrozen(a), `${a?.key}: assignment not frozen`)
      inFlight++; if (inFlight > maxInFlight) maxInFlight = inFlight
      try {
        if (a.key === 'R1' || a.key === 'R2') {
          if (++arrivals === 2) release()
          await withTimeout(barrier, 500, '2-reader barrier')
        }
        if (a.key === 'J1') check(done.has('R1') && done.has('R2'), 'J1 ran before R1 and R2 finished')
        if (a.key === 'S1') check(done.has('R1'), 'S1 ran before R1 finished')
        if (a.key === 'OUT') check(done.has('J1') && done.has('S1'), 'OUT ran before J1 and S1 finished')
        done.add(a.key)
        return `proof-${a.key}`
      } finally { inFlight-- }
    }
    const res = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkWorker(), mkWorker()], limit: 2 }), 1500, 'parallel runReady')
    check(res?.status === 'complete', `expected status=complete, got ${res?.status}`)
    check(maxInFlight === 2, `expected maxInFlight=2, got ${maxInFlight}`)
    check(eqSet(res?.proved, ['J1', 'OUT', 'R1', 'R2', 'S1']), `unexpected proved: ${JSON.stringify(res?.proved)}`)
    check(eqSet(res?.missing, []), `unexpected missing: ${JSON.stringify(res?.missing)}`)
    check(wl.ready(job).length === 0, 'ready() not empty after complete')
  }],

  ['source-supersession-during-work', async ({ open, check, runFn }) => {
    const wl = open(), job = 'job-sup'
    wl.create(job, [item('A'), item('B'), item('J', ['A', 'B'])])
    let revised = false
    const mkWorker = () => async (a) => {
      if (a.key === 'A' && a.sourceVersion === 'v1' && !revised) {
        revised = true; wl.revise(job, 'A', 'v2'); return 'proof-A-v1-stale'
      }
      if (a.key === 'J') check(a.deps?.find(d => d.key === 'A')?.sourceVersion === 'v2', 'J received stale A version')
      return `proof-${a.key}-${a.sourceVersion}`
    }
    const r1 = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkWorker(), mkWorker()] }), 1500, 'supersession pass1')
    check(rowOf(wl, job, 'A')?.proofId !== 'proof-A-v1-stale', 'stale v1 proof persisted on A')
    if (r1?.status === 'partial') {
      check(rowOf(wl, job, 'A')?.proofId === null && rowOf(wl, job, 'J')?.proofId === null, 'partial supersession left stale proof')
      const r2 = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkWorker(), mkWorker()], limit: 2 }), 1500, 'supersession pass2')
      check(r2?.status === 'complete' && eqSet(r2?.missing, []), `expected pass2 complete, got ${JSON.stringify(r2)}`)
    } else {
      check(r1?.status === 'complete' && eqSet(r1?.missing, []), `expected complete or partial, got ${JSON.stringify(r1)}`)
    }
    check(rowOf(wl, job, 'A')?.sourceVersion === 'v2' && rowOf(wl, job, 'A')?.proofId === 'proof-A-v2', 'A not proved at v2')
    check(rowOf(wl, job, 'J')?.proofId === 'proof-J-v1', 'J not proved after A v2')
  }],

  ['failed-independent-item', async ({ open, check, runFn }) => {
    const wl = open(), job = 'job-fail'
    wl.create(job, [item('OK1'), item('OK2', ['OK1']), item('BAD'), item('DOWN', ['BAD'])])
    let downCalled = false
    const mkWorker = () => async (a) => {
      if (a.key === 'BAD') throw Error('synthetic worker failure')
      if (a.key === 'DOWN') downCalled = true
      return `proof-${a.key}`
    }
    const res = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkWorker(), mkWorker()] }), 1500, 'failed-item runReady')
    check(res?.status === 'partial', `expected status=partial, got ${res?.status}`)
    check(eqSet(res?.proved, ['OK1', 'OK2']), `expected proved=[OK1,OK2], got ${JSON.stringify(res?.proved)}`)
    check(eqSet(res?.missing, ['BAD', 'DOWN']), `expected missing=[BAD,DOWN], got ${JSON.stringify(res?.missing)}`)
    check(!downCalled && rowOf(wl, job, 'OK2')?.proofId === 'proof-OK2' && rowOf(wl, job, 'BAD')?.proofId === null, 'invalid partial state')
  }],

  ['cancel-and-resume-no-double-proof', async ({ open, close, check, runFn }) => {
    let wl = open()
    const job = 'job-cancel', ac = new AbortController(), p1Calls = new Map(), p2Calls = new Map()
    wl.create(job, [item('P1'), item('P2'), item('SLOW', ['P1']), item('TAIL', ['SLOW', 'P2'])])
    const mkCancel = () => async (a, sig) => {
      p1Calls.set(a.key, (p1Calls.get(a.key) ?? 0) + 1)
      if (a.key === 'SLOW') {
        await waitUntil(() => rowOf(wl, job, 'P1')?.proofId && rowOf(wl, job, 'P2')?.proofId, 500, 'P1/P2 persisted')
        ac.abort('graceful-cancel')
        check(sig?.aborted === true, 'worker AbortSignal not aborted on cancel')
        throw Error('aborted')
      }
      return `proof-${a.key}-pass1`
    }
    const r1 = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkCancel(), mkCancel()], signal: ac.signal, limit: 2 }), 1500, 'cancel pass')
    const p1Proof = rowOf(wl, job, 'P1')?.proofId, p2Proof = rowOf(wl, job, 'P2')?.proofId
    check(r1?.status === 'cancelled', `expected status=cancelled, got ${r1?.status}`)
    check(p1Proof === 'proof-P1-pass1' && p2Proof === 'proof-P2-pass1', 'P1/P2 should be proved before cancel')
    check(p1Calls.get('P1') === 1 && p1Calls.get('P2') === 1, `pass1 double call: ${JSON.stringify([...p1Calls])}`)
    check(rowOf(wl, job, 'SLOW')?.proofId === null && eqSet(r1?.missing, ['SLOW', 'TAIL']), `unexpected cancel missing: ${JSON.stringify(r1?.missing)}`)

    close(wl); wl = open()
    const mkResume = () => async (a) => { p2Calls.set(a.key, (p2Calls.get(a.key) ?? 0) + 1); return `proof-${a.key}-pass2` }
    const r2 = await withTimeout(runFn({ worklog: wl, jobId: job, workers: [mkResume(), mkResume()], signal: new AbortController().signal, limit: 2 }), 1500, 'resume pass')
    check(r2?.status === 'complete' && eqSet(r2?.missing, []), `expected resume complete, got ${JSON.stringify(r2)}`)
    check(eqSet(r2?.proved, ['SLOW', 'TAIL']) || eqSet(r2?.proved, ['P1', 'P2', 'SLOW', 'TAIL']), `unexpected resume proved: ${JSON.stringify(r2?.proved)}`)
    check(!p2Calls.has('P1') && !p2Calls.has('P2'), `double proof attempted on resume: ${JSON.stringify([...p2Calls])}`)
    check(p2Calls.get('SLOW') === 1 && p2Calls.get('TAIL') === 1, `unexpected resume calls: ${JSON.stringify([...p2Calls])}`)
    check(rowOf(wl, job, 'P1')?.proofId === p1Proof && rowOf(wl, job, 'P2')?.proofId === p2Proof, 'pass1 proofs overwritten on resume')
    check(wl.ready(job).length === 0, 'ready() not empty after resume')
  }]
]

export async function runSchedulerExam(runFn = runReady) {
  const scenarios = []
  for (const [id, fn] of SCENARIOS) scenarios.push(await runCase(id, runFn, fn))
  const passed = scenarios.filter(s => s.pass).length
  return { pass: passed === scenarios.length, totals: { scenarios: scenarios.length, passed, failed: scenarios.length - passed }, scenarios }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runSchedulerExam()
  console.log(JSON.stringify(report, null, 2))
  if (!report.pass) process.exitCode = 1
}
