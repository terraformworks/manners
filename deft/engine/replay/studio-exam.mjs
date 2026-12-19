// CU examiner, 13 Dec 2026. Trusted input on the synthetic in-memory practice copy only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildHandoff, REQUESTS } from './studio-transfer.mjs'

// Trusted examiner expectations, separate from any browser text.
const HANDOFF_AFTER = { linger: 186, sooner: 174 }
const HANDOFF_KEYS = ['after', 'before', 'fps', 'generation', 'request', 'revision', 'total', 'version', 'waveformSha256']
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function inspectStudio() {
  const $ = id => document.getElementById(id)
  const shown = el => !!el && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0
  const track = $('video').getBoundingClientRect()
  const frame = x => Math.round(360 * (x - track.left) / track.width)
  const bar = $('preview'), box = bar.getBoundingClientRect()
  return {
    studio: shown($('studio')), input: $('brief-input')?.value,
    apply: shown($('brief-apply')) && !$('brief-apply').disabled,
    undo: shown($('brief-undo')) && !$('brief-undo').disabled,
    redo: shown($('brief-redo')) && !$('brief-redo').disabled,
    span: shown(bar) ? [frame(box.left), frame(box.right)] : null,
    stills: Array.from(document.querySelectorAll('#decision-frames canvas'), canvas => {
      if (!shown(canvas)) return null
      const [r, , b] = canvas.getContext('2d').getImageData(640, 80, 1, 1).data
      return { label: canvas.getAttribute('aria-label'), cool: b > r }
    }),
    request: shown($('decision-request')) ? $('decision-request').textContent : null,
    state: shown($('brief-status')) ? $('brief-status').dataset.state : null,
    hint: $('hint')?.textContent ?? '', status: $('brief-status')?.textContent ?? ''
  }
}

