// CU lead contract, 13 Dec 2026. Pure synthetic queue observations; no runtime or clock access.
import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeQueue } from '../replay/queue-cycle.mjs'

const lane = (id, readyMs, startedMs = null, finishedMs = null, verifiedMs = null, nextStartedMs = null) =>
  ({ id, readyMs, startedMs, finishedMs, verifiedMs, nextStartedMs })
const empty = () => ({ completed: 0, active: 0, verificationPending: 0, idleWithWork: 0,
  oldestIdleMs: 0, assignmentWaitMs: [], verificationWaitMs: [], refillWaitMs: [] })
const sample = () => ({ nowMs: 200, lanes: [
  lane('verified-idle', 0, 10, 30, 100),
  lane('running', 150, 160),
  lane('verification-idle', 10, 20, 120),
  lane('waiting', 80),
  lane('overlapping-verification', 1, 3, 10, 100, 15),
  lane('refilled-unverified', 10, 10, 20, null, 20),
  lane('verified-refilled', 0, 100, 110, 112, 130),
  lane('zero-at-now', 200, 200, 200, 200, 200)
] })
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    Object.values(value).forEach(freeze)
  }
  return value
}
const reject = value => assert.throws(() => summarizeQueue(value))

test('empty queues have zero counts, zero idle age and no observed waits', () => {
  assert.deepEqual(summarizeQueue({ nowMs: 0, lanes: [] }), empty())
})

test('counts states independently and sorts observed durations numerically', () => {
  assert.deepEqual(summarizeQueue(sample()), {
    completed: 4, active: 1, verificationPending: 2, idleWithWork: 3, oldestIdleMs: 170,
    assignmentWaitMs: [0, 0, 2, 10, 10, 10, 100],
    verificationWaitMs: [0, 2, 70, 90], refillWaitMs: [0, 0, 5, 20]
  })
})

test('verification may overlap the next assignment without delaying its observed refill', () => {
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('overlap', 0, 2, 10, 90, 15)] }), {
    ...empty(), completed: 1, assignmentWaitMs: [2], verificationWaitMs: [80], refillWaitMs: [5]
  })
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('pending', 0, 2, 10, null, 15)] }), {
    ...empty(), verificationPending: 1, assignmentWaitMs: [2], refillWaitMs: [5]
  })
})

test('unknown observations do not become zero waits or waits measured through now', () => {
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('waiting', 30)] }), {
    ...empty(), idleWithWork: 1, oldestIdleMs: 70
  })
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('active', 30, 40)] }), {
    ...empty(), active: 1, assignmentWaitMs: [10]
  })
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('finished', 30, 40, 60)] }), {
    ...empty(), verificationPending: 1, idleWithWork: 1, oldestIdleMs: 40, assignmentWaitMs: [10]
  })
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('verified', 30, 40, 60, 70)] }), {
    ...empty(), completed: 1, idleWithWork: 1, oldestIdleMs: 40,
    assignmentWaitMs: [10], verificationWaitMs: [10]
  })
})

test('zero is observed, including a next start at zero and the exact now boundary', () => {
  assert.deepEqual(summarizeQueue({ nowMs: 0, lanes: [lane('zero', 0, 0, 0, 0, 0)] }), {
    ...empty(), completed: 1, assignmentWaitMs: [0], verificationWaitMs: [0], refillWaitMs: [0]
  })
  assert.deepEqual(summarizeQueue({ nowMs: 100, lanes: [lane('ready-now', 100)] }), {
    ...empty(), idleWithWork: 1
  })
})

test('idle age begins at finish, survives verification, and stops after refill', () => {
  const input = { nowMs: 100, lanes: [lane('one', 0, 10, 40)] }
  assert.equal(summarizeQueue(input).oldestIdleMs, 60)
  input.lanes[0].verifiedMs = 99
  assert.equal(summarizeQueue(input).oldestIdleMs, 60)
  input.lanes[0].nextStartedMs = 70
  assert.deepEqual(summarizeQueue(input), { ...empty(), completed: 1,
    assignmentWaitMs: [10], verificationWaitMs: [59], refillWaitMs: [30] })
})

test('handles the safe integer boundary without truncating to 32 bits', () => {
  const max = Number.MAX_SAFE_INTEGER
  assert.deepEqual(summarizeQueue({ nowMs: max, lanes: [lane('large', 0, max - 2, max - 1, max, max)] }), {
    ...empty(), completed: 1, assignmentWaitMs: [max - 2], verificationWaitMs: [1], refillWaitMs: [1]
  })
  assert.equal(summarizeQueue({ nowMs: max, lanes: [lane('idle', 0)] }).oldestIdleMs, max)
})

test('is deterministic, order-independent and does not mutate frozen inputs', () => {
  const input = freeze(sample()), before = JSON.stringify(input)
  const first = summarizeQueue(input)
  assert.deepEqual(summarizeQueue(input), first)
  assert.deepEqual(summarizeQueue({ nowMs: input.nowMs, lanes: [...input.lanes].reverse() }), first)
  assert.equal(JSON.stringify(input), before)
})

test('rejects invalid input containers and missing top-level required fields', () => {
  for (const value of [undefined, null, [], 1, 'queue', {}, { nowMs: 0 }, { lanes: [] },
    { nowMs: 0, lanes: null }, { nowMs: 0, lanes: {} }, { nowMs: 0, lanes: 'lanes' }]) reject(value)
  for (const value of [undefined, null, [], 1, 'lane']) reject({ nowMs: 100, lanes: [value] })
  reject({ nowMs: 100, lanes: new Array(1) })
})

test('requires every lane field even where null is a valid unknown observation', () => {
  for (const field of Object.keys(lane('complete', 0, 10, 20, 30, 40))) {
    const row = lane('complete', 0, 10, 20, 30, 40)
    delete row[field]
    reject({ nowMs: 100, lanes: [row] })
  }
})

test('rejects invalid timestamps rather than coercing numbers or unknowns', () => {
  const bad = [-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1,
    '0', true, false, undefined, {}, [], 1n]
  for (const value of [...bad, null]) reject({ nowMs: value, lanes: [] })
  for (const field of ['readyMs', 'startedMs', 'finishedMs', 'verifiedMs', 'nextStartedMs']) {
    for (const value of [...bad, ...(field === 'readyMs' ? [null] : [])]) {
      reject({ nowMs: 100, lanes: [{ ...lane('bad-time', 0, 10, 20, 30, 40), [field]: value }] })
    }
  }
})

test('rejects every future timestamp, not just future finishes or verification', () => {
  for (const row of [lane('ready', 101), lane('start', 0, 101),
    lane('finish', 0, 10, 101), lane('verify', 0, 10, 20, 101),
    lane('refill', 0, 10, 20, 30, 101)]) {
    reject({ nowMs: 100, lanes: [row] })
  }
})

test('rejects reversed observed chronology, but not overlap with verification', () => {
  for (const row of [lane('before-ready', 20, 10), lane('finish-before-start', 0, 20, 10),
    lane('verify-before-finish', 0, 10, 30, 20), lane('refill-before-finish', 0, 10, 30, 40, 29)]) {
    reject({ nowMs: 100, lanes: [row] })
  }
})

test('rejects duplicate lane identities even with conflicting state', () => {
  reject({ nowMs: 100, lanes: [lane('same', 0), lane('same', 0)] })
  reject({ nowMs: 100, lanes: [lane('same', 0, 10), lane('same', 0, 10, 20, 30, 40)] })
})
