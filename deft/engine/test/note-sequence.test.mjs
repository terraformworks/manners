import test from 'node:test'
import assert from 'node:assert/strict'
import { selectSequence } from '../mac/note-sequence.mjs'

const choices = [
  { line: 4, invoice: 'LS-101', amount: 786 },
  { line: 3, invoice: 'VJ-310', amount: 998 }
]
const instructions = ['Select the largest DUE invoice', 'Select the largest PAID invoice']
const page = {
  width: 656, height: 422, content: 'same-lines',
  lines: [[31,73,235,81],[30,99,235,107],[30,125,235,133],[30,151,235,159],[30,177,235,185]]
}

function fixture() {
  const captures = [], drags = [], graded = []
  let calls = 0
  const io = {
    guard() {},
    async capture() {
      const n = captures.push(true)
      return { snapshot: 'frame-' + n, image: 'picture-' + n,
        frame: { x: 242, y: 106, width: 656, height: 422 } }
    },
    async locate(image, prepare) { return { ...page, crop: prepare ? 'rows.png' : undefined } },
    async choose(crop, requested) {
      calls++
      assert.equal(crop, 'rows.png')
      assert.deepEqual(requested, instructions)
      return choices
    },
    async drag(action) { drags.push(action); return 4 },
    async inspectChange() { return [choices[drags.length - 1].line] },
    async grade(choice, selected, index) {
      graded.push(index)
      return choice.invoice === choices[index].invoice &&
        selected.length === 1 && selected[0] === choice.line
    }
  }
  return { io, captures, drags, graded, get calls() { return calls } }
}

test('one model call supplies two ordered selections with fresh frames and separate proof', async () => {
  const f = fixture()
  const result = await selectSequence(f.io, [], instructions)
  assert.equal(result.passed, true)
  assert.equal(f.calls, 1)
  assert.equal(f.drags.length, 2)
  assert.deepEqual(f.graded, [0, 1])
  assert.notEqual(f.drags[0].snapshot, f.drags[1].snapshot)
  assert.equal(f.captures.length, 5)
  assert.equal(result.steps.length, 2)
})

test('reject a malformed later choice before any drag', async () => {
  for (const packet of [
    [choices[0], { ...choices[1], extra: true }],
    [choices[0], { ...choices[1], amount: true }],
    [choices[0], { ...choices[1], line: '3' }],
    [choices[0], { ...choices[1], line: 6 }],
    [choices[0], { ...choices[1], invoice: '' }],
    [choices[0], ,],
    choices.slice(0, 1),
    [...choices, ...choices, choices[0]]
  ]) {
    const f = fixture()
    f.io.choose = async () => packet
    await assert.rejects(selectSequence(f.io, [], instructions), /invalid/)
    assert.equal(f.drags.length, 0)
  }
})

test('stop after the first selection if the next viewport, content, or frame is stale', async () => {
  for (const fault of ['viewport', 'content', 'snapshot']) {
    const f = fixture()
    const capture = f.io.capture
    f.io.capture = async () => {
      const frame = await capture()
      if (f.captures.length === 4) {
        if (fault === 'viewport') frame.frame.x++
        if (fault === 'snapshot') frame.snapshot = 'frame-2'
      }
      return frame
    }
    const locate = f.io.locate
    f.io.locate = async (image, prepare) => {
      const layout = await locate(image, prepare)
      return fault === 'content' && image === 'picture-4' ? {...layout, content:'swapped-same-width-rows'} : layout
    }
    await assert.rejects(selectSequence(f.io, [], instructions), /stale/)
    assert.equal(f.drags.length, 1)
    assert.deepEqual(f.graded, [0])
  }
})

test('a failed selection stops the remaining plan without a retry', async () => {
  for (const fault of ['events', 'grade']) {
    const f = fixture()
    if (fault === 'events') f.io.drag = async action => { f.drags.push(action); return 3 }
    if (fault === 'grade') f.io.grade = async () => 'true'
    const result = await selectSequence(f.io, [], instructions)
    assert.equal(result.passed, false)
    assert.equal(result.steps.length, 1)
    assert.equal(f.drags.length, 1)
  }
})

test('lost authority during planning or grading stops all subsequent input', async () => {
  for (const stage of ['choose', 'grade']) {
    const f = fixture()
    let cancelled = false
    f.io.guard = () => { if (cancelled) throw Error('cancelled') }
    const operation = f.io[stage]
    f.io[stage] = async (...args) => {
      const result = await operation(...args)
      cancelled = true
      return result
    }
    await assert.rejects(selectSequence(f.io, [], instructions), /cancelled/)
    assert.equal(f.drags.length, stage === 'choose' ? 0 : 1)
  }
})

test('a content change during the first drag stops before grading or the next selection', async () => {
  const f = fixture()
  const locate = f.io.locate
  let inspected = 0
  f.io.locate = async (image, prepare) => {
    const layout = await locate(image, prepare)
    return image === 'picture-3' ? { ...layout, content: 'changed-unsaved-row' } : layout
  }
  const inspect = f.io.inspectChange
  f.io.inspectChange = async (...args) => {
    inspected++
    return inspect(...args)
  }
  await assert.rejects(selectSequence(f.io, [], instructions), /stale/)
  assert.equal(f.drags.length, 1)
  assert.equal(inspected, 0)
  assert.deepEqual(f.graded, [])
})
