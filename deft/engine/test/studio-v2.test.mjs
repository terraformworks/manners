import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createStudioV2Controller, CONTROLS, SURFACE, liveOverlayGeometry } from '../browser/studio-v2.mjs'

const html = readFileSync(new URL('../browser/studio-v2.html', import.meta.url), 'utf8')
const source = readFileSync(new URL('../browser/studio-v2.mjs', import.meta.url), 'utf8')
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test('imports in Node without a DOM and starts at frame 180 of 360', () => {
  assert.equal(typeof document, 'undefined')
  const s = createStudioV2Controller().getState()
  assert.equal(s.split, 180)
  assert.equal(s.total, 360)
  assert.equal(s.preview, null)
  assert.equal(s.guide, null)
  assert.equal(s.canUndo, false)
  assert.deepEqual([s.controls.minSplit, s.controls.maxSplit], [90, 270])
  assert.deepEqual(s.controls.presets.map(p => p.label),
    ['Bold -30f', 'Medium -15f', 'Subtle -6f', 'Subtle +6f', 'Medium +15f', 'Bold +30f'])
  assert.equal(s.enabled.apply, false)
  assert.doesNotThrow(() => JSON.stringify(s))
  assert.throws(() => createStudioV2Controller({ split: 2, total: 360 }), RangeError)
})

test('multi-intent briefs preview without editing', () => {
  const studio = createStudioV2Controller()
  for (const [text, next] of [
    ['hold Ridge 1 second longer', 210],
    ['bring Afterglow 15 frames earlier', 165],
    ['trim 400ms earlier', 168],
    ['move cut to frame 210', 210],
  ]) {
    const result = studio.previewBrief(text)
    assert.equal(result.action, 'preview', text)
    const s = studio.getState()
    assert.equal(s.preview.split, next, text)
    assert.equal(s.split, 180, 'preview never edits')
    assert.equal(s.revision, 0)
    assert.equal(s.banner.kind, 'preview')
    assert.match(s.banner.text, new RegExp(`180 → ${next}`))
  }
  assert.equal(studio.previewBrief('keep the cut unchanged').action, 'keep')
  assert.equal(studio.getState().preview, null)
  assert.equal(studio.getState().banner.reason, 'keep')
})

test('locked, ambiguous and out-of-range briefs show refusals and clear the preview', () => {
  const studio = createStudioV2Controller()
  for (const [text, reasons] of [
    ['mute the soundtrack', ['locked-track']],
    ['move the cut later and move the soundtrack', ['locked-track']],
    ['make it better', ['ambiguous']],
    ['move cut to frame 350', ['out-of-bounds', 'exceeds-max-delta']],
    ['trim 10ms earlier', ['non-exact-duration']],
  ]) {
    studio.adjust(200)
    assert.equal(studio.getState().preview.split, 200)
    assert.equal(studio.previewBrief(text).action, 'hold', text)
    const s = studio.getState()
    assert.equal(s.preview, null, text)
    assert.equal(s.banner.kind, 'refusal', text)
    assert.ok(reasons.includes(s.banner.reason), `${text}: ${s.banner.reason}`)
    assert.equal(s.split, 180)
  }
})

test('slider and presets are bounded and shown as frames and seconds', () => {
  const studio = createStudioV2Controller()
  assert.equal(studio.adjust(200), true)
  assert.equal(studio.getState().preview.split, 200)
  assert.equal(studio.getState().controls.proposedSplit, 200)
  for (const bad of [400, 89, 271, 200.5, '200', true]) {
    assert.equal(studio.adjust(bad), false, String(bad))
    assert.equal(studio.getState().preview, null)
    assert.equal(studio.getState().banner.reason, 'out-of-bounds')
  }
  assert.equal(studio.adjust(180), false)
  assert.equal(studio.getState().banner.reason, 'zero-delta')
  studio.preset('Medium +15f')
  assert.equal(studio.getState().preview.split, 195)
  studio.preset('Bold -30f')
  assert.equal(studio.getState().preview.split, 150)
  assert.throws(() => studio.preset('Huge +90f'), RangeError)
})

