import test from 'node:test'
import assert from 'node:assert/strict'
import { rotatePage, runPreviewTurn, waitForSavedCopy } from '../mac/preview.mjs'
import { mkdtempSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../journal.mjs'
import { Lease } from '../lease.mjs'

const task = { name: 'CU-0718a9ecd6bf.pdf', pid: 424, generation: 3, window: 14 }
function sample(angle, id) {
  return {
    angle,
    view: {
      app: 'com.apple.Preview', title: task.name, snapshot: 'frame-' + id, window: 14,
      identity: { ...task, modal: false, truncated: false, capturedMs: 10 + id },
      elements: [{ role: 'AXButton', description: 'Rotate Left', enabled: true, supportsPress: true }]
    }
  }
}

function fixture(t, angles) {
  const lease = new Lease()
  const journal = new Journal(':memory:')
  t.after(() => journal.close())
  const actions = []
  let i = 0
  return {
    task, journal, lease, token: lease.acquire('preview'), actions,
    signal: AbortSignal.timeout(1500),
    async observe() { return sample(angles[i], i++) },
    async press(action) { actions.push(action) },
    async verifySaved() { return true }
  }
}

test('use the visible page angle and a fresh Preview button, then check the saved copy', async t => {
  const f = fixture(t, [90, 0])
  const result = await rotatePage(f)
  assert.equal(result.status, 'verified')
  assert.equal(f.actions.length, 1)
  assert.equal(f.actions[0].snapshot, 'frame-0')
  assert.deepEqual(f.actions[0].selector, {role:'AXButton', description:'Rotate Left'})
})

test('a previous success does not prove the current document', async t => {
  const f = fixture(t, [90, 0, 90])
  assert.equal((await rotatePage(f)).status, 'verified')
  assert.equal((await rotatePage(f)).status, 'held')
  assert.equal(f.actions.length, 1)
})

test('stop on changed focus, modal, stale picture, ambiguous or unavailable button', async t => {
  for (const mutate of [
    v => { v.app = 'other' },
    v => { v.title = 'old.pdf' },
    v => { v.window++ },
    v => { v.identity.pid++ },
    v => { v.identity.generation++ },
    v => { v.identity.modal = true },
    v => { v.identity.truncated = true },
    v => { v.snapshot = '' },
    v => { v.elements.push(v.elements[0]) },
    v => { v.elements[0].enabled = false },
    v => { v.elements[0].supportsPress = false },
    v => { v.elements[0].description = 'Rotate Right' }
  ]) {
    const f = fixture(t, [])
    const evidence = sample(90, 1)
    mutate(evidence.view)
    f.observe = async () => evidence
    assert.equal((await rotatePage(f)).status, 'held')
    assert.equal(f.actions.length, 0)
  }
})

test('use at most three presses based on the observed angle', async t => {
  for (const n of [0, 1, 2, 3]) {
    const f = fixture(t, Array.from({ length: n + 1 }, (_, i) => (n-i)*90))
    assert.equal((await rotatePage(f)).status, n ? 'verified' : 'already-upright')
    assert.equal(f.actions.length, n)
  }
})

test('missing proof, human input, no movement or lost reply never causes a second edit', async t => {
  for (const change of [
    f => { f.verifySaved = async () => false },
    f => { f.verifySaved = async () => { f.lease.fence(); return true } },
    f => { f.observe = async () => sample(90, 1) },
    f => { f.press = async a => { f.actions.push(a); throw Error('lost reply') } }
  ]) {
    const f = fixture(t, [90, 0])
    change(f)
    assert.equal((await rotatePage(f)).status, 'uncertain')
    assert.equal((await rotatePage(f)).status, 'uncertain')
    assert.equal(f.actions.length, 1)
  }
})

function workerFixture(t) {
  const f = fixture(t, [])
  const calls = [], frames = [90, 90, 90, 0, 0]
  let n = 0
  const broker = { async call(method, params) {
    calls.push(method)
    if (method === 'watch') return { generation: 3, revision: 1, frame: n }
    if (method === 'observe') {
      assert.equal(params.pixels, true)
      return { ...sample(0, n).view, image: 'crop-' + n++ }
    }
    if (method === 'act') f.actions.push(params)
  } }
  return {
    ...f, broker, calls, frames,
    async bearing(view) { return frames[Number(view.image.split('-')[1])] }
  }
}

test('subscribe before pressing through the worker and wait out an old frame without a retry', async t => {
  const f = workerFixture(t)
  const result = await runPreviewTurn(f)
  assert.equal(result.status, 'verified')
  assert.equal(f.actions.length, 1)
  assert.equal(f.actions[0].op, 'press')
  assert.equal(f.actions[0].snapshot, 'frame-1')
  assert.ok(f.calls.indexOf('watch') < f.calls.indexOf('act'))
  assert.ok(f.calls.indexOf('awaitChange') > f.calls.indexOf('act'))
  assert.equal(f.calls.filter(m => m === 'observe').length, 5)
})

test('do not press after a stale generation, focus change, missing pixels or revoked lease', async t => {
  for (const fault of ['generation','focus','pixels','takeover']) {
    const f = workerFixture(t)
    const call = f.broker.call
    f.broker.call = async (method, params) => {
      const row = await call(method, params)
      if (method === 'watch' && fault === 'generation') row.generation++
      if (method === 'watch' && fault === 'takeover') f.lease.fence()
      if (method === 'observe' && fault === 'pixels') delete row.image
      if (method === 'observe' && fault === 'focus' && row.snapshot === 'frame-1') row.window++
      return row
    }
    assert.notEqual((await runPreviewTurn(f)).status, 'verified')
    assert.equal(f.actions.length, 0)
  }
})

test('a window rename at save is not permission to finish against another document', async t => {
  const f = workerFixture(t)
  const read = f.broker.call
  f.broker.call = async (method, params) => {
    const row = await read(method, params)
    if (method === 'observe' && row.snapshot === 'frame-4') row.title = 'CU-555555555555.pdf'
    return row
  }
  assert.equal((await runPreviewTurn(f)).status, 'uncertain')
  assert.equal(f.actions.length, 1)
})

test('a duplicated image cannot confirm an edit even under a new snapshot ID', async t => {
  const f = workerFixture(t)
  const read = f.broker.call
  f.broker.call = async (method, params) => {
    const row = await read(method, params)
    if (method === 'observe' && row.snapshot === 'frame-4') row.image = 'crop-3'
    return row
  }
  assert.equal((await runPreviewTurn(f)).status, 'uncertain')
  assert.equal(f.actions.length, 1)
})

test('follow the actual English toolbar label and bind the exact observed document title', async t => {
  const f = workerFixture(t)
  const read = f.broker.call
  f.broker.call = async (method, params) => {
    const row = await read(method, params)
    if (method === 'observe') {
      row.title = task.name.slice(0, -4) + (f.actions.length ? ' — Edited' : '')
      row.elements[0].description = 'Rotate left'
    }
    return row
  }
  assert.equal((await runPreviewTurn(f)).status, 'verified')
  assert.equal(f.actions[0].window, task.name.slice(0, -4))
  assert.equal(f.actions[0].selector.description, 'Rotate left')
})

test('bind the single-page title and the Rotate radio button observed on macOS 27.2', async t => {
  const f = workerFixture(t)
  const read = f.broker.call
  f.broker.call = async (method, params) => {
    const row = await read(method, params)
    if (method === 'observe') {
      row.title = task.name + ' – 1 page' + (f.actions.length ? ' — Edited' : '')
      row.elements = [{role: 'AXRadioButton', description: 'Rotate', title: '', enabled: true, supportsPress: true}]
    }
    return row
  }
  assert.equal((await runPreviewTurn(f)).status, 'verified')
  assert.deepEqual(f.actions[0].selector, {role: 'AXRadioButton', description: 'Rotate'})
  assert.equal(f.actions[0].window, task.name + ' – 1 page')
})

test('a delayed atomic autosave verifies on the original press, without another action', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-save-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const f = workerFixture(t)
  const file = join(dir, task.name)
  writeFileSync(file, 'sideways')
  let checks = 0
  delete f.verifySaved
  f.savedCopy = {path: file, checkDisk() {
    if (++checks === 1) setImmediate(() => {
      writeFileSync(join(dir, 'tmp'), 'upright')
      renameSync(join(dir, 'tmp'), file)
    })
    return readFileSync(file, 'utf8') === 'upright'
  }}
  assert.equal((await runPreviewTurn(f)).status, 'verified')
  assert.equal(f.actions.length, 1)
  assert.ok(checks >= 2)
})

test('an interrupted wait leaves the existing edit uncertain', async t => {
  const f = workerFixture(t)
  const ac = new AbortController()
  f.signal = ac.signal
  f.verifySaved = () => waitForSavedCopy(join(tmpdir(), task.name), () => {
    setImmediate(() => ac.abort())
    return false
  }, ac.signal)
  assert.equal((await runPreviewTurn(f)).status, 'uncertain')
  assert.equal((await runPreviewTurn(f)).status, 'uncertain')
  assert.equal(f.actions.length, 1)
})
