// CU examiner, 13 Dec 2026. All reports are synthetic; no browser or worker runtime.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateCatalog } from '../browser/catalog.mjs'
import { scoreFanout } from '../replay/fanout-score.mjs'

function report(workers = 1, count = 6) {
  const rows = Array.from({ length: count }, (_, i) => {
    const seed = 300 - i
    const { code, revision, title, quantity } = generateCatalog(seed).target
    const startedMs = 10 + Math.floor(i / workers) * 10
    return { seed, code, revision, title, quantity, worker: i % workers,
      startedMs, endedMs: startedMs + 10 }
  })
  return { count, workers, maxInFlight: Math.min(workers, count),
    wallMs: 100 + Math.ceil(count / workers) * 10, lookupP50Ms: 10, lookupP95Ms: 10,
    verified: count, reopenLookups: 0, rows }
}
function rejected(serial, parallel, pattern) {
  const result = scoreFanout(serial, parallel)
  assert.equal(result.valid, false)
  assert.equal(result.wholeRunRatio, null)
  assert.equal(result.hotLoopRatio, null)
  assert.ok(result.errors.length)
  if (pattern) assert.ok(result.errors.some(e => pattern.test(e)), JSON.stringify(result.errors))
}
function freeze(v) {
  if (v && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(freeze) }
  return v
}

test('separates whole-run time from the measured hot loop without mutating reports', () => {
  const serial = freeze(report()), parallel = freeze(report(3))
  const result = scoreFanout(serial, parallel)
  assert.equal(result.valid, true)
  assert.deepEqual(result.errors, [])
  assert.equal(result.wholeRunRatio, 160 / 120)
  assert.equal(result.hotLoopRatio, 3)
  assert.equal(result.serial.hotMs, 60)
  assert.equal(result.parallel.hotMs, 20)
  assert.equal(result.parallel.maxInFlight, 3)
  assert.equal(result.parallel.verified, 6)
  assert.deepEqual(scoreFanout(serial, parallel), result)
})

test('grades every catalog field independently even if both reports agree on a forgery', () => {
  for (const [field, value] of [['code', 'wrong'], ['revision', 'stale'], ['title', 'wrong'], ['quantity', -1]]) {
    const serial = report(), parallel = report(3)
    serial.rows[2][field] = parallel.rows[2][field] = value
    rejected(serial, parallel, /catalog verification/)
  }
  const parallel = report(3)
  Object.assign(parallel.rows[0], generateCatalog(300).decoys[0])
  rejected(report(), parallel, /catalog verification/)
})

test('requires exact workload, seed types and request order, with no missing or duplicated rows', () => {
  for (const change of [p => p.rows.reverse(), p => { p.rows[0].seed = '300' },
    p => { p.rows[1] = { ...p.rows[0] } }, p => p.rows.pop(),
    p => p.rows.push({ ...p.rows[0] }), p => { delete p.rows[1] },
    p => { p.rows[0].seed = 299 }]) {
    const parallel = report(3); change(parallel)
    rejected(report(), parallel, /rows/)
  }
  rejected(report(), report(3, 9), /different counts/)
})

test('rejects malformed reports and invalid numeric metadata without throwing', () => {
  for (const value of [null, undefined, [], 1, 'report', {}]) {
    rejected(value, report(3)); rejected(report(), value)
  }
  for (const [field, values] of [
    ['count', [0, 301, 1.5, '6', NaN]], ['workers', [0, 13, 1.5, '3', NaN]],
    ['wallMs', [0, -1, NaN, Infinity, '160']], ['verified', [true, false, 5, '6']],
    ['reopenLookups', [1, -1, '0', null, undefined]],
    ['maxInFlight', [-1, 13, 1.5, '3', NaN]],
    ['lookupP50Ms', [-1, NaN, Infinity, '10', 1000]],
    ['lookupP95Ms', [-1, NaN, Infinity, '10', 1000]], ['rows', [null, {}, 'rows']],
  ]) for (const value of values) {
    const parallel = report(3); parallel[field] = value
    rejected(report(), parallel, new RegExp(field))
  }
  const parallel = report(3); parallel.lookupP50Ms = 11
  rejected(report(), parallel, /lookupP50Ms/)
  rejected(report(2), report(3), /one worker/)
  rejected(report(), report(), /multiple workers/)
})