test('apply, undo, redo and reset keep a durable in-memory history', () => {
  const studio = createStudioV2Controller()
  assert.equal(studio.apply(), false)
  assert.equal(studio.getState().banner.reason, 'no-preview')
  studio.preset('Medium +15f')
  assert.equal(studio.apply(), true)
  let s = studio.getState()
  assert.deepEqual([s.split, s.revision, s.preview, s.canUndo, s.canRedo], [195, 1, null, true, false])
  assert.match(s.review, /Applied · 180 → 195/)
  // Bounds follow the live cut.
  assert.deepEqual([s.controls.minSplit, s.controls.maxSplit], [105, 285])
  studio.undo()
  s = studio.getState()
  assert.deepEqual([s.split, s.revision, s.canRedo], [180, 2, true])
  studio.redo()
  assert.equal(studio.getState().split, 195)
  studio.reset()
  s = studio.getState()
  assert.deepEqual([s.split, s.revision], [180, 4])
  assert.match(s.review, /Reset · 195 → 180/)
  studio.undo()
  assert.equal(studio.getState().split, 195)
  studio.reset()
  assert.equal(studio.reset(), false, 'reset at the original cut is a no-op')
})

test('guide: wrong clicks recover without executing, protected refusal, then "you do the rest" executes the bound trim', () => {
  const studio = createStudioV2Controller()
  const started = studio.startGuide('trim-later')
  assert.equal(started.status, 'guiding')
  let s = studio.getState()
  assert.deepEqual([s.guide.step, s.guide.targetId], [1, 'preview-later'])
  assert.deepEqual(s.guide.overlay.spotlight, studio.scene().controls.find(c => c.id === 'preview-later').rect)
  assert.ok(s.guide.overlay.arrow && s.guide.overlay.ghostCursor)
  assert.equal(s.enabled.takeover, true)

  const play = studio.click('play')
  assert.equal(play.status, 'recovering')
  s = studio.getState()
  assert.equal(s.playing, false, 'wrong click is not executed')
  assert.equal(s.split, 180)
  assert.equal(s.banner.kind, 'warning')
  assert.match(s.banner.text, /Not that control: "Play"/)
  assert.deepEqual(s.guide.overlay.spotlight, started.overlay.spotlight, 'spotlight re-pointed at the target')

  const del = studio.click('delete-soundtrack')
  assert.equal(del.status, 'recovering')
  assert.equal(del.refusedProtected, true)
  s = studio.getState()
  assert.equal(s.banner.kind, 'refusal')
  assert.match(s.banner.text, /protected control/)
  assert.equal(s.guide.wrongAttempts, 2)
  assert.equal(s.split, 180)

  for (const id of ['undo', 'reset', 'preset-bold-later', 'brief-preview']) {
    assert.equal(studio.click(id, 'move cut to frame 210').status, 'recovering', id)
    assert.equal(studio.getState().preview, null, `${id} must not preview while guiding`)
  }

  const step2 = studio.click('preview-later')
  assert.equal(step2.status, 'guiding')
  s = studio.getState()
  assert.deepEqual([s.guide.step, s.guide.targetId, s.preview.split, s.split], [2, 'apply', 186, 180])

  const handoff = studio.takeover()
  assert.equal(handoff.status, 'handoff-execute')
  assert.equal(handoff.boundTo.surface, SURFACE)
  assert.equal(handoff.boundTo.generation, 1)
  assert.equal(handoff.boundTo.targetId, 'apply')
  assert.equal(handoff.boundTo.frame, studio.getState().frame)
  s = studio.getState()
  assert.deepEqual([s.split, s.revision, s.guide, s.preview], [186, 1, null, null])
  assert.match(s.review, /Agent completed via handoff · 180 → 186/)
  assert.equal(s.banner.kind, 'review')
  studio.undo()
  assert.equal(studio.getState().split, 180)
})

test('guide: the user can finish both steps, and a step-1 handoff trims directly', () => {
  const studio = createStudioV2Controller()
  studio.startGuide('trim-earlier')
  assert.equal(studio.getState().guide.targetId, 'preview-earlier')
  assert.equal(studio.click('preview-earlier').status, 'guiding')
  assert.equal(studio.getState().guide.targetId, 'apply')
  const done = studio.click('apply')
  assert.equal(done.status, 'completed')
  let s = studio.getState()
  assert.deepEqual([s.split, s.guide], [174, null])
  assert.match(s.review, /You completed the guided trim · 180 → 174/)

  studio.startGuide('trim-later')
  assert.equal(studio.takeover('you do the rest').status, 'handoff-execute')
  s = studio.getState()
  assert.equal(s.split, 180)
  assert.match(s.review, /Agent completed via handoff · 174 → 180/)
})

