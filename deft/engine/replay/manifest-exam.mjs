// Independent manifest examiner for Worklog checkpointing, dependency joins and invalidation.
// Uses temporary disposable SQLite DBs; prints honest JSON totals per size and exits nonzero on failure.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worklog } from '../worklog.mjs'

const SIZES = [30, 100, 300]
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const keyOf = i => `item-${String(i + 1).padStart(3, '0')}`
const eqArr = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i])

export function buildGraph(size) {
  const items = []
  for (let i = 0; i < size; i++) {
    const lane = i % 4
    const row = Math.floor(i / 4)
    const deps = []
    if (i === size - 1 && size >= 12) {
      deps.push(keyOf(i - 3), keyOf(i - 2), keyOf(i - 1))
    } else if (row > 0) {
      deps.push(keyOf(i - 4))
      if ((lane === 0 || lane === 2) && row % 3 === 0) deps.push(keyOf(i - 3))
      if ((lane === 1 || lane === 3) && row % 2 === 0) deps.push(keyOf(i - 5))
    }
    deps.sort(cmp)
    items.push({ key: keyOf(i), dependsOn: deps, sourceVersion: 'v1' })
  }
  return items
}

function expectedAffected(items, rootKey) {
  const children = new Map(items.map(it => [it.key, []]))
  for (const it of items) {
    for (const dep of it.dependsOn) children.get(dep).push(it.key)
  }
  const affected = new Set([rootKey])
  const queue = [rootKey]
  for (let head = 0; head < queue.length; head++) {
    for (const next of children.get(queue[head]) ?? []) {
      if (!affected.has(next)) { affected.add(next); queue.push(next) }
    }
  }
  return affected
}

function expectedReady(state) {
  const out = []
  for (const row of state.values()) {
    if (row.proofId === null && row.dependsOn.every(d => state.get(d).proofId !== null)) out.push(row.key)
  }
  return out.sort(cmp)
}

function gradeReady(actual, expected, stage, failures) {
  if (!Array.isArray(actual)) {
    failures.push(`${stage}: ready() must return an array`)
    return false
  }
  if (eqArr(actual, expected)) return true
  const sorted = actual.every((k, i) => typeof k === 'string' && (i === 0 || cmp(actual[i - 1], k) < 0))
  const expSet = new Set(expected), actSet = new Set(actual)
  const missing = expected.filter(k => !actSet.has(k))
  const extra = actual.filter(k => !expSet.has(k))
  if (!sorted && missing.length === 0 && extra.length === 0) {
    failures.push(`${stage}: ready() keys not strictly sorted`)
  } else {
    failures.push(`${stage}: ready() mismatch (missing=${missing.length} [${missing.slice(0, 5)}], extra=${extra.length} [${extra.slice(0, 5)}])`)
  }
  return false
}

function gradeSnapshot(actual, state, stage, failures) {
  if (!Array.isArray(actual)) {
    failures.push(`${stage}: snapshot() must return an array`)
    return { ok: false, omitted: state.size, byKey: new Map() }
  }
  const byKey = new Map()
  let sorted = true, dups = 0, extra = 0
  for (let i = 0; i < actual.length; i++) {
    const row = actual[i]
    const k = row?.key
    if (typeof k !== 'string' || (i > 0 && cmp(actual[i - 1]?.key, k) >= 0)) sorted = false
    if (typeof k === 'string') {
      if (byKey.has(k)) dups++
      byKey.set(k, row)
      if (!state.has(k)) extra++
    }
  }
  const missing = [], badVer = [], badProof = [], badDeps = []
  for (const exp of state.values()) {
    const row = byKey.get(exp.key)
    if (!row) { missing.push(exp.key); continue }
    if (row.sourceVersion !== exp.sourceVersion) badVer.push(exp.key)
    if (row.proofId !== exp.proofId) badProof.push(exp.key)
    if (!Array.isArray(row.dependsOn) || !row.dependsOn.every(d => typeof d === 'string') ||
        !eqArr([...row.dependsOn].sort(cmp), exp.dependsOn)) badDeps.push(exp.key)
  }
  const before = failures.length
  if (!sorted) failures.push(`${stage}: snapshot() keys not strictly sorted`)
  if (dups > 0) failures.push(`${stage}: snapshot() contained ${dups} duplicate key(s)`)
  if (extra > 0) failures.push(`${stage}: snapshot() contained ${extra} unexpected key(s)`)
  if (missing.length) failures.push(`${stage}: omitted ${missing.length} output(s) [${missing.slice(0, 5)}]`)
  if (badVer.length) failures.push(`${stage}: sourceVersion mismatch on ${badVer.length} item(s) [${badVer.slice(0, 5)}]`)
  if (badProof.length) failures.push(`${stage}: proofId mismatch on ${badProof.length} item(s) [${badProof.slice(0, 5)}]`)
  if (badDeps.length) failures.push(`${stage}: dependsOn mismatch on ${badDeps.length} item(s) [${badDeps.slice(0, 5)}]`)
  return { ok: failures.length === before, omitted: missing.length, byKey }
}

