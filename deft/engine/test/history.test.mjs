import test from 'node:test'
import assert from 'node:assert/strict'
import { CutHistory } from '../browser/history.mjs'

test('records ±6 edits at bounds and advances undo/redo only on exact commit', () => {
  const h = new CutHistory()
  assert.equal(h.peek('undo', 180), null)
  assert.equal(h.peek('redo', 180), null)

  h.record(120, 126)
  h.record(126, 132)
  assert.equal(h.peek('undo', 132), 126)
  assert.equal(h.commit('undo', 132, 120), false)
  assert.equal(h.commit('undo', 132, 126), true)
  assert.equal(h.commit('undo', 132, 126), false)
  assert.equal(h.peek('undo', 126), 120)
  assert.equal(h.peek('redo', 126), 132)

  assert.equal(h.commit('undo', 126, 120), true)
  assert.equal(h.peek('undo', 120), null)
  assert.equal(h.peek('redo', 120), 126)
  assert.equal(h.commit('redo', 120, 126), true)
  assert.equal(h.commit('redo', 126, 132), true)
  assert.equal(h.peek('redo', 132), null)

  const hi = new CutHistory()
  hi.record(240, 234)
  assert.equal(hi.peek('undo', 234), 240)
  assert.equal(hi.commit('undo', 234, 240), true)
  assert.equal(hi.peek('redo', 240), 234)
})

test('clears redo on new edit and resets all history', () => {
  const h = new CutHistory()
  h.record(180, 186)
  h.record(186, 192)
  assert.equal(h.commit('undo', 192, 186), true)
  assert.equal(h.peek('redo', 186), 192)

  h.record(186, 180)
  assert.equal(h.peek('redo', 180), null)
  assert.equal(h.peek('redo', 186), null)
  assert.equal(h.commit('redo', 186, 192), false)
  assert.equal(h.peek('undo', 180), 186)

  h.reset()
  assert.equal(h.peek('undo', 180), null)
  assert.equal(h.commit('undo', 180, 186), false)
})

test('withholds stale undo/redo on current drift or invalid peek/commit args', () => {
  const h = new CutHistory()
  h.record(180, 186)
  h.record(186, 192)
  assert.equal(h.commit('undo', 192, 186), true)

  assert.equal(h.peek('undo', 180), null)
  assert.equal(h.peek('redo', 180), null)
  assert.equal(h.commit('undo', 180, 186), false)
  assert.equal(h.commit('redo', 180, 192), false)
  assert.equal(h.peek('bad', 186), null)
  assert.equal(h.peek('undo', 186.5), null)
  assert.equal(h.peek('undo', '186'), null)
  assert.equal(h.commit('undo', 186, '180'), false)
  assert.equal(h.commit('undo', 186, null), false)

  // State stays intact when drifted or rejected calls fail.
  assert.equal(h.peek('undo', 186), 180)
  assert.equal(h.peek('redo', 186), 192)

  // A new edit from a drifted position drops unreachable prior entries.
  h.record(150, 156)
  assert.equal(h.commit('undo', 156, 150), true)
  assert.equal(h.peek('undo', 150), null)
  assert.equal(h.peek('undo', 186), null)
})

test('caps history at 50 entries and rejects invalid record args without mutation', () => {
  const h = new CutHistory()
  let cur = 180
  for (let i = 0; i < 55; i++) {
    const next = i % 2 === 0 ? 186 : 180
    h.record(cur, next)
    cur = next
  }
  for (let n = 0; n < 50; n++) {
    const dest = h.peek('undo', cur)
    assert.equal(dest, cur === 186 ? 180 : 186)
    assert.equal(h.commit('undo', cur, dest), true)
    cur = dest
  }
  assert.equal(h.peek('undo', cur), null)
  for (let n = 0; n < 50; n++) {
    const dest = h.peek('redo', cur)
    assert.equal(dest, cur === 186 ? 180 : 186)
    assert.equal(h.commit('redo', cur, dest), true)
    cur = dest
  }
  assert.equal(h.peek('redo', cur), null)

  assert.equal(h.commit('undo', 186, 180), true)
  for (const [a, b] of [
    [114, 120], [120, 114], [240, 246], [246, 240],
    [180, 180], [180, 185], [180, 192], [180.5, 186.5], ['180', '186'], [null, 186]
  ]) {
    assert.throws(() => h.record(a, b), RangeError)
  }
  assert.equal(h.peek('undo', 180), 186)
  assert.equal(h.peek('redo', 180), 186)
})