test('guide: wrong Apply with a pending preview is not executed; bad handoffs refuse', () => {
  const studio = createStudioV2Controller()
  studio.adjust(200)
  studio.startGuide('trim-later')
  assert.equal(studio.getState().enabled.apply, true)
  assert.equal(studio.click('apply').status, 'recovering')
  assert.equal(studio.getState().split, 180, 'Apply is not the step-1 target')

  const cancelled = studio.takeover('please just do whatever')
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.reason, 'invalid-takeover')
  let s = studio.getState()
  assert.deepEqual([s.split, s.guide, s.banner.kind], [180, null, 'refusal'])

  assert.equal(studio.takeover(), null)
  assert.equal(studio.getState().banner.reason, 'no-guide')
  assert.throws(() => studio.click('not-a-control'), RangeError)
})

test('guide refuses a trim that would leave the timeline', () => {
  const edge = createStudioV2Controller({ split: 354, total: 360 })
  assert.equal(edge.getState().enabled['preview-later'], false)
  assert.equal(edge.startGuide('trim-later'), null)
  assert.equal(edge.getState().banner.reason, 'guide-unavailable')
})

test('scene controls are unique, non-overlapping, and only the quick previews carry ±6 semantics', () => {
  const scene = createStudioV2Controller().scene()
  assert.equal(scene.surface, SURFACE)
  assert.equal(new Set(scene.controls.map(c => c.id)).size, CONTROLS.length)
  const shown = scene.controls.filter(c => c.visible)
  for (const a of shown) for (const b of shown) {
    if (a === b) continue
    const [ax, ay, aw, ah] = a.rect, [bx, by, bw, bh] = b.rect
    assert.ok(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay, `${a.id} overlaps ${b.id}`)
  }
  assert.equal(scene.controls.find(c => c.id === 'delete-soundtrack').protected, true)
  assert.equal(scene.controls.find(c => c.id === 'takeover').visible, false)
})

test('page is CSP-clean: no inline scripts or handlers, every control exists, module script is external', () => {
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i)
  assert.doesNotMatch(html, /\son[a-z]+=/i)
  assert.match(html, /<script type="module" src="\/studio-v2\.mjs"><\/script>/)
  for (const { id, label } of CONTROLS) {
    if (id === 'slider') assert.match(html, /data-control="slider"/)
    else assert.match(html, new RegExp(`data-control="${id}"[^>]*>${escapeRe(label)}</button>`), id)
  }
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
  assert.match(source, /typeof document !== 'undefined'/)
})

// ---- Wave 19 regressions (cross-provider audit SV-1/SV-2, 14 Dec 2026) ----

test('SV-1: overlay geometry is derived from the live rect, and hidden or zero-size targets hide it', () => {
  // The guide snapshot rect is stale after the guide panel reflows; only the live rect counts.
  const live = liveOverlayGeometry([200, 380, 128, 36])
  assert.deepEqual(live, {
    spotlight: [200, 380, 128, 36],
    arrow: { from: { x: 216, y: 350 }, to: { x: 264, y: 398 } },
    ghostCursor: { x: 264, y: 398 },
  })
  assert.deepEqual(liveOverlayGeometry([10, 10, 20, 20]).arrow.from, { x: 0, y: 0 }, 'arrow start is clamped on screen')
  for (const bad of [[0, 0, 0, 36], [0, 0, 36, 0], [0, 0, -1, 5], [NaN, 0, 5, 5], [0, 0, 5], null, 'rect'])
    assert.equal(liveOverlayGeometry(bad), null, JSON.stringify(bad))

  const draw = source.slice(source.indexOf('function drawOverlay'), source.indexOf('function render'))
  assert.match(draw, /byControl\(s\.guide\.targetId\)/, 'drawOverlay re-measures the live target')
  assert.match(draw, /getBoundingClientRect\(\)/)
  assert.match(draw, /liveOverlayGeometry\(/)
  assert.doesNotMatch(draw, /s\.guide\??\.overlay\.(?:spotlight|arrow|ghostCursor)/, 'never draws the frozen snapshot')
  assert.match(source, /addEventListener\('resize', redrawOverlay\)/)
  assert.match(source, /addEventListener\('scroll', redrawOverlay, \{ passive: true, capture: true \}\)/)
})

test('SV-2: synthetic events cannot drive the slider readout or overwrite the brief', () => {
  assert.match(source, /slider\.addEventListener\('input', event => \{\s*if \(!event\.isTrusted\) return/)
  assert.match(source, /node\.addEventListener\('click', event => \{\s*if \(!event\.isTrusted\) return\s*brief\.value = node\.dataset\.example/)
  assert.match(source, /slider\.addEventListener\('change', event => \{ if \(event\.isTrusted\)/)
})
