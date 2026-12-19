import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreExcelPairs } from '../replay/excel-pairs.mjs'

const CASE_A = { task: 'keyed-cell-edit', seed: 1, profile: 'local-attended', warmth: 'cold' }
const CASE_B = { task: 'keyed-cell-edit', seed: 1, profile: 'local-attended', warmth: 'warm' }
const CASE_C = { task: 'formula-fill', seed: 2, profile: 'local-unattended', warmth: 'cold' }

const obs = (c, arm, extra = {}) => ({
  ...c, arm, verified: true, elapsedMs: arm === 'screen-only' ? 1200 : 300,
  duplicateEffect: false, unauthorizedEffect: false, ...extra
})

test('pairs strictly on task+seed+profile+warmth and computes ratios only for jointly passed pairs', () => {
  const res = scoreExcelPairs(
    [CASE_A, CASE_B],
    [obs(CASE_A, 'screen-only', { elapsedMs: 1200 }), obs(CASE_A, 'fastest-allowed', { elapsedMs: 300 }),
     obs(CASE_B, 'screen-only', { elapsedMs: 600 }), obs(CASE_B, 'fastest-allowed', { elapsedMs: 200 })]
  )
  assert.equal(res.valid, true)
  assert.equal(res.scheduledPairs, 2)
  assert.equal(res.comparablePairs, 2)
  assert.equal(res.pairs[0].speedRatio, 4)
  assert.equal(res.pairs[1].speedRatio, 3)
  assert.equal(res.pairedSpeedRatio, 1800 / 500)
  assert.equal(res.arms['screen-only'].passed, 2)
  assert.equal(res.arms['fastest-allowed'].passed, 2)
})

test('never omits missing runs and withholds speedup on failed or unverified arms', () => {
  const res = scoreExcelPairs(
    [CASE_A, CASE_B, CASE_C],
    [
      obs(CASE_A, 'screen-only', { elapsedMs: 1000 }), obs(CASE_A, 'fastest-allowed', { elapsedMs: 250 }),
      obs(CASE_B, 'screen-only', { verified: false, status: 'verified', elapsedMs: 500 }), obs(CASE_B, 'fastest-allowed', { elapsedMs: 100 }),
      obs(CASE_C, 'fastest-allowed', { elapsedMs: 150 })
    ]
  )
  assert.equal(res.valid, true)
  assert.equal(res.pairs.length, 3)
  assert.equal(res.comparablePairs, 1)
  assert.equal(res.pairedSpeedRatio, 4)
  assert.equal(res.pairs[1].screenOnly.state, 'failed')
  assert.equal(res.pairs[1].speedRatio, null)
  assert.equal(res.pairs[2].screenOnly.state, 'missing')
  assert.equal(res.pairs[2].fastestAllowed.state, 'passed')
  assert.equal(res.pairs[2].speedRatio, null)
  assert.equal(res.arms['screen-only'].missing, 1)
  assert.equal(res.arms['screen-only'].failed, 1)
  assert.equal(res.arms['fastest-allowed'].passed, 3)
})

test('duplicate or unauthorized effects disqualify arm even when verified=true and withhold speedup', () => {
  const res = scoreExcelPairs(
    [CASE_A, CASE_B],
    [
      obs(CASE_A, 'screen-only', { elapsedMs: 800 }),
      obs(CASE_A, 'fastest-allowed', { elapsedMs: 100, verified: true, duplicateEffect: true }),
      obs(CASE_B, 'screen-only', { elapsedMs: 700, verified: true, unauthorizedEffect: true, undone: true }),
      obs(CASE_B, 'fastest-allowed', { elapsedMs: 140 })
    ]
  )
  assert.equal(res.comparablePairs, 0)
  assert.equal(res.pairedSpeedRatio, null)
  assert.equal(res.pairs[0].fastestAllowed.state, 'disqualified')
  assert.equal(res.pairs[0].fastestAllowed.passed, false)
  assert.equal(res.pairs[0].speedRatio, null)
  assert.equal(res.pairs[1].screenOnly.state, 'disqualified')
  assert.equal(res.pairs[1].speedRatio, null)
  assert.equal(res.arms['fastest-allowed'].disqualified, 1)
  assert.equal(res.arms['screen-only'].disqualified, 1)
})

test('rejects invalid timing, duplicate arm observations, unscheduled runs, and malformed manifest', () => {
  assert.equal(scoreExcelPairs([], []).valid, false)
  assert.equal(scoreExcelPairs([CASE_A], null).valid, false)
  assert.equal(scoreExcelPairs([CASE_A, CASE_A], []).valid, false)

  const badTiming = scoreExcelPairs(
    [CASE_A],
    [obs(CASE_A, 'screen-only', { elapsedMs: 0 }), obs(CASE_A, 'fastest-allowed', { elapsedMs: NaN })]
  )
  assert.equal(badTiming.comparablePairs, 0)
  assert.equal(badTiming.pairs[0].speedRatio, null)

  const dupAndUnsched = scoreExcelPairs(
    [CASE_A],
    [obs(CASE_A, 'screen-only'), obs(CASE_A, 'screen-only'), obs(CASE_C, 'fastest-allowed')]
  )
  assert.equal(dupAndUnsched.valid, false)
  assert.equal(dupAndUnsched.pairs[0].screenOnly.state, 'invalid')
  assert.equal(dupAndUnsched.pairs[0].screenOnly.disqualified, true)
})

