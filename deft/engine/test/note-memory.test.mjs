import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecisionCache } from '../mac/note-memory.mjs'

const observation = () => ({
  image: new Uint8Array([137, 80, 78, 71, 1]),
  prompt: 'Select the largest DUE invoice.',
  context: { app: 'com.apple.TextEdit', version: '27.2' }
})
const choices = () => [{ line: 4, invoice: 'LS-101', amount: 786 }]

test('only an independently passed decision is reusable for identical pixels and instructions', () => {
  const cache = createDecisionCache()
  const input = observation()
  assert.equal(cache.lookup(input), null)
  assert.equal(cache.remember({ ...input, choices: choices(), passed: false }), false)
  assert.equal(cache.lookup(input), null)
  assert.equal(cache.remember({ ...input, choices: choices(), passed: true }), true)
  assert.deepEqual(cache.lookup(observation()), choices())
})

test('one changed pixel, prompt, app or version forces a miss', () => {
  const cache = createDecisionCache()
  cache.remember({ ...observation(), choices: choices(), passed: true })
  for (const alter of [
    value => { value.image[4]++ },
    value => { value.prompt += ' ' },
    value => { value.context.app = 'com.apple.Preview' },
    value => { value.context.version = '27.3' }
  ]) {
    const changed = observation()
    alter(changed)
    assert.equal(cache.lookup(changed), null)
  }
  const reordered = observation()
  reordered.context = { version: '27.2', app: 'com.apple.TextEdit' }
  assert.deepEqual(cache.lookup(reordered), choices())
})

test('inputs and returned decisions cannot mutate the stored entry', () => {
  const cache = createDecisionCache()
  const input = observation(), proposed = choices()
  cache.remember({ ...input, choices: proposed, passed: true })
  proposed[0].line = 1
  input.image[4]++
  input.context.version = '999'
  const first = cache.lookup(observation()), second = cache.lookup(observation())
  assert.notEqual(first, second)
  assert.notEqual(first[0], second[0])
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first[0]))
  assert.throws(() => { first[0].line = 2 }, TypeError)
  assert.deepEqual(cache.lookup(observation()), choices())
})

test('malformed records and forged pass values do not poison a verified decision', () => {
  const cache = createDecisionCache()
  const input = observation()
  cache.remember({ ...input, choices: choices(), passed: true })
  for (const value of [
    { ...input, choices: choices(), passed: 1 },
    { ...input, choices: choices(), passed: 'true' },
    { ...input, choices: choices(), passed: true, authority: true },
    { ...input, choices: [{ line: true, invoice: 'LS-101', amount: 786 }], passed: true },
    { ...input, choices: [{ line: 6, invoice: 'LS-101', amount: 786 }], passed: true },
    { ...input, choices: [{ line: 4, invoice: 'LS-101 ', amount: 786 }], passed: true },
    { ...input, choices: [{ line: 4, invoice: 'LS-101', amount: 0 }], passed: true },
    { ...input, choices: [{ line: 4, invoice: 'LS-101', amount: 786, point: [1, 2] }], passed: true },
    { ...input, choices: new Array(1), passed: true },
    { ...input, choices: [], passed: true },
    { ...input, context: { ...input.context, owner: 'other' }, choices: choices(), passed: true },
    { ...input, image: new Uint8Array(0), choices: choices(), passed: true }
  ]) assert.equal(cache.remember(value), false)
  assert.deepEqual(cache.lookup(input), choices())
  assert.equal(cache.lookup({ ...input, prompt: input.prompt + '\n' }), null)
  assert.equal(cache.lookup({ ...input, image: [137, 80, 78, 71, 1] }), null)
  assert.equal(cache.lookup(null), null)
})

test('bounded entries evict the oldest record and refresh an explicitly reverified record', () => {
  assert.throws(() => createDecisionCache({ maxEntries: 0 }), RangeError)
  assert.throws(() => createDecisionCache({ maxEntries: 1.5 }), RangeError)
  const cache = createDecisionCache({ maxEntries: 2 })
  const a = observation(), b = observation(), c = observation()
  b.image[4] = 2
  c.image[4] = 3
  for (const item of [a, b, a, c])
    assert.equal(cache.remember({ ...item, choices: choices(), passed: true }), true)
  assert.deepEqual(cache.lookup(a), choices())
  assert.equal(cache.lookup(b), null)
  assert.deepEqual(cache.lookup(c), choices())
})

test('one ordered group of choices is returned intact and detached', () => {
  const cache = createDecisionCache()
  const ordered = [...choices(), { line: 2, invoice: 'MC-202', amount: 522 }]
  assert.equal(cache.remember({ ...observation(), choices: ordered, passed: true }), true)
  assert.deepEqual(cache.lookup(observation()), ordered)
  assert.equal(cache.remember({ ...observation(), choices: new Array(5).fill(choices()[0]), passed: true }), false)
})

test('whitespace-only instructions or app versions never become reusable decisions', () => {
  const cache = createDecisionCache()
  for (const alter of [
    input => { input.prompt = '   ' },
    input => { input.context.version = '   ' }
  ]) {
    const input = observation()
    alter(input)
    assert.equal(cache.remember({ ...input, choices: choices(), passed: true }), false)
    assert.equal(cache.lookup(input), null)
  }
})
