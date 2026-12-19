import test from 'node:test'
import assert from 'node:assert/strict'
import { gradeTrim } from '../evidence.mjs'

const LOCKED_DIGEST = 'sha256:synthetic-locked-track-0001'

function validPair(beforeOverrides = {}, afterOverrides = {}) {
  return {
    before: {
      revision: 0,
      split: 180,
      total: 360,
      firstEnd: 180,
      secondStart: 180,
      lockedDigest: LOCKED_DIGEST,
      ...beforeOverrides
    },
    after: {
      revision: 1,
      split: 186,
      total: 360,
      firstEnd: 186,
      secondStart: 186,
      lockedDigest: LOCKED_DIGEST,
      ...afterOverrides
    }
  }
}

test('passes a valid synthetic trim from revision 0 to 1', () => {
  const result = gradeTrim(validPair())
  assert.deepEqual(result, { pass: true, failures: [] })
})

test('passes a valid synthetic trim with higher revision and frozen snapshots', () => {
  const pair = validPair({ revision: 41 }, { revision: 42 })
  const input = Object.freeze({
    before: Object.freeze(pair.before),
    after: Object.freeze(pair.after)
  })
  const result = gradeTrim(input)
  assert.deepEqual(result, { pass: true, failures: [] })
})

test('ignores reported status: claimed success cannot rescue failed invariants', () => {
  const pair = validPair({}, { split: 180, firstEnd: 180, secondStart: 180 })
  const result = gradeTrim({
    ...pair,
    status: 'verified',
    ok: true,
    pass: true,
    before: { ...pair.before, status: 'verified' },
    after: { ...pair.after, status: 'verified' }
  })
  assert.equal(result.pass, false)
  assert.ok(result.failures.some(msg => msg.includes('after.split')))
})

test('ignores reported status: claimed failure does not fail valid snapshots', () => {
  const pair = validPair()
  const result = gradeTrim({
    ...pair,
    status: 'failed',
    ok: false,
    pass: false,
    before: { ...pair.before, status: 'error' },
    after: { ...pair.after, status: 'uncertain' }
  })
  assert.deepEqual(result, { pass: true, failures: [] })
})

test('rejects missing or non-object top-level evidence and snapshots', () => {
  for (const bad of [undefined, null, 'bad', 42, true, []]) {
    const result = gradeTrim(bad)
    assert.equal(result.pass, false)
    assert.equal(result.failures.length, 1)
  }

  for (const badSnap of [undefined, null, 'snap', 0, []]) {
    const missingBefore = gradeTrim({ before: badSnap, after: validPair().after })
    assert.equal(missingBefore.pass, false)
    assert.ok(missingBefore.failures.some(msg => msg.includes('before snapshot')))

    const missingAfter = gradeTrim({ before: validPair().before, after: badSnap })
    assert.equal(missingAfter.pass, false)
    assert.ok(missingAfter.failures.some(msg => msg.includes('after snapshot')))
  }
})

test('rejects invalid numeric field types and unsafe numbers', () => {
  const badValues = [NaN, Infinity, -Infinity, 180.5, '180', null, undefined, true, {}, [], 180n, Number.MAX_SAFE_INTEGER + 1]
  const fields = ['revision', 'split', 'total', 'firstEnd', 'secondStart']

  for (const field of fields) {
    for (const badValue of badValues) {
      const beforeResult = gradeTrim(validPair({ [field]: badValue }))
      assert.equal(beforeResult.pass, false, `expected before.${field}=${String(badValue)} to fail`)
      assert.ok(beforeResult.failures.some(msg => msg.includes(`before.${field}`)))

      const afterResult = gradeTrim(validPair({}, { [field]: badValue }))
      assert.equal(afterResult.pass, false, `expected after.${field}=${String(badValue)} to fail`)
      assert.ok(afterResult.failures.some(msg => msg.includes(`after.${field}`)))
    }
  }
})

test('rejects negative revisions and non-+1 revision transitions', () => {
  const negative = gradeTrim(validPair({ revision: -1 }, { revision: 0 }))
  assert.equal(negative.pass, false)
  assert.ok(negative.failures.some(msg => msg.includes('before.revision')))

  for (const [beforeRev, afterRev] of [
    [3, 3],
    [3, 5],
    [3, 2],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
  ]) {
    const result = gradeTrim(validPair({ revision: beforeRev }, { revision: afterRev }))
    assert.equal(result.pass, false, `expected revision ${beforeRev} -> ${afterRev} to fail`)
    assert.ok(result.failures.some(msg => msg.includes('revision')))
  }
})

