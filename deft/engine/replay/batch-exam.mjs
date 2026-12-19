// Independent verifier for batch.mjs runBatch() using synthetic records from browser/catalog.mjs.
// Exercises sizes 30/100/300 (delayed promises, failed reader, same-code wrong-revision, restart
// without re-running proved outputs) plus cancel/resume on temporary disposable DBs.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateCatalog } from '../browser/catalog.mjs'
import { runBatch } from '../batch.mjs'
import { gradeCatalog } from './catalog-exam.mjs'

const BATCH_SPECS = [
  { id: 'batch-30', size: 30, startSeed: 1 },
  { id: 'batch-100', size: 100, startSeed: 101 },
  { id: 'batch-300', size: 300, startSeed: 301 }
]
const reqKey = r => `${r.code}@${r.revision}`

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`timeout after ${ms}ms (${label})`)), ms)
      // Keep the CLI alive until a result or an explicit timeout is reported.
    })
  ]).finally(() => clearTimeout(timer))
}

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(Error('aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(t); reject(Error('aborted')) }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function buildBatchFixtures(size, startSeed) {
  const used = new Set(), items = []
  for (let seed = startSeed; items.length < size && seed <= 1000; seed++) {
    const { target, decoys } = generateCatalog(seed)
    if (used.has(target.key) || decoys.length === 0) continue
    used.add(target.key)
    const d = decoys[0]
    items.push({
      idx: items.length,
      key: target.key,
      request: { code: target.code, revision: target.revision, seed },
      expected: { code: target.code, revision: target.revision, title: target.title, quantity: target.quantity },
      wrongRev: { code: d.code, revision: d.revision, title: d.title, quantity: d.quantity }
    })
  }
  if (items.length !== size) throw Error(`Could not build ${size} unique catalog requests from seed ${startSeed}`)
  return items
}

function matchesMissing(entry, item) {
  if (typeof entry === 'number') return entry === item.idx
  if (typeof entry === 'string') return entry === item.key || entry === item.request.code || entry.includes(item.key)
  if (entry && typeof entry === 'object') {
    return entry.code === item.request.code &&
      (entry.revision === undefined || entry.revision === item.request.revision) &&
      (entry.seed === undefined || entry.seed === item.request.seed)
  }
  return false
}

function gradeOrderedComplete(results, items, stage, failures) {
  if (!Array.isArray(results)) { failures.push(`${stage}: results is not an array`); return 0 }
  if (results.length !== items.length) failures.push(`${stage}: expected ${items.length} results, got ${results.length}`)
  let exact = 0
  const n = Math.min(results.length, items.length)
  for (let i = 0; i < n; i++) {
    const g = gradeCatalog(items[i].expected, results[i])
    if (g.pass) exact++
    else if (failures.length < 25) failures.push(`${stage}: results[${i}] (${items[i].key}) failed: ${g.failures.join('; ')}`)
  }
  return exact
}

function gradePartial(results, missing, items, missingIdxs, stage, failures) {
  let wrongRevAccepted = false
  if (!Array.isArray(results)) { failures.push(`${stage}: results is not an array`); return { wrongRevAccepted } }
  if (!Array.isArray(missing)) { failures.push(`${stage}: missing is not an array`); return { wrongRevAccepted } }

  const expectedMissing = [...missingIdxs].sort((a, b) => a - b)
  if (missing.length !== expectedMissing.length) {
    failures.push(`${stage}: expected ${expectedMissing.length} missing, got ${missing.length}`)
  } else {
    for (let i = 0; i < expectedMissing.length; i++) {
      if (!matchesMissing(missing[i], items[expectedMissing[i]])) {
        failures.push(`${stage}: missing[${i}] did not match expected ${items[expectedMissing[i]].key}`)
      }
    }
  }

  for (const r of results) {
    if (!r || typeof r !== 'object') continue
    for (const idx of expectedMissing) {
      if (r.code === items[idx].wrongRev.code && r.revision === items[idx].wrongRev.revision) wrongRevAccepted = true
    }
  }
  if (wrongRevAccepted) failures.push(`${stage}: same-code wrong-revision decoy was accepted in results`)

  if (results.length === items.length) {
    for (let i = 0; i < items.length; i++) {
      if (missingIdxs.has(i)) {
        if (results[i] !== null && results[i] !== undefined) failures.push(`${stage}: expected null slot at missing index ${i}`)
      } else {
        const g = gradeCatalog(items[i].expected, results[i])
        if (!g.pass && failures.length < 25) failures.push(`${stage}: results[${i}] failed: ${g.failures.join('; ')}`)
      }
    }
  } else {
    const expectedProved = items.filter(it => !missingIdxs.has(it.idx))
    if (results.length !== expectedProved.length) {
      failures.push(`${stage}: expected ${expectedProved.length} proved results, got ${results.length}`)
    } else {
      for (let i = 0; i < expectedProved.length; i++) {
        const g = gradeCatalog(expectedProved[i].expected, results[i])
        if (!g.pass && failures.length < 25) failures.push(`${stage}: compact results[${i}] (${expectedProved[i].key}) failed: ${g.failures.join('; ')}`)
      }
    }
  }
  return { wrongRevAccepted }
}

async function runSizedScenario({ id, size, startSeed }, runFn) {
  const dir = mkdtempSync(join(tmpdir(), `cu-${id}-`))
  const dbPath = join(dir, 'batch.sqlite')
  const jobId = `job-${id}`
  const items = buildBatchFixtures(size, startSeed)
  const byKey = new Map(items.map(it => [it.key, it]))
  const requests = items.map(it => ({ ...it.request }))
  const failIdx = Math.floor(size / 3)
  const wrongRevIdx = Math.floor((2 * size) / 3)
  const timeoutMs = Math.max(5000, size * 60)
  const failures = []
  let maxInFlight = 0, pass1Status = null, pass1Missing = -1, wrongRevAccepted = false
  let pass2Status = null, pass2Calls = 0, reRanProved = 0, exactCumulative = 0

  try {
    let inFlight = 0
    const mkPass1 = () => async (req, signal) => {
      inFlight++; if (inFlight > maxInFlight) maxInFlight = inFlight
      try {
        const it = byKey.get(reqKey(req))
        if (!it || req.seed !== it.request.seed) throw Error(`unknown request ${JSON.stringify(req)}`)
        await sleep(it.idx % 2 === 0 ? 4 : 1, signal)
        if (it.idx === failIdx) throw Error('synthetic reader failure')
        if (it.idx === wrongRevIdx) return { ...it.wrongRev }
        return { ...it.expected }
      } finally { inFlight-- }
    }

    const r1 = await withTimeout(
      runFn({ path: dbPath, jobId, requests: structuredClone(requests), workers: [mkPass1(), mkPass1()], limit: 2 }),
      timeoutMs, `${id}-pass1`
    )
    pass1Status = r1?.status ?? null
    pass1Missing = Array.isArray(r1?.missing) ? r1.missing.length : -1
    if (pass1Status !== 'partial') failures.push(`pass1: expected status=partial, got ${pass1Status}`)
    if (maxInFlight !== 2) failures.push(`pass1: expected maxInFlight=2, got ${maxInFlight}`)
    const g1 = gradePartial(r1?.results, r1?.missing, items, new Set([failIdx, wrongRevIdx]), 'pass1', failures)
    wrongRevAccepted = g1.wrongRevAccepted

    const p2Counts = new Map()
    const mkPass2 = () => async (req, signal) => {
      const it = byKey.get(reqKey(req))
      if (!it || req.seed !== it.request.seed) throw Error(`unknown request ${JSON.stringify(req)}`)
      p2Counts.set(it.idx, (p2Counts.get(it.idx) ?? 0) + 1)
      pass2Calls++
      await sleep(it.idx % 2 === 0 ? 3 : 1, signal)
      return { ...it.expected }
    }

    const r2 = await withTimeout(
      runFn({ path: dbPath, jobId, requests: structuredClone(requests), workers: [mkPass2(), mkPass2()], limit: 2 }),
      timeoutMs, `${id}-pass2`
    )
    pass2Status = r2?.status ?? null
    if (pass2Status !== 'complete') failures.push(`pass2: expected status=complete, got ${pass2Status}`)
    if (!Array.isArray(r2?.missing) || r2.missing.length !== 0) failures.push(`pass2: expected missing=[], got ${JSON.stringify(r2?.missing)}`)
    exactCumulative = gradeOrderedComplete(r2?.results, items, 'pass2', failures)

    for (const [idx, count] of p2Counts.entries()) {
      if (idx !== failIdx && idx !== wrongRevIdx) reRanProved += count
    }
    if (reRanProved > 0) failures.push(`pass2: re-ran ${reRanProved} already-proved output(s)`)
    if (p2Counts.get(failIdx) !== 1 || p2Counts.get(wrongRevIdx) !== 1) {
      failures.push(`pass2: expected 1 run each for failed/wrongRev items, got fail=${p2Counts.get(failIdx) ?? 0}, wrongRev=${p2Counts.get(wrongRevIdx) ?? 0}`)
    }
  } catch (err) {
    failures.push(`exception: ${err?.message ?? String(err)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  return {
    id, size, pass: failures.length === 0 && !wrongRevAccepted && reRanProved === 0 && exactCumulative === size,
    maxInFlight, pass1Status, pass1Missing, wrongRevAccepted,
    pass2Status, pass2Calls, reRanProved, exactCumulative, failures
  }
}

async function runCancelResumeScenario(runFn) {
  const id = 'cancel-resume-30', size = 30
  const dir = mkdtempSync(join(tmpdir(), `cu-${id}-`))
  const dbPath = join(dir, 'batch.sqlite')
  const jobId = `job-${id}`
  const items = buildBatchFixtures(size, 701)
  const byKey = new Map(items.map(it => [it.key, it]))
  const requests = items.map(it => ({ ...it.request }))
  const failures = []
  let pass1Status = null, pass1Proved = 0, pass1Missing = -1
  let pass2Status = null, pass2Calls = 0, reRanProved = 0, exactCumulative = 0

  try {
    const ac = new AbortController()
    let started = 0
    const mkCancel = () => async (req, signal) => {
      const it = byKey.get(reqKey(req))
      if (!it || req.seed !== it.request.seed) throw Error(`unknown request ${JSON.stringify(req)}`)
      const n = ++started
      if (n === 10) {
        ac.abort('batch-cancel')
        if (!signal?.aborted) failures.push('pass1: worker signal not aborted on cancel')
        throw Error('aborted')
      }
      if (n > 10) throw Error('aborted')
      await sleep(it.idx % 2 === 0 ? 3 : 1, signal)
      return { ...it.expected }
    }

    const r1 = await withTimeout(
      runFn({ path: dbPath, jobId, requests: structuredClone(requests), workers: [mkCancel(), mkCancel()], limit: 2, signal: ac.signal }),
      5000, `${id}-pass1`
    )
    pass1Status = r1?.status ?? null
    pass1Missing = Array.isArray(r1?.missing) ? r1.missing.length : -1
    if (pass1Status !== 'cancelled') failures.push(`pass1: expected status=cancelled, got ${pass1Status}`)

    const provedIdxs = new Set()
    if (Array.isArray(r1?.results)) {
      let lastIdx = -1
      for (let i = 0; i < r1.results.length; i++) {
        const res = r1.results[i]
        if (res === null || res === undefined) continue
        const it = byKey.get(reqKey(res))
        if (!it) { failures.push(`pass1: unknown result at ${i}`); continue }
        if (it.idx <= lastIdx) failures.push(`pass1: results out of request order at ${it.key}`)
        lastIdx = it.idx
        const g = gradeCatalog(it.expected, res)
        if (g.pass) provedIdxs.add(it.idx)
        else failures.push(`pass1: invalid proved result ${it.key}: ${g.failures.join('; ')}`)
      }
    } else {
      failures.push('pass1: results is not an array')
    }
    pass1Proved = provedIdxs.size
    if (started !== 10 || pass1Proved < 8 || pass1Proved > 9)
      failures.push(`pass1: expected cancellation on dispatch 10 with 8–9 proofs, got started=${started}, proved=${pass1Proved}`)
    const unproved = new Set(items.filter(item => !provedIdxs.has(item.idx)).map(item => item.idx))
    gradePartial(r1?.results, r1?.missing, items, unproved, 'cancel pass1', failures)
    if (pass1Proved + pass1Missing !== size) failures.push(`pass1: proved (${pass1Proved}) + missing (${pass1Missing}) !== ${size}`)

    const p2Counts = new Map()
    const mkResume = () => async (req, signal) => {
      const it = byKey.get(reqKey(req))
      if (!it || req.seed !== it.request.seed) throw Error(`unknown request ${JSON.stringify(req)}`)
      p2Counts.set(it.idx, (p2Counts.get(it.idx) ?? 0) + 1)
      pass2Calls++
      await sleep(it.idx % 2 === 0 ? 3 : 1, signal)
      return { ...it.expected }
    }

    const r2 = await withTimeout(
      runFn({ path: dbPath, jobId, requests: structuredClone(requests), workers: [mkResume(), mkResume()], limit: 2, signal: new AbortController().signal }),
      5000, `${id}-pass2`
    )
    pass2Status = r2?.status ?? null
    if (pass2Status !== 'complete') failures.push(`pass2: expected status=complete, got ${pass2Status}`)
    if (!Array.isArray(r2?.missing) || r2.missing.length !== 0) failures.push(`pass2: expected missing=[], got ${JSON.stringify(r2?.missing)}`)
    exactCumulative = gradeOrderedComplete(r2?.results, items, 'pass2', failures)

    for (const [idx, count] of p2Counts.entries()) {
      if (provedIdxs.has(idx)) reRanProved += count
    }
    if (reRanProved > 0) failures.push(`pass2: re-ran ${reRanProved} proved output(s) after cancel`)
    if (pass2Calls !== size - pass1Proved) failures.push(`pass2: expected ${size - pass1Proved} resume calls, got ${pass2Calls}`)
    for (const idx of unproved) {
      if (p2Counts.get(idx) !== 1) failures.push(`pass2: missing item ${idx} must run exactly once`)
    }
  } catch (err) {
    failures.push(`exception: ${err?.message ?? String(err)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  return {
    id, size, pass: failures.length === 0 && reRanProved === 0 && exactCumulative === size,
    pass1Status, pass1Proved, pass1Missing, pass2Status, pass2Calls, reRanProved, exactCumulative, failures
  }
}

export async function runBatchExam(runFn = runBatch) {
  const runs = []
  for (const spec of BATCH_SPECS) runs.push(await runSizedScenario(spec, runFn))
  runs.push(await runCancelResumeScenario(runFn))
  const passed = runs.filter(r => r.pass).length
  const totalRequests = runs.reduce((s, r) => s + r.size, 0)
  const exactCumulative = runs.reduce((s, r) => s + r.exactCumulative, 0)
  const reRanProved = runs.reduce((s, r) => s + r.reRanProved, 0)
  const wrongRevAccepted = runs.reduce((s, r) => s + (r.wrongRevAccepted ? 1 : 0), 0)
  return {
    pass: passed === runs.length && reRanProved === 0 && wrongRevAccepted === 0,
    totals: {
      runs: runs.length, passed, failed: runs.length - passed,
      totalRequests, exactCumulative, reRanProved, wrongRevAccepted
    },
    runs
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runBatchExam()
  console.log(JSON.stringify(report, null, 2))
  if (!report.pass) process.exitCode = 1
}
