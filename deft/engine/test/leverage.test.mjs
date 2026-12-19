import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreLeverage } from '../replay/leverage.mjs'

const item = (id, agent, startMs, endMs, accepted = true) =>
  Object.freeze({ id, agent, startMs, endMs, accepted })
const base = (extra = {}) => ({ startMs: 1000, endMs: 2000, humanActiveMs: 250, work: [], ...extra })

test('unions per-agent overlaps, excludes rejected work, and keeps inputs pure', () => {
  const work = Object.freeze([
    item('d1', 'a', 1000, 1400), item('d2', 'a', 1200, 1300),
    item('d3', 'a', 1300, 1600), item('d4', 'a', 1600, 1700),
    item('d5', 'a', 1800, 2000), item('d6', 'a', 1700, 1800, false),
    item('d7', 'b', 1500, 2000), item('d8', 'b', 1000, 1600),
    item('d9', '__proto__', 1000, 1100)
  ])
  const run = Object.freeze(base({ work }))
  assert.deepEqual(scoreLeverage(run), {
    acceptedMs: 2000, wallMs: 1000, parallelism: 2, leverage: 8, accepted: 8, rejected: 1
  })
})

test('handles empty or rejected-only work and null or zero humanActiveMs', () => {
  assert.deepEqual(scoreLeverage(base({ endMs: 1500, humanActiveMs: 100 })), {
    acceptedMs: 0, wallMs: 500, parallelism: 0, leverage: 0, accepted: 0, rejected: 0
  })
  const w = [item('d1', 'a', 1000, 1250)]
  for (const humanActiveMs of [null, 0]) {
    assert.deepEqual(scoreLeverage(base({ endMs: 1500, humanActiveMs, work: w })), {
      acceptedMs: 250, wallMs: 500, parallelism: 0.5, leverage: null, accepted: 1, rejected: 0
    })
  }
  assert.deepEqual(scoreLeverage(base({ endMs: 1500, humanActiveMs: 50, work: [item('r1', 'a', 1000, 1500, false)] })), {
    acceptedMs: 0, wallMs: 500, parallelism: 0, leverage: 0, accepted: 0, rejected: 1
  })
})

test('fails closed on duplicate deliverable IDs regardless of agent or acceptance', () => {
  const cases = [
    [item('d1', 'a', 1000, 1200), item('d1', 'a', 1300, 1500)],
    [item('d1', 'a', 1000, 1200, true), item('d1', 'a', 1200, 1400, false)],
    [item('d1', 'a', 1000, 1200, false), item('d1', 'a', 1200, 1400, false)],
    [item('d1', 'a', 1000, 1200), item('d1', 'b', 1200, 1400)]
  ]
  for (const work of cases) assert.throws(() => scoreLeverage(base({ work })), RangeError)
})

test('rejects out-of-window intervals without clipping, including rejected entries', () => {
  const bad = [
    item('d1', 'a', 999, 1200), item('d2', 'a', 1800, 2001),
    item('d3', 'a', 500, 2500), item('d4', 'a', 999, 1200, false)
  ]
  for (const w of bad) assert.throws(() => scoreLeverage(base({ work: [w] })), RangeError)
})

test('rejects malformed runs, invalid times, non-booleans, holes, and sum overflow', () => {
  const missing = k => { const o = base(); delete o[k]; return o }
  const badRuns = [
    null, undefined, [], Object.create(base()), missing('startMs'), missing('endMs'),
    missing('humanActiveMs'), missing('work'), base({ startMs: -1 }), base({ startMs: 1000.5 }),
    base({ endMs: 1000 }), base({ endMs: 900 }), base({ endMs: Infinity }),
    base({ humanActiveMs: undefined }), base({ humanActiveMs: -1 }), base({ humanActiveMs: 10.5 }),
    base({ humanActiveMs: 1001 }), base({ humanActiveMs: '10' }), base({ work: null }),
    base({ work: new Array(1) }),
    { startMs: 0, endMs: Number.MAX_SAFE_INTEGER, humanActiveMs: null,
      work: [item('a', 'a1', 0, Number.MAX_SAFE_INTEGER), item('b', 'a2', 0, Number.MAX_SAFE_INTEGER)] }
  ]
  for (const r of badRuns) assert.throws(() => scoreLeverage(r), RangeError)

  const badItems = [
    null, { id: 'x', agent: 'a', startMs: 1000, endMs: 1100 },
    item('', 'a', 1000, 1100), item(' d1', 'a', 1000, 1100), item('d1', ' ', 1000, 1100),
    item('d1', 'a', 1000, 1000), item('d1', 'a', 1200, 1100), item('d1', 'a', 1000.5, 1100),
    item('d1', 'a', 1000, NaN), item('d1', 'a', 1000, 1100, 1), item('d1', 'a', 1000, 1100, 'true')
  ]
  for (const w of badItems) assert.throws(() => scoreLeverage(base({ work: [w] })), RangeError)
})
