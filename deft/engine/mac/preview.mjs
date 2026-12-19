// CU lead, 16 Dec 2026. Apple Preview guide prvw11567. Single-page synthetic copies only.
// The seat owns the worker lease, event subscription, native permits and saved-file check.
import { createHash } from 'node:crypto'
import { watch } from 'node:fs'
import { dirname, basename } from 'node:path'

const app = 'com.apple.Preview'
const angles = [0, 90, 180, 270]
const positive = n => Number.isSafeInteger(n) && n > 0

// The mini saved 15.1 s after the press. Watch the directory because Preview
// may replace the file. Only synchronous independent readback can prove a save.
export function waitForSavedCopy(file, checkDisk, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(file), (event, name) => {
      if (!name || name === basename(file)) check(false)
    })
    const deadline = setTimeout(() => check(true), 20_000)
    const abort = () => finish(false, signal.reason)
    let done = false
    function finish(ok, error) {
      if (done) return
      done = true
      clearTimeout(deadline)
      watcher.close()
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(ok)
    }
    function check(last) {
      if (done) return
      try {
        if (checkDisk() === true) finish(true)
        else if (last) finish(false)
      } catch (error) {
        finish(false, error)
      }
    }
    watcher.once('error', error => finish(false, error))
    signal.addEventListener('abort', abort, { once: true })
    check(false)
  })
}

export function matchesPreviewTitle(value, name, edited = false) {
  if (typeof value !== 'string') return false
  const title = (edited ? value.replace(/ — Edited$/, '') : value).replace(/ – 1 page$/, '')
  return title === name || title === name.slice(0, -4)
}

function matches(view, task, edited = false) {
  const id = view?.identity
  return view?.app === app && id?.pid === task.pid &&
    id.generation === task.generation && view.window === task.window && id.window === task.window &&
    id.truncated === false && id.modal === false && matchesPreviewTitle(view.title, task.name, edited) &&
    typeof view.snapshot === 'string' && view.snapshot.length > 0
}

function rotateControl(view) {
  const isLeft = v => v === 'Rotate Left' || v === 'Rotate left'
  const buttons = view.elements.filter(e =>
    (e.role === 'AXButton' && (isLeft(e.description) || isLeft(e.title))) ||
    (e.role === 'AXRadioButton' && e.description === 'Rotate' && e.title === ''))
  if (buttons.length !== 1 || buttons[0].enabled !== true || buttons[0].supportsPress !== true) return null
  const button = buttons[0]
  const label = isLeft(button.title) ? 'title' : 'description'
  return { app, op: 'press', window: view.title, snapshot: view.snapshot,
    selector: { role: button.role, [label]: button[label] } }
}

// The caller is a worker task, with an armed, Preview-only EffectBroker and a
// fresh synthetic copy. This adapter has no way to arm a helper or open a file.
export async function runPreviewTurn({ broker, bearing, savedCopy, ...job }) {
  if (savedCopy) {
    if (basename(savedCopy.path) !== job.task.name || typeof savedCopy.checkDisk !== 'function')
      throw Error('wrong Preview output')
    job.verifySaved = () => waitForSavedCopy(savedCopy.path, () => {
      guard()
      return savedCopy.checkDisk()
    }, job.signal)
  }
  let stamp
  let previousAngle
  const images = new Set()
  let captured = -Infinity
  function guard() {
    job.signal.throwIfAborted()
    if (!job.lease.valid(job.token)) throw Error('lease lost')
  }
  async function read() {
    guard()
    const view = await broker.call('observe', { pixels: true })
    if (!matches(view, job.task, stamp !== undefined) || typeof view.image !== 'string' || !view.image ||
        images.has(view.image) || !Number.isFinite(view.identity.capturedMs) ||
        view.identity.capturedMs <= captured) throw Error('missing or stale Preview frame')
    images.add(view.image)
    captured = view.identity.capturedMs
    guard()
    const angle = await bearing(view)
    guard()
    return { view, angle }
  }
  async function observe({ expectedAngle } = {}) {
    const deadline = performance.now() + 4000
    let candidate
    for (let i = 0; i < 24 && performance.now() < deadline; i++) {
      if (expectedAngle !== undefined) {
        guard()
        await broker.call('awaitChange', { ...stamp, timeoutMs: 220 })
        guard()
        stamp = await broker.call('watch')
      }
      const frame = await read()
      if (expectedAngle !== undefined && frame.angle === previousAngle && !candidate) continue
      if (!angles.includes(frame.angle) || (expectedAngle !== undefined && frame.angle !== expectedAngle))
        throw Error('unrecognized or unexpected orientation')
      if (candidate) {
        if (candidate.angle !== frame.angle || candidate.view.snapshot === frame.view.snapshot)
          throw Error('unstable Preview observation')
        previousAngle = frame.angle
        return frame
      }
      candidate = frame
    }
    throw Error('Preview did not settle')
  }
  async function press(action) {
    guard()
    stamp = await broker.call('watch')
    guard()
    if (stamp.generation !== job.task.generation) throw Error('worker generation changed')
    await broker.call('act', action)
  }
  return rotatePage({ ...job, observe, press })
}

// A half-finished rotation is an uncertain edit. Never restart from the old view.
export async function rotatePage({ task, lease, token, journal, observe, press, verifySaved, signal }) {
  if (!/^CU-[a-f0-9]{12}\.pdf$/.test(task.name) ||
      ![task.pid, task.window, task.generation].every(positive)) throw Error('Invalid Preview target')
  const key = 'preview:' + task.name
  const digest = createHash('sha256').update(key + ':upright').digest('hex')
  const prior = journal.status(key, digest)
  if (prior === 'uncertain' || prior === 'conflict') return { status: prior, presses: 0, replay: true }
  const check = () => {
    signal.throwIfAborted()
    if (!lease.valid(token)) throw Error('lease lost')
  }
  let claimed = false
  let presses = 0
  try {
    check()
    let { angle, view } = await observe()
    const seen = new Set()
    while (true) {
      check()
      if (!matches(view, task, claimed) || !angles.includes(angle) || seen.has(view.snapshot))
        throw Error('unconfirmed page')
      seen.add(view.snapshot)
      if (angle === 0) break
      if (prior === 'verified') throw Error('saved orientation changed')
      const action = rotateControl(view)
      if (!action) throw Error('missing or ambiguous Rotate Left')
      if (!claimed) {
        if (journal.claim(key, digest) !== 'claimed') throw Error('already attempted')
        claimed = true
      }
      check()
      presses++
      await press(action, signal)
      check()
      const next = await observe({ expectedAngle: angle - 90, previous: view.snapshot })
      if (next.angle !== angle - 90) throw Error('unexpected rotation')
      angle = next.angle
      view = next.view
    }
    check()
    if (await verifySaved(view, signal) !== true) throw Error('missing saved proof')
    check()
    if (claimed) journal.verify(key, digest)
    return { status: claimed ? 'verified' : 'already-upright', presses }
  } catch (error) {
    return { status: claimed ? 'uncertain' : 'held', presses, reason: error.message }
  }
}