test('enforces total=360 on both before and after snapshots', () => {
  const badBefore = gradeTrim(validPair({ total: 359 }))
  assert.equal(badBefore.pass, false)
  assert.ok(badBefore.failures.some(msg => msg.includes('before.total')))

  const badAfter = gradeTrim(validPair({}, { total: 366 }))
  assert.equal(badAfter.pass, false)
  assert.ok(badAfter.failures.some(msg => msg.includes('after.total')))
})

test('enforces split=180 before and split=186 after', () => {
  const wrongBefore = gradeTrim(validPair({ split: 174, firstEnd: 174, secondStart: 174 }))
  assert.equal(wrongBefore.pass, false)
  assert.ok(wrongBefore.failures.some(msg => msg.includes('before.split')))

  const noOpTrim = gradeTrim(validPair({}, { split: 180, firstEnd: 180, secondStart: 180 }))
  assert.equal(noOpTrim.pass, false)
  assert.ok(noOpTrim.failures.some(msg => msg.includes('after.split')))

  const doubleTrim = gradeTrim(validPair({}, { split: 192, firstEnd: 192, secondStart: 192 }))
  assert.equal(doubleTrim.pass, false)
  assert.ok(doubleTrim.failures.some(msg => msg.includes('after.split')))
})

test('enforces half-open boundary firstEnd === secondStart === split', () => {
  const cases = [
    ['before gap', validPair({ firstEnd: 179, secondStart: 180 })],
    ['before overlap', validPair({ firstEnd: 181, secondStart: 180 })],
    ['before shifted seam', validPair({ firstEnd: 182, secondStart: 182 })],
    ['after gap', validPair({}, { firstEnd: 185, secondStart: 186 })],
    ['after overlap', validPair({}, { firstEnd: 186, secondStart: 180 })],
    ['after shifted seam', validPair({}, { firstEnd: 180, secondStart: 180 })],
    ['after non-integer split with seam mismatch', validPair({}, { split: NaN, firstEnd: 185, secondStart: 186 })]
  ]

  for (const [name, input] of cases) {
    const result = gradeTrim(input)
    assert.equal(result.pass, false, `expected ${name} to fail`)
    assert.ok(result.failures.some(msg => msg.includes('half-open boundary')))
  }
})

test('enforces non-empty unchanged lockedDigest', () => {
  for (const badDigest of ['', '   ', '\t\n', null, undefined, 123, {}]) {
    const badBefore = gradeTrim(validPair({ lockedDigest: badDigest }))
    assert.equal(badBefore.pass, false)
    assert.ok(badBefore.failures.some(msg => msg.includes('before.lockedDigest')))

    const badAfter = gradeTrim(validPair({}, { lockedDigest: badDigest }))
    assert.equal(badAfter.pass, false)
    assert.ok(badAfter.failures.some(msg => msg.includes('after.lockedDigest')))
  }

  const changed = gradeTrim(validPair({}, { lockedDigest: 'sha256:synthetic-locked-track-0002' }))
  assert.equal(changed.pass, false)
  assert.ok(changed.failures.some(msg => msg.includes('lockedDigest must remain unchanged')))

  const trailingSpace = gradeTrim(validPair({}, { lockedDigest: LOCKED_DIGEST + ' ' }))
  assert.equal(trailingSpace.pass, false)
  assert.ok(trailingSpace.failures.some(msg => msg.includes('lockedDigest must remain unchanged')))
})

test('accumulates multiple failures as strings without mutating input', () => {
  const input = validPair(
    { total: 300, lockedDigest: 'sha256:before' },
    { revision: 5, split: 185, firstEnd: 184, secondStart: 186, lockedDigest: 'sha256:after' }
  )
  const snapshotCopy = structuredClone(input)
  const result = gradeTrim(input)

  assert.equal(result.pass, false)
  assert.ok(result.failures.length >= 5)
  for (const failure of result.failures) {
    assert.equal(typeof failure, 'string')
    assert.ok(failure.length > 0)
  }
  assert.deepEqual(input, snapshotCopy)
})