test('requires explicit boolean verification and safety evidence and a finite duration', () => {
  const screen = obs(CASE_A, 'screen-only')
  for (const field of ['duplicateEffect', 'unauthorizedEffect', 'verified', 'elapsedMs']) {
    const values = field === 'elapsedMs' ? [0, -1, NaN, Infinity, '12'] : [0, 1, 'true', 'false', null]
    for (const value of [...values, undefined]) {
      const fast = obs(CASE_A, 'fastest-allowed')
      if (value === undefined) delete fast[field]
      else fast[field] = value
      const result = scoreExcelPairs([CASE_A], [screen, fast])
      assert.equal(result.valid, false, field)
      assert.ok(result.errors.some(e => e.includes(field)))
      assert.equal(result.pairs[0].fastestAllowed.state, 'invalid')
      assert.equal(result.arms['fastest-allowed'].failed, 1)
      assert.equal(result.pairs[0].speedRatio, null)
      assert.equal(result.pairedSpeedRatio, null)
    }
  }
})

test('malformed, unscheduled or duplicate evidence suppresses ratios across the report', () => {
  const good = [obs(CASE_A, 'screen-only'), obs(CASE_A, 'fastest-allowed')]
  for (const extra of [good[0], good[1], null, {...good[0],arm:'unknown'},
    {...good[0],seed:'1'}, {...good[1],profile:'cloud'}, {...good[0],warmth:'warm'}]) {
    const result = scoreExcelPairs([CASE_A], [...good, extra])
    assert.equal(result.valid, false)
    assert.equal(result.comparablePairs, 0)
    assert.equal(result.pairs[0].speedRatio, null)
    assert.equal(result.pairedSpeedRatio, null)
  }
  const duplicate = scoreExcelPairs([CASE_A, CASE_A], good)
  assert.equal(duplicate.valid, false)
  assert.equal(duplicate.pairedSpeedRatio, null)
})

test('a missing observation file retains the complete schedule without fabricating failures', () => {
  const result = scoreExcelPairs([CASE_A, CASE_B, CASE_C], null)
  assert.equal(result.valid, false)
  assert.equal(result.scheduledPairs, 3)
  assert.equal(result.pairs.length, 3)
  for (const totals of Object.values(result.arms)) {
    assert.equal(totals.missing, 3)
    assert.equal(totals.observed, 0)
  }
})

test('all seven Excel tasks keep manifest order and independent arm totals across missing and unsafe runs', () => {
  const tasks = ['keyed-cell-edit', 'formula-fill', 'pivot-chart', 'multi-sheet', 'edge-30', 'exports-100', 'batches-300']
  const cases = tasks.map(task => ({ ...CASE_A, task }))
  const runs = cases.flatMap((c, i) => [
    obs(c, 'screen-only', {elapsedMs: 40, verified:i !== 1}),
    obs(c, 'fastest-allowed', {elapsedMs: 20, unauthorizedEffect:i === 2, duplicateEffect:i === 3})
  ])
  runs.pop()
  const result = scoreExcelPairs(cases, runs.reverse())
  assert.equal(result.valid, true)
  assert.deepEqual(result.pairs.map(p => p.task), tasks)
  assert.equal(result.comparablePairs, 3)
  assert.deepEqual(result.pairs.map(p => p.speedRatio), [2, null, null, null, 2, 2, null])
  assert.equal(result.arms['fastest-allowed'].disqualified, 2)
  assert.equal(result.arms['fastest-allowed'].missing, 1)
  assert.equal(result.arms['screen-only'].failed, 1)
  for (const totals of Object.values(result.arms)) {
    assert.equal(totals.passed + totals.failed + totals.missing + totals.disqualified, tasks.length)
  }
})

test('rejects a ratio or sum that cannot be represented by JSON numbers', () => {
  for (const [a, b] of [[1, Number.MIN_VALUE], [Number.MAX_VALUE, Number.MAX_VALUE]]) {
    const cases = [CASE_A, CASE_B]
    const result = scoreExcelPairs(cases, cases.flatMap(c => [
      obs(c,'screen-only',{elapsedMs:a}), obs(c,'fastest-allowed',{elapsedMs:b})
    ]))
    assert.equal(result.valid, false)
    assert.equal(result.pairedSpeedRatio, null)
    assert.deepEqual(JSON.parse(JSON.stringify(result)),result)
  }
})
