// Independent revision-race examiner for Worklog begin() / proveAssignment().
// Exercises concurrent separate DB connections, close/reopen, descendant invalidation
// without own sourceVersion change, ABA parent/self/grandparent cycles, and late/unrelated races.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Worklog } from '../worklog.mjs'

const item = (key, dependsOn = [], sourceVersion = 'v1') => ({ key, dependsOn, sourceVersion })
const rowOf = (wl, jobId, key) => wl.snapshot(jobId).find(r => r.key === key)

function isDeepFrozen(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return true
  if (seen.has(value)) return true
  seen.add(value)
  if (!Object.isFrozen(value)) return false
  return Object.values(value).every(v => isDeepFrozen(v, seen))
}

function roundTrip(value, label, failures) {
  let raw, copy
  try {
    raw = JSON.stringify(value)
    if (typeof raw !== 'string' || raw.length === 0) throw Error('empty serialization')
    copy = JSON.parse(raw)
  } catch (err) {
    failures.push(`${label}: assignment is not JSON-serializable (${err?.message ?? String(err)})`)
    return null
  }
  if (!isDeepStrictEqual(copy, value)) {
    failures.push(`${label}: JSON round-trip altered assignment value`)
  }
  return copy
}

function runScenario(id, WorklogClass, fn) {
  const tmpDir = mkdtempSync(join(tmpdir(), `cu-rev-race-${id}-`))
  const dbPath = join(tmpDir, 'worklog.sqlite')
  const openConns = new Set()
  const failures = []
  let staleTested = 0, staleRefused = 0, staleAccepted = 0
  let validTested = 0, validSucceeded = 0

  const open = () => { const wl = new WorklogClass(dbPath); openConns.add(wl); return wl }
  const close = wl => { if (!wl) return; openConns.delete(wl); wl.close() }
  const assert = (cond, msg) => { if (!cond) failures.push(msg); return cond }

  const beginChecked = (wl, jobId, key, label) => {
    const a = wl.begin(jobId, key)
    assert(a !== null && a !== undefined, `${label}: begin() returned empty assignment`)
    if (a !== null && a !== undefined) {
      assert(isDeepFrozen(a), `${label}: assignment is not deeply frozen`)
      roundTrip(a, label, failures)
    }
    return a
  }

  const expectValid = (wl, jobId, key, assignment, proofId, expectedVer, label) => {
    validTested++
    try { wl.proveAssignment(assignment, proofId) } catch (err) {
      failures.push(`${label}: valid proveAssignment threw (${err?.message ?? String(err)})`)
      return false
    }
    const row = rowOf(wl, jobId, key)
    if (row?.proofId !== proofId || row?.sourceVersion !== expectedVer) {
      failures.push(`${label}: proof not recorded on ${key} (proofId=${JSON.stringify(row?.proofId)}, ver=${JSON.stringify(row?.sourceVersion)})`)
      return false
    }
    validSucceeded++
    return true
  }

  const expectStale = (wl, jobId, key, assignment, staleProofId, expectedProofId, expectedVer, label) => {
    staleTested++
    let threw = false
    try { wl.proveAssignment(assignment, staleProofId) } catch { threw = true }
    const row = rowOf(wl, jobId, key)
    const persisted = row?.proofId === staleProofId
    const intact = row?.proofId === expectedProofId && row?.sourceVersion === expectedVer
    if (threw && !persisted && intact) { staleRefused++; return true }
    if (!threw || persisted) staleAccepted++
    if (!threw) failures.push(`${label}: stale proveAssignment did not throw`)
    if (persisted) failures.push(`${label}: stale proofId ${staleProofId} persisted on ${key}`)
    if (!intact) failures.push(`${label}: state changed on ${key} after stale attempt (proofId=${JSON.stringify(row?.proofId)}, ver=${JSON.stringify(row?.sourceVersion)})`)
    return false
  }

  const proveFresh = (wl, jobId, key, proofId, expectedVer, label) =>
    expectValid(wl, jobId, key, beginChecked(wl, jobId, key, `${label}-begin`), proofId, expectedVer, label)

  try {
    fn({ open, close, assert, beginChecked, expectValid, expectStale, proveFresh, failures })
  } catch (err) {
    failures.push(`exception: ${err?.message ?? String(err)}`)
  } finally {
    for (const wl of [...openConns]) {
      try { wl.close() } catch (err) { failures.push(`close: ${err?.message ?? String(err)}`) }
    }
    rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    id, pass: failures.length === 0 && staleAccepted === 0,
    staleTested, staleRefused, staleAccepted, validTested, validSucceeded, failures
  }
}