export async function runStudio({ out, url, call, read, paint, click, snapshot, capture,
  recording, linger, finishRecording, handoff, correct = false, canPublish }) {
  assert(handoff === undefined || Object.hasOwn(HANDOFF_AFTER, handoff), 'handoff must be linger, sooner or undefined')
  assert(typeof correct === 'boolean' && (!correct || handoff), 'correct requires a handoff case')
  const request = handoff && REQUESTS[handoff]
  if (handoff) assert(typeof request === 'string' && request.length > 0 && request.length <= 240, 'Unknown handoff request')
  const started = performance.now(), rows = [], captures = []
  const inspect = () => read('(' + inspectStudio.toString() + ')()')
  const wait = async (predicate, message) => {
    const deadline = performance.now() + 6000
    do {
      await paint()
      if (await predicate()) return
    } while (performance.now() < deadline)
    throw Error(message)
  }
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers })
    }
  }
  const typeBrief = async text => {
    await click('brief-input')
    await key('Home', 'Home', 36)
    await key('End', 'End', 35, 8)
    await key('Backspace', 'Backspace', 8)
    await call('Input.insertText', { text })
    assert.equal((await inspect()).input, text, 'CDP text input readback')
  }
  const picture = async name => {
    // Wait for annotation entrance animations without changing page state.
    await read(`Promise.all(Array.from(document.querySelector('[data-cu-annotation]')?.shadowRoot
      ?.querySelector('.cu-card')?.getAnimations() ?? [], a => a.finished)).then(()=>true)`)
    await capture(name)
    captures.push(name + '.png')
    await linger(1200)
  }
  let initial, last, failure, recordingStarted = false, held = false, handoffSha256 = null, handoffBytes = null
  const unchanged = async expected => assert.deepEqual(await snapshot(), expected, 'Unexpected automatic edit')
  const moved = async (before, cut) => {
    await paint()
    const after = await snapshot()
    assert.deepEqual(after, { ...before, split: cut, firstEnd: cut, secondStart: cut,
      rendered: cut, revision: before.revision + 1 }, 'Expected exactly one cut revision and unchanged waveform')
    return after
  }
  const preview = async (text, before, next) => {
    const start = performance.now()
    await typeBrief(text)
    await unchanged(before)
    await click('brief-preview')
    await wait(async () => (await inspect()).apply, 'Studio preview did not become applicable')
    const view = await inspect(), first = Math.min(before.split, next)
    assert.deepEqual(view.span, [first, Math.max(before.split, next)], 'Preview range')
    assert.deepEqual(view.stills, [before.split, next].map(cut => ({
      label: (first < cut ? 'Ridge' : 'Afterglow') + ' at frame ' + first, cool: first < cut
    })), 'Visible current/proposed frames')
    await unchanged(before)
    return performance.now() - start
  }
  // Typed brief -> visible preview -> explicit trusted Apply -> verified final state -> handoff.json.
  async function transfer() {
    const before = last, next = HANDOFF_AFTER[handoff]
    const previewMs = await preview(request, before, next)
    await picture('handoff-preview')
    await unchanged(before)
    if (correct) {
      await click('earlier')
      last = await moved(before, 174)
      const cleared = await inspect()
      assert(!cleared.apply && cleared.span === null && cleared.stills.length === 0, 'Manual change must cancel preview')
      await picture('handoff-held')
      await unchanged(last)
      held = true
      rows.push({ id: 'handoff-' + handoff, held: true, previewMs, before: before.split, manual: last.split })
      return
    }
    // Re-read the visible preview immediately before the trusted click.
    const view = await inspect()
    assert(view.apply && view.input === request && view.request === request, 'Preview must show the exact request')
    const shown = { request: view.request, span: view.span, stills: view.stills, apply: view.apply }
    await unchanged(before)
    const applyStart = performance.now()
    await click('brief-apply')
    const after = await moved(before, next)
    const applyMs = performance.now() - applyStart
    // A manual trim can land on exactly the requested frame. Only a verified
    // studio Apply produces the review state and one undoable change.
    async function applied(){
      const live=await inspect()
      assert(!live.apply && live.input===request && live.request===null && live.span===null &&
        live.stills.length===0 && live.state==='applied' && live.undo && !live.redo &&
        live.status==='Applied · '+before.split+' → '+next, 'Studio handoff invalidated')
    }
    await applied()
    await picture('handoff-applied')
    await unchanged(after)
    last = after
    if (recordingStarted) {
      recordingStarted = false
      await finishRecording()
    }
    const final = await snapshot()
    await applied()
    assert.deepEqual(final, after, 'Final state changed after Apply')
    assert.equal(final.revision, before.revision + 1, 'Exactly one effect')
    assert.equal(final.lockedDigest, before.lockedDigest, 'Waveform changed')
    const record = buildHandoff({ before, preview: shown, after: final, request })
    assert(record, 'Handoff was refused')
    assert.deepEqual(Object.keys(record).toSorted(), HANDOFF_KEYS)
    assert.deepEqual({ ...record }, { version: 1, generation: before.generation, revision: 1, before: 180, after: next,
      fps: 30, total: 360, request, waveformSha256: before.lockedDigest }, 'Handoff contents')
    assert.match(record.generation, UUID4)
    assert.match(record.waveformSha256, /^[0-9a-f]{64}$/)
    assert.equal(final.generation, before.generation)
    assert.equal(final.total, 360)
    handoffBytes = Buffer.from(JSON.stringify(record) + '\n', 'utf8')
    assert(handoffBytes.length <= 2048, 'handoff.json too large')
    assert(canPublish?.()===true, 'Studio handoff invalidated before publication')
    writeFileSync(join(out, 'handoff.json'), handoffBytes, { flag: 'wx', mode: 0o600 })
    handoffSha256 = createHash('sha256').update(handoffBytes).digest('hex')
    rows.push({ id: 'handoff-' + handoff, before: before.split, after: next, previewMs, applyMs })
  }
  try {
    await call('Page.navigate', { url })
    await wait(async () => await read("document.documentElement?.dataset.ready==='true'") &&
      (await inspect()).studio, 'Studio not ready')
    initial = last = await snapshot()
    assert.equal(initial.split, 180)
    assert.equal(initial.locked, false)
    assert(!(await inspect()).apply, 'Apply must require a preview')
    if (recording) {
      await call('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 })
      recordingStarted = true
    }
    await picture('studio-initial')
    if (handoff) await transfer()
    else {
      for (const [id, text, next] of [
        ['later', 'Move the cut 6 frames later', 186],
        ['earlier', 'Start the second shot 0.2 seconds earlier', 180]
      ]) {
        const before = last
        const previewMs = await preview(text, before, next)
        await picture('studio-' + id + '-preview')
        await unchanged(before)
        const applyStart = performance.now()
        await click('brief-apply')
        last = await moved(before, next)
        const applyMs = performance.now() - applyStart
        assert(!(await inspect()).apply, 'Applied preview must be consumed')
        await picture('studio-' + id + '-applied')
        await unchanged(last)
        assert((await inspect()).undo, 'Undo unavailable')
        const undoStart = performance.now()
        await click('brief-undo')
        last = await moved(last, before.split)
        const undoMs = performance.now() - undoStart
        await picture('studio-' + id + '-undo')
        assert((await inspect()).redo, 'Redo unavailable')
        const redoStart = performance.now()
        await click('brief-redo')
        last = await moved(last, next)
        const redoMs = performance.now() - redoStart
        await picture('studio-' + id + '-redo')
        await unchanged(last)
        rows.push({ id, text, before: before.split, after: next, previewMs, applyMs, undoMs, redoMs })
      }
      const holdStart = performance.now()
      await typeBrief('Improve the timing')
      await click('brief-preview')
      await paint()
      const held = await inspect()
      assert(!held.apply && held.span === null && held.stills.length === 0 &&
        held.status.includes('No edit'), 'Ambiguous brief must hold')
      await unchanged(last)
      rows.push({ id: 'hold', elapsedMs: performance.now() - holdStart, unchanged: true })
      await picture('studio-hold')
      await unchanged(last)
      // Changed wording must dismiss the proposal before the next submission.
      await preview('Move the cut 6 frames later', last, 186)
      await typeBrief('Wait')
      const replaced = await inspect()
      assert(!replaced.apply && !replaced.span && !replaced.stills.length)
      await unchanged(last)
      rows.push({ id: 'reworded', refused: true })
      const staleStart = performance.now()
      await preview('Move the cut 6 frames later', last, 186)
      await click('earlier')
      last = await moved(last, 174)
      const cleared = await inspect()
      assert(!cleared.apply && cleared.span === null && cleared.stills.length === 0, 'Manual change must cancel preview')
      await picture('studio-stale-refused')
      await unchanged(last)
      await click('later')
      last = await moved(last, 180)
      assert(!(await inspect()).apply && (await inspect()).span === null, 'Restoring cut must not revive stale Apply')
      rows.push({ id: 'stale', elapsedMs: performance.now() - staleStart, refused: true })
    }
  } catch (error) { failure = error; }
  finally {
    if (recordingStarted) {
      try { await finishRecording() } catch (error) { failure ??= error }
    }
  }
  const result = { fixture: 'Cutroom studio', pass: !failure, recording: !!recording,
    practiceOnly: true, elapsedMs: performance.now() - started, initial, final: last, rows, captures,
    failures: failure ? [String(failure.message ?? failure)] : [],
    ...(handoff ? { handoff, correct, held, handoffSha256: failure ? null : handoffSha256 } : {}) }
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
  if (failure) throw failure
  return result
}