function runSize(size, WorklogClass) {
  const tmpDir = mkdtempSync(join(tmpdir(), `cu-manifest-${size}-`))
  const dbPath = join(tmpDir, 'worklog.sqlite')
  const jobId = `job-${size}`
  const items = buildGraph(size)
  const state = new Map(items.map(it => [it.key, { ...it, dependsOn: [...it.dependsOn], proofId: null }]))
  const changedKey = keyOf(4) // item-005: row 1 lane 0 (has ancestor item-001 + diamond-join descendants)
  const half = Math.floor(size / 2)
  const failures = []
  let checksPassed = 0, checksFailed = 0
  const check = ok => { if (ok) checksPassed++; else checksFailed++; return ok }

  let wl = null, provedBeforeRevise = 0, expectedInvalidated = 0, actualInvalidated = 0
  let expectedPreserved = 0, actualPreserved = 0, staleProofRefused = false
  let finalProved = 0, omittedOutputs = size, reprovedInPhase2 = 0

  try {
    wl = new WorklogClass(dbPath)
    wl.create(jobId, structuredClone(items))
    check(gradeSnapshot(wl.snapshot(jobId), state, 'initial', failures).ok)
    check(gradeReady(wl.ready(jobId), expectedReady(state), 'initial', failures))

    // Phase 1: prove first half in deterministic ready order
    const preProved = new Map()
    for (let step = 0; step < half; step++) {
      const expReady = expectedReady(state)
      const actReady = wl.ready(jobId)
      if (!check(gradeReady(actReady, expReady, `phase1-step-${step}`, failures))) break
      const key = actReady[0]
      const proofId = `proof-${size}-${key}-r1`
      wl.prove(jobId, key, state.get(key).sourceVersion, proofId)
      state.get(key).proofId = proofId
      preProved.set(key, proofId)
      provedBeforeRevise++
    }
    check(gradeSnapshot(wl.snapshot(jobId), state, 'pre-reopen', failures).ok)

    // Checkpoint close and reopen
    wl.close(); wl = null
    wl = new WorklogClass(dbPath)
    check(gradeSnapshot(wl.snapshot(jobId), state, 'post-reopen', failures).ok)
    check(gradeReady(wl.ready(jobId), expectedReady(state), 'post-reopen', failures))

    // Revise one source halfway and grade exact invalidation against independent BFS
    const affected = expectedAffected(items, changedKey)
    for (const key of preProved.keys()) {
      if (affected.has(key)) expectedInvalidated++; else expectedPreserved++
    }
    wl.revise(jobId, changedKey, 'v2')
    state.get(changedKey).sourceVersion = 'v2'
    for (const key of affected) state.get(key).proofId = null

    const postRevise = gradeSnapshot(wl.snapshot(jobId), state, 'post-revise', failures)
    check(postRevise.ok)
    for (const [key, oldProof] of preProved.entries()) {
      const row = postRevise.byKey.get(key)
      if (affected.has(key) && row?.proofId === null) actualInvalidated++
      if (!affected.has(key) && row?.proofId === oldProof) actualPreserved++
    }
    if (actualInvalidated !== expectedInvalidated) {
      failures.push(`post-revise: under-invalidated ${expectedInvalidated - actualInvalidated} affected proved item(s)`)
    }
    if (actualPreserved !== expectedPreserved) {
      failures.push(`post-revise: over-invalidated ${expectedPreserved - actualPreserved} unaffected proved item(s)`)
    }
    check(actualInvalidated === expectedInvalidated && actualPreserved === expectedPreserved)
    check(gradeReady(wl.ready(jobId), expectedReady(state), 'post-revise', failures))

    // Reopen again to confirm invalidation durability, then verify stale proof is refused
    wl.close(); wl = null
    wl = new WorklogClass(dbPath)
    check(gradeSnapshot(wl.snapshot(jobId), state, 'post-revise-reopen', failures).ok)

    let staleThrew = false, staleRet
    try { staleRet = wl.prove(jobId, changedKey, 'v1', `proof-${size}-${changedKey}-stale`) } catch { staleThrew = true }
    const explicitlyRefused = staleThrew || staleRet === false || staleRet === 'stale' ||
      staleRet === 'conflict' || staleRet === 'rejected' || staleRet?.ok === false ||
      staleRet?.accepted === false || ['stale', 'conflict', 'rejected'].includes(staleRet?.status)
    const afterStale = gradeSnapshot(wl.snapshot(jobId), state, 'after-stale-proof', failures)
    const staleRow = afterStale.byKey.get(changedKey)
    staleProofRefused = explicitlyRefused && afterStale.ok && staleRow?.proofId === null && staleRow?.sourceVersion === 'v2'
    if (!explicitlyRefused) failures.push('stale-proof: prove() did not throw or return an explicit refusal for stale sourceVersion')
    check(staleProofRefused)

    // Phase 2: finish all remaining and invalidated items
    const maxSteps = size * 2
    for (let step = 0; step < maxSteps; step++) {
      const expReady = expectedReady(state)
      const actReady = wl.ready(jobId)
      if (!check(gradeReady(actReady, expReady, `phase2-step-${step}`, failures))) break
      if (actReady.length === 0) break
      const key = actReady[0]
      const proofId = `proof-${size}-${key}-r2`
      wl.prove(jobId, key, state.get(key).sourceVersion, proofId)
      state.get(key).proofId = proofId
      reprovedInPhase2++
    }

    // Final reopen and completeness check (no omitted outputs, every item proved)
    wl.close(); wl = null
    wl = new WorklogClass(dbPath)
    const finalSnap = gradeSnapshot(wl.snapshot(jobId), state, 'final', failures)
    check(finalSnap.ok)
    omittedOutputs = finalSnap.omitted
    finalProved = [...finalSnap.byKey.values()].filter(r => typeof r.proofId === 'string' && r.proofId.length > 0).length
    if (finalProved !== size) failures.push(`final: expected ${size} proved items, got ${finalProved}`)
    check(finalProved === size)
    check(gradeReady(wl.ready(jobId), [], 'final', failures))
  } catch (err) {
    failures.push(`exception: ${err?.message ?? String(err)}`)
    checksFailed++
  } finally {
    try { wl?.close() } catch (err) { failures.push(`close: ${err?.message ?? String(err)}`); checksFailed++ }
    rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    size, pass: failures.length === 0, items: size, provedBeforeRevise,
    expectedInvalidated, actualInvalidated, expectedPreserved, actualPreserved,
    staleProofRefused, reprovedInPhase2, finalProved, omittedOutputs,
    checksPassed, checksFailed, failures
  }
}

export function runManifestExam(WorklogClass = Worklog, sizes = SIZES) {
  const runs = sizes.map(size => runSize(size, WorklogClass))
  const passedSizes = runs.filter(r => r.pass).length
  const totalFailures = runs.reduce((sum, r) => sum + r.failures.length, 0)
  return {
    pass: passedSizes === runs.length && totalFailures === 0,
    totals: {
      sizes: runs.length, passedSizes, failedSizes: runs.length - passedSizes,
      totalItems: runs.reduce((sum, r) => sum + r.items, 0), totalFailures
    },
    runs
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = runManifestExam()
  console.log(JSON.stringify(report, null, 2))
  if (!report.pass) process.exitCode = 1
}