const SCENARIOS = [
  ['assignment-serializable-reopen', ({ open, close, assert, beginChecked, expectValid, failures }) => {
    const job = 'job-ser'
    const a = open()
    a.create(job, [item('A'), item('B', ['A'])])
    const rawA = JSON.stringify(beginChecked(a, job, 'A', 'A-begin'))
    close(a)

    const a2 = open()
    expectValid(a2, job, 'A', JSON.parse(rawA), 'proof-A-1', 'v1', 'A-after-reopen')
    const rawB = JSON.stringify(beginChecked(a2, job, 'B', 'B-begin'))
    const b = open()
    expectValid(b, job, 'B', JSON.parse(rawB), 'proof-B-1', 'v1', 'B-other-conn-serialized')
    assert(rowOf(a2, job, 'B')?.proofId === 'proof-B-1', 'connA2 did not observe connB proof on B')
    assert(a2.ready(job).length === 0, 'ready() should be empty after all items proved')
    if (failures.length === 0) assert(rowOf(b, job, 'A')?.proofId === 'proof-A-1', 'A proof lost on connB')
  }],

  ['begin-rejects-unready-and-proved', ({ open, assert, proveFresh }) => {
    const job = 'job-gate'
    const wl = open()
    wl.create(job, [item('A'), item('B', ['A'])])
    let got = null
    try { got = wl.begin(job, 'B') } catch { got = null }
    assert(got === null || got === undefined, 'begin() issued assignment for unready item B')
    proveFresh(wl, job, 'A', 'proof-A-1', 'v1', 'A-prove')
    let again = null
    try { again = wl.begin(job, 'A') } catch { again = null }
    assert(again === null || again === undefined, 'begin() issued assignment for already-proved item A')
  }],

  ['concurrent-direct-revise-stale', ({ open, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-direct'
    const connA = open(), connB = open()
    connA.create(job, [item('A')])
    const assignA = beginChecked(connA, job, 'A', 'A-v1-begin')
    connB.revise(job, 'A', 'v2')
    expectStale(connA, job, 'A', assignA, 'proof-A-stale', null, 'v2', 'direct-revise')
    proveFresh(connB, job, 'A', 'proof-A-v2', 'v2', 'A-v2-reprove')
  }],

  ['descendant-invalidation-same-sourceVersion', ({ open, close, assert, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-desc'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('P'), item('B', ['A', 'P']), item('C', ['B'])])
    proveFresh(connA, job, 'A', 'proof-A-1', 'v1', 'A1')
    proveFresh(connA, job, 'P', 'proof-P-1', 'v1', 'P1')

    const assignB = beginChecked(connA, job, 'B', 'B-begin')
    connB.revise(job, 'A', 'v2') // B.sourceVersion remains 'v1'
    expectStale(connA, job, 'B', assignB, 'proof-B-stale', null, 'v1', 'direct-descendant-same-ver')
    assert(rowOf(connA, job, 'P')?.proofId === 'proof-P-1', 'unaffected join parent P lost proof')

    proveFresh(connB, job, 'A', 'proof-A-2', 'v2', 'A2')
    proveFresh(connB, job, 'B', 'proof-B-2', 'v1', 'B2')
    const rawC = JSON.stringify(beginChecked(connA, job, 'C', 'C-begin'))
    close(connA); close(connB)

    const connC = open()
    connC.revise(job, 'A', 'v3') // invalidates A, B, C; B and C still have sourceVersion 'v1'
    close(connC)

    const connD = open()
    expectStale(connD, job, 'C', JSON.parse(rawC), 'proof-C-stale', null, 'v1', 'transitive-descendant-after-reopen')
    assert(rowOf(connD, job, 'B')?.proofId === null && rowOf(connD, job, 'B')?.sourceVersion === 'v1', 'B should be invalidated with sourceVersion v1')
    assert(rowOf(connD, job, 'P')?.proofId === 'proof-P-1', 'P should remain proved after reopen')
  }],

  ['aba-self-revision', ({ open, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-aba-self'
    const connA = open(), connB = open()
    connA.create(job, [item('A')])
    const assignA = beginChecked(connA, job, 'A', 'A-v1-initial')
    connB.revise(job, 'A', 'v2')
    connB.revise(job, 'A', 'v1')
    expectStale(connA, job, 'A', assignA, 'proof-A-stale-aba', null, 'v1', 'aba-self')
    proveFresh(connB, job, 'A', 'proof-A-fresh', 'v1', 'aba-self-fresh')
  }],

  ['aba-parent-revision-reproof-new-id', ({ open, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-aba-parent-new'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('B', ['A'])])
    proveFresh(connA, job, 'A', 'proof-A-1', 'v1', 'A1')
    const assignB = beginChecked(connA, job, 'B', 'B-before-aba')

    connB.revise(job, 'A', 'v2')
    connB.revise(job, 'A', 'v1')
    proveFresh(connB, job, 'A', 'proof-A-2', 'v1', 'A2-reproof')
    expectStale(connA, job, 'B', assignB, 'proof-B-stale-aba', null, 'v1', 'aba-parent-new-id')
    proveFresh(connA, job, 'B', 'proof-B-fresh', 'v1', 'B-fresh-after-aba')
  }],

  ['aba-parent-revision-reproof-same-id-reopen', ({ open, close, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-aba-parent-same'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('B', ['A'])])
    proveFresh(connA, job, 'A', 'proof-A-1', 'v1', 'A1')
    const rawB = JSON.stringify(beginChecked(connA, job, 'B', 'B-before-full-aba'))

    connB.revise(job, 'A', 'v2')
    connB.revise(job, 'A', 'v1')
    proveFresh(connB, job, 'A', 'proof-A-1', 'v1', 'A-same-proof-id')
    close(connA); close(connB)

    const connC = open()
    expectStale(connC, job, 'B', JSON.parse(rawB), 'proof-B-stale-same-id', null, 'v1', 'aba-parent-same-id')
    proveFresh(connC, job, 'B', 'proof-B-fresh', 'v1', 'B-fresh-after-same-id')
  }],

  ['aba-grandparent-transitive', ({ open, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-aba-gp'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('B', ['A']), item('C', ['B'])])
    proveFresh(connA, job, 'A', 'proof-A-1', 'v1', 'A1')
    proveFresh(connA, job, 'B', 'proof-B-1', 'v1', 'B1')
    const assignC = beginChecked(connA, job, 'C', 'C-before-gp-aba')

    connB.revise(job, 'A', 'v2')
    connB.revise(job, 'A', 'v1')
    proveFresh(connB, job, 'A', 'proof-A-2', 'v1', 'A2')
    proveFresh(connB, job, 'B', 'proof-B-2', 'v1', 'B2')
    expectStale(connA, job, 'C', assignC, 'proof-C-stale-gp', null, 'v1', 'aba-grandparent')
    proveFresh(connB, job, 'C', 'proof-C-fresh', 'v1', 'C-fresh-after-gp')
  }],

  ['late-duplicate-assignment-race', ({ open, assert, beginChecked, expectValid, expectStale }) => {
    const job = 'job-dup-race'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('B', ['A'])])
    const a1 = beginChecked(connA, job, 'A', 'A-connA')
    const a2 = beginChecked(connB, job, 'A', 'A-connB')
    let a1Won = false
    try { connA.proveAssignment(a1, 'proof-A-1'); a1Won = true } catch {}
    if (a1Won) {
      assert(rowOf(connA, job, 'A')?.proofId === 'proof-A-1', 'first-prover proof not recorded')
      expectStale(connB, job, 'A', a2, 'proof-A-2', 'proof-A-1', 'v1', 'late-duplicate-loser')
      assert(rowOf(connA, job, 'A')?.proofId === 'proof-A-1', 'winner proof overwritten')
    } else {
      // Latest-begin-wins semantics: a1 was superseded, so a2 must win and late a1 must stay stale.
      expectValid(connB, job, 'A', a2, 'proof-A-2', 'v1', 'latest-begin-winner')
      expectStale(connA, job, 'A', a1, 'proof-A-1', 'proof-A-2', 'v1', 'superseded-late-loser')
      assert(rowOf(connB, job, 'A')?.proofId === 'proof-A-2', 'winner proof overwritten')
    }
  }],

  ['late-result-after-revise-and-reproof', ({ open, beginChecked, expectStale, proveFresh }) => {
    const job = 'job-late-reproved'
    const connA = open(), connB = open()
    connA.create(job, [item('A')])
    const assignOld = beginChecked(connA, job, 'A', 'A-v1-old')
    connB.revise(job, 'A', 'v2')
    proveFresh(connB, job, 'A', 'proof-A-v2', 'v2', 'A-v2-proved')
    expectStale(connA, job, 'A', assignOld, 'proof-A-v1-late', 'proof-A-v2', 'v2', 'late-v1-after-v2')
  }],

  ['unrelated-concurrent-branch-preserved', ({ open, assert, beginChecked, expectValid, proveFresh }) => {
    const job = 'job-unrelated'
    const connA = open(), connB = open()
    connA.create(job, [item('A'), item('B', ['A']), item('U'), item('V', ['U'])])
    proveFresh(connB, job, 'A', 'proof-A-1', 'v1', 'A1')

    const assignU = beginChecked(connA, job, 'U', 'U-begin')
    connB.revise(job, 'A', 'v2')
    proveFresh(connB, job, 'A', 'proof-A-2', 'v2', 'A2')
    proveFresh(connB, job, 'B', 'proof-B-2', 'v1', 'B2')
    expectValid(connA, job, 'U', assignU, 'proof-U-1', 'v1', 'unrelated-U-succeeds')

    const assignV = beginChecked(connA, job, 'V', 'V-begin')
    connB.revise(job, 'A', 'v3')
    expectValid(connA, job, 'V', assignV, 'proof-V-1', 'v1', 'unrelated-V-succeeds')
    assert(rowOf(connA, job, 'A')?.proofId === null && rowOf(connA, job, 'B')?.proofId === null, 'revised branch A/B should be unproved')
  }],

  ['unrelated-concurrent-job-isolation', ({ open, assert, beginChecked, expectValid }) => {
    const connA = open(), connB = open()
    connA.create('job-1', [item('X'), item('Y', ['X'])])
    connA.create('job-2', [item('X'), item('Y', ['X'])])
    const assignJ2 = beginChecked(connA, 'job-2', 'X', 'j2-X-begin')
    connB.revise('job-1', 'X', 'v2')
    expectValid(connA, 'job-2', 'X', assignJ2, 'proof-j2-X', 'v1', 'j2-X-isolated')
    assert(rowOf(connB, 'job-1', 'X')?.sourceVersion === 'v2' && rowOf(connB, 'job-1', 'X')?.proofId === null, 'job-1 X state mismatch')
  }],

  ['diamond-join-3conn-reopen', ({ open, close, assert, beginChecked, expectValid, expectStale, proveFresh }) => {
    const job = 'job-diamond'
    const connA = open(), connB = open(), connC = open()
    connA.create(job, [item('R1'), item('R2'), item('J', ['R1', 'R2']), item('S', ['J'])])
    proveFresh(connA, job, 'R1', 'proof-R1-1', 'v1', 'R1-1')
    proveFresh(connB, job, 'R2', 'proof-R2-1', 'v1', 'R2-1')

    const rawJ = JSON.stringify(beginChecked(connA, job, 'J', 'J-begin'))
    connB.revise(job, 'R1', 'v2')
    expectStale(connC, job, 'J', JSON.parse(rawJ), 'proof-J-stale', null, 'v1', 'diamond-J-stale-3rd-conn')
    assert(rowOf(connC, job, 'R2')?.proofId === 'proof-R2-1', 'R2 should stay proved')

    proveFresh(connB, job, 'R1', 'proof-R1-2', 'v2', 'R1-2')
    const assignJ2 = beginChecked(connB, job, 'J', 'J-rebegin')
    expectValid(connA, job, 'J', assignJ2, 'proof-J-2', 'v1', 'J-valid-cross-conn')
    const rawS = JSON.stringify(beginChecked(connC, job, 'S', 'S-begin'))
    close(connA); close(connB); close(connC)

    const connD = open()
    expectValid(connD, job, 'S', JSON.parse(rawS), 'proof-S-2', 'v1', 'S-after-reopen')
    assert(connD.ready(job).length === 0, 'diamond ready() should be empty at end')
  }]
]

export function runRevisionRaceExam(WorklogClass = Worklog) {
  const results = SCENARIOS.map(([id, fn]) => runScenario(id, WorklogClass, fn))
  const passed = results.filter(r => r.pass).length
  const staleProofsTested = results.reduce((s, r) => s + r.staleTested, 0)
  const staleProofsRefused = results.reduce((s, r) => s + r.staleRefused, 0)
  const staleProofsAccepted = results.reduce((s, r) => s + r.staleAccepted, 0)
  const validProofsTested = results.reduce((s, r) => s + r.validTested, 0)
  const validProofsSucceeded = results.reduce((s, r) => s + r.validSucceeded, 0)
  const pass = passed === results.length && staleProofsAccepted === 0
  return {
    pass,
    totals: {
      scenarios: results.length, passed, failed: results.length - passed,
      staleProofsTested, staleProofsRefused, staleProofsAccepted,
      validProofsTested, validProofsSucceeded
    },
    scenarios: results
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = runRevisionRaceExam()
  console.log(JSON.stringify(report, null, 2))
  if (!report.pass) process.exitCode = 1
}