test('requires bounded integer worker IDs, including zero, and supports up to twelve workers', () => {
  assert.equal(scoreFanout(report(), report(12)).valid, true)
  for (const value of [-1, 3, 0.5, '0', NaN, Infinity, null, undefined]) {
    const parallel = report(3); parallel.rows[0].worker = value
    rejected(report(), parallel, /worker/)
  }
})

test('covers the full 300-seed workload and does not require all workers to overlap', () => {
  const full = scoreFanout(report(1, 300), report(12, 300))
  assert.equal(full.valid, true)
  assert.equal(full.parallel.verified, 300)
  assert.equal(full.parallel.maxInFlight, 12)
  const partial = report(2)
  partial.workers = 12
  assert.equal(scoreFanout(report(), partial).valid, true)
})

test('accepts batch boundaries at zero and wall time', () => {
  const serial = report(), parallel = report(3)
  serial.rows.forEach(r => { r.startedMs -= 10; r.endedMs -= 10 })
  parallel.rows.forEach(r => { r.startedMs -= 10; r.endedMs -= 10 })
  serial.wallMs = 60; parallel.wallMs = 20
  const result = scoreFanout(serial, parallel)
  assert.equal(result.valid, true)
  assert.equal(result.wholeRunRatio, 3)
  assert.equal(result.hotLoopRatio, 3)
})

test('rejects malformed rows, nonfinite, reversed and out-of-wall intervals', () => {
  for (const row of [null, [], 'row', 0]) {
    const parallel = report(3); parallel.rows[0] = row
    rejected(report(), parallel, /rows\[0\]/)
  }
  for (const field of ['startedMs', 'endedMs']) for (const value of [-1, NaN, Infinity, '10', 121, undefined]) {
    const parallel = report(3); parallel.rows[0][field] = value
    rejected(report(), parallel, /interval/)
  }
  const parallel = report(3); parallel.rows[0].startedMs = 21
  rejected(report(), parallel, /interval/)
})

test('detects same-worker overlap, nested intervals and forged maxInFlight', () => {
  const nested = report(3)
  nested.rows[0].endedMs = 35
  rejected(report(), nested, /worker 0 has overlapping/)
  const assigned = report(3); assigned.rows[1].worker = 0
  rejected(report(), assigned, /worker 0 has overlapping/)
  for (const max of [0, 1, 2, 4, 12]) {
    const parallel = report(3); parallel.maxInFlight = max
    rejected(report(), parallel, /maxInFlight/)
  }
})

test('uses half-open intervals and requires real overlap in a multi-worker report', () => {
  const parallel = report(3)
  parallel.rows.forEach((r, i) => { r.startedMs = i * 10; r.endedMs = (i + 1) * 10 })
  parallel.maxInFlight = 1
  rejected(report(), parallel, /require observed overlap/)
  const serial = report()
  serial.rows[1].startedMs = 19
  rejected(serial, report(3), /overlapping/)
  assert.equal(scoreFanout(report(), report(3)).valid, true) // touching batches have peak 3, not 6
})

test('orders intervals by time without reordering the workload and accepts a slowdown', () => {
  const parallel = report(3)
  parallel.rows.forEach(r => { r.startedMs = 100 - r.startedMs; r.endedMs = r.startedMs + 10 })
  parallel.wallMs = 200
  const result = scoreFanout(report(), parallel)
  assert.equal(result.valid, true)
  assert.equal(result.wholeRunRatio, 0.8)
  assert.equal(result.hotLoopRatio, 3)
})

test('treats zero-length intervals as empty and rejects an unmeasurable hot loop', () => {
  const serial = report(), parallel = report(3)
  serial.rows[1].startedMs = serial.rows[1].endedMs = 15
  parallel.rows[0].startedMs = parallel.rows[0].endedMs = 15
  assert.equal(scoreFanout(serial, parallel).valid, true)
  serial.rows.forEach(r => { r.startedMs = r.endedMs = 10 })
  serial.maxInFlight = 0
  rejected(serial, parallel, /hot loop/)
})

test('suppresses nonrepresentable speed ratios', () => {
  const serial = report(), parallel = report(3)
  serial.wallMs = Number.MAX_VALUE
  parallel.rows.forEach((r, i) => {
    r.startedMs = Math.floor(i / 3) * Number.MIN_VALUE
    r.endedMs = r.startedMs + Number.MIN_VALUE
  })
  parallel.wallMs = 2 * Number.MIN_VALUE
  parallel.lookupP50Ms = parallel.lookupP95Ms = Number.MIN_VALUE
  rejected(serial, parallel, /not representable/)
})
