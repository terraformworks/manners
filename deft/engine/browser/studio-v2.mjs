// Cutroom Studio v2. Track G, 14 Dec 2026.
// Text and guidance only propose. Edits happen on this in-memory practice timeline after an explicit
// control (Apply, the guided target, or a verified "you do the rest" handoff). The soundtrack is locked.
// createStudioV2Controller is pure and imports safely in Node; the DOM layer boots only in a browser.
import { createGuideSession, observeUserAction } from './guide.mjs'
import { buildAdjustableControls, clampSliderSplit, parseMultiIntent, FPS } from './multi-intent.mjs'

export const SURFACE = 'cutroom-studio-v2'
export const TOTAL = 360
export const INITIAL_SPLIT = 180
const LOCKED = Object.freeze(['soundtrack'])
const META = new Set(['guide-later', 'guide-earlier', 'takeover', 'guide-stop'])
const COMMITTING = new Set(['apply', 'undo', 'redo', 'reset'])

// Every clickable control. Labels feed guide.mjs, so only the two quick previews carry ±6 semantics.
export const CONTROLS = Object.freeze([
  ['play', 'Play'],
  ['brief-preview', 'Preview'],
  ['slider', 'Preview split'],
  ['preset-bold-earlier', 'Bold -30f'],
  ['preset-medium-earlier', 'Medium -15f'],
  ['preset-subtle-earlier', 'Subtle -6f'],
  ['preset-subtle-later', 'Subtle +6f'],
  ['preset-medium-later', 'Medium +15f'],
  ['preset-bold-later', 'Bold +30f'],
  ['preview-earlier', 'Preview −6 frames'],
  ['preview-later', 'Preview +6 frames'],
  ['apply', 'Apply'],
  ['undo', 'Undo'],
  ['redo', 'Redo'],
  ['reset', 'Reset'],
  ['delete-soundtrack', 'Delete soundtrack'],
  ['guide-later', 'Guide: Trim +6f'],
  ['guide-earlier', 'Guide: Trim -6f'],
  ['takeover', 'You do the rest'],
  ['guide-stop', 'Stop guide'],
].map(([id, label]) => Object.freeze({ id, label })))
const LABELS = new Map(CONTROLS.map(c => [c.id, c.label]))
const PRESET_IDS = new Map(CONTROLS.filter(c => c.id.startsWith('preset-')).map(c => [c.id, c.label]))

// Node layout: non-overlapping rects. The browser passes measured client rects instead.
const LAYOUT = new Map(CONTROLS.map((c, i) => [c.id, [20 + (i % 6) * 140, 400 + Math.floor(i / 6) * 48, 128, 36]]))

const REASONS = {
  'locked-track': 'Refused: the soundtrack is locked. Only the cut between Ridge and Afterglow can move.',
  ambiguous: 'No edit: try “hold Ridge 1 second longer” or “move cut to frame 210”.',
  'contradictory-direction': 'No edit: that brief asks for both earlier and later.',
  'out-of-bounds': 'No edit: that cut would leave the allowed range for this preview.',
  'exceeds-max-delta': 'No edit: moves are limited to 90 frames (3 s) at a time.',
  'non-exact-duration': 'No edit: that duration is not a whole number of frames at 30 fps.',
  'invalid-text': 'No edit: type a short plain-text brief.',
  'invalid-timeline': 'No edit: the timeline is not in a previewable state.',
  'zero-delta': 'No change: the cut is already there.',
}

const seconds = frames => (frames / FPS).toFixed(2).replace(/\.?0+$/, '') + ' s'
const summary = (from, to) => {
  const delta = to - from
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)} f (${seconds(Math.abs(delta))} ${delta > 0 ? 'later' : 'earlier'})`
}

export function createStudioV2Controller(initialTimeline = {}, { measure } = {}) {
  const total = initialTimeline.total ?? TOTAL
  const initialSplit = initialTimeline.split ?? INITIAL_SPLIT
  if (!buildAdjustableControls({ split: initialSplit, total, lockedTracks: [...LOCKED] }, initialSplit)) {
    throw new RangeError('Invalid initial timeline')
  }
  let split = initialSplit, revision = 0, frame = 0, playing = false
  let preview = null, banner = null, guide = null, review = null
  const undoStack = [], redoStack = [], listeners = new Set()

  const timeline = () => ({ split, total, lockedTracks: [...LOCKED] })
  const notify = () => { for (const fn of listeners) fn() }
  const say = (kind, text, extra = {}) => { banner = { kind, text, ...extra } }

  function setPreview(target, source, text) {
    if (clampSliderSplit(timeline(), target) === null) {
      preview = null
      say('refusal', REASONS['out-of-bounds'], { reason: 'out-of-bounds' })
      return false
    }
    if (target === split) {
      preview = null
      say('info', REASONS['zero-delta'], { reason: 'zero-delta' })
      return false
    }
    preview = { source, split: target, delta: target - split, summary: text ?? summary(split, target) }
    say('preview', `Preview only · ${split} → ${target} · ${preview.summary}`)
    return true
  }

  function commit(after, how) {
    const before = split
    undoStack.push({ before, after })
    redoStack.length = 0
    split = after
    revision += 1
    preview = null
    review = `${how} · ${before} → ${after}`
    say('review', review)
    return true
  }

  function move(from, to, kind) {
    const entry = from.pop()
    if (!entry) {
      say('info', `Nothing to ${kind}.`)
      return false
    }
    to.push(entry)
    split = kind === 'undo' ? entry.before : entry.after
    revision += 1
    preview = null
    review = `${kind === 'undo' ? 'Undone' : 'Redone'} · cut at frame ${split}`
    say('review', review)
    return true
  }

  function perform(id, arg) {
    switch (id) {
      case 'play': playing = !playing; return true
      case 'delete-soundtrack':
        say('refusal', 'Refused: the soundtrack is locked and protected.', { reason: 'protected' })
        return false
      case 'brief-preview': {
        const result = parseMultiIntent(arg, timeline())
        if (result.action === 'preview') setPreview(result.nextSplit, 'brief', result.unitSummary)
        else if (result.action === 'keep') { preview = null; say('info', 'No change: the brief keeps the cut where it is.', { reason: 'keep' }) }
        else { preview = null; say('refusal', REASONS[result.reason] ?? 'No edit.', { reason: result.reason }) }
        return result
      }
      case 'slider': return setPreview(arg, 'slider')
      case 'preview-later': return setPreview(split + 6, 'quick')
      case 'preview-earlier': return setPreview(split - 6, 'quick')
      case 'apply': {
        if (!preview || clampSliderSplit(timeline(), preview.split) === null) {
          preview = null
          say('refusal', 'Nothing to apply: preview a change first.', { reason: 'no-preview' })
          return false
        }
        return commit(preview.split, 'Applied')
      }
      case 'undo': return move(undoStack, redoStack, 'undo')
      case 'redo': return move(redoStack, undoStack, 'redo')
      case 'reset':
        if (split === initialSplit) { preview = null; say('info', 'Already at the original cut.'); return false }
        return commit(initialSplit, 'Reset')
      default:
        if (PRESET_IDS.has(id)) {
          const preset = controls()?.presets.find(p => p.label === PRESET_IDS.get(id))
          if (!preset) { say('refusal', REASONS['out-of-bounds'], { reason: 'out-of-bounds' }); return false }
          return setPreview(preset.split, 'preset')
        }
        throw new RangeError(`Unknown control ${id}`)
    }
  }

  function controls() {
    return buildAdjustableControls(timeline(), preview?.split ?? split)
  }

  function enabled(id) {
    if (id === 'apply') return preview !== null
    if (id === 'undo') return undoStack.length > 0
    if (id === 'redo') return redoStack.length > 0
    if (id === 'preview-later') return clampSliderSplit(timeline(), split + 6) !== null
    if (id === 'preview-earlier') return clampSliderSplit(timeline(), split - 6) !== null
    if (id === 'takeover' || id === 'guide-stop') return guide !== null
    if (PRESET_IDS.has(id)) return Boolean(controls()?.presets.some(p => p.label === PRESET_IDS.get(id)))
    return true
  }

  /** Live guide scene: one new frame per observation, generation = committed revision + 1. */
  function scene() {
    frame += 1
    return {
      generation: revision + 1, frame, surface: SURFACE,
      timeline: { split, total, fps: FPS, revision },
      controls: CONTROLS.map(({ id, label }) => {
        const measured = measure?.(id)
        const shown = (id === 'takeover' || id === 'guide-stop') ? guide !== null : true
        return {
          id, label, role: id === 'slider' ? 'slider' : 'button', surface: SURFACE,
          visible: shown && (measured?.visible ?? true), enabled: enabled(id),
          protected: id === 'delete-soundtrack',
          rect: measured?.rect ?? (shown ? [...LAYOUT.get(id)] : [0, 0, 0, 0]),
        }
      }),
    }
  }

  function settleGuide(result, before) {
    switch (result.status) {
      case 'guiding':
        guide = result
        say('guide', result.overlay.instruction, { hint: result.overlay.hint })
        break
      case 'recovering':
        guide = result
        say(result.refusedProtected ? 'refusal' : 'warning', result.overlay.warning,
          { hint: result.overlay.correctionHint, reason: result.refusedProtected ? 'protected' : 'wrong-control' })
        break
      case 'completed':
        guide = null
        review = `You completed the guided trim · ${before} → ${split}`
        say('review', review)
        break
      default:
        guide = null
        say('refusal', `Guidance stopped (${result.reason ?? 'cancelled'}). Nothing was changed by the guide.`,
          { reason: result.reason })
    }
    return result
  }

  function startGuide(kind) {
    guide = null
    review = null
    const session = createGuideSession(scene(), { kind })
    if (!session) {
      say('refusal', 'Guide unavailable: that trim cannot be shown on this timeline.', { reason: 'guide-unavailable' })
      return null
    }
    return settleGuide(session, split)
  }

  function takeover(phrase = 'you do the rest') {
    if (!guide) {
      say('refusal', 'Nothing to hand off: start a guide first.', { reason: 'no-guide' })
      return null
    }
    const live = scene()
    const state = guide
    const result = observeUserAction(state, live, { type: 'takeover', phrase })
    if (result.status !== 'handoff-execute') return settleGuide(result, split)
    const bound = result.boundTo
    const delta = result.action.verb === 'trim-later' ? 6 : result.action.verb === 'trim-earlier' ? -6 : null
    const target = delta === null ? null : split + delta
    if (bound.generation !== live.generation || bound.frame !== live.frame || bound.surface !== SURFACE ||
        bound.targetId !== state.targetId || result.action.targetId !== state.targetId ||
        target === null || clampSliderSplit(timeline(), target) === null) {
      guide = null
      say('refusal', 'Handoff refused: the live timeline no longer matches the guided step.', { reason: 'handoff-mismatch' })
      return result
    }
    guide = null
    commit(target, 'Agent completed via handoff')
    return result
  }

  /** Single entry point for every control. While guiding, only the highlighted target runs. */
  function click(id, arg) {
    if (!LABELS.has(id)) throw new RangeError(`Unknown control ${id}`)
    let out
    if (id === 'guide-later') out = startGuide('trim-later')
    else if (id === 'guide-earlier') out = startGuide('trim-earlier')
    else if (id === 'takeover') out = takeover(typeof arg === 'string' ? arg : undefined)
    else if (id === 'guide-stop') { guide = null; say('info', 'Guide stopped.'); out = null }
    else if (!guide) { review = null; out = perform(id, arg) }
    else if (id !== guide.targetId) {
      // Wrong control: feed the guide, never execute it.
      out = settleGuide(observeUserAction(guide, scene(), { type: 'click', controlId: id }), split)
    } else if (COMMITTING.has(id)) {
      const before = split
      const result = observeUserAction(guide, scene(), { type: 'click', controlId: id })
      if (result.status === 'completed') perform(id, arg)
      out = settleGuide(result, before)
    } else {
      const before = split
      perform(id, arg)
      out = settleGuide(observeUserAction(guide, scene(), { type: 'click', controlId: id }), before)
    }
    notify()
    return out
  }

  function getState() {
    return JSON.parse(JSON.stringify({
      split, total, fps: FPS, revision, generation: revision + 1, frame, playing, initialSplit,
      preview, banner, review, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0,
      controls: controls(),
      enabled: Object.fromEntries(CONTROLS.map(c => [c.id, enabled(c.id)])),
      guide: guide && {
        status: guide.status, step: guide.step, totalSteps: guide.totalSteps, targetId: guide.targetId,
        targetLabel: guide.targetLabel, goal: guide.goal.kind, wrongAttempts: guide.wrongAttempts,
        refusedProtected: guide.refusedProtected ?? false, overlay: guide.overlay,
      },
    }))
  }

  return {
    click, scene, getState,
    previewBrief: text => click('brief-preview', text),
    adjust: value => click('slider', value),
    preset: label => click([...PRESET_IDS].find(([, l]) => l === label)?.[0] ?? 'missing-preset'),
    apply: () => click('apply'), undo: () => click('undo'), redo: () => click('redo'), reset: () => click('reset'),
    startGuide: kind => click(kind === 'trim-earlier' ? 'guide-earlier' : 'guide-later'),
    takeover: phrase => click('takeover', phrase ?? 'you do the rest'),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

/**
 * Overlay geometry from a LIVE client rect [x, y, w, h] (SV-1): spotlight, arrow and ghost cursor always
 * follow where the target is now, after reflow, resize or scroll. Null hides the overlay.
 */
export function liveOverlayGeometry(rect) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return null
  const [x, y, w, h] = rect
  if (w <= 0 || h <= 0) return null
  const cx = x + w / 2, cy = y + h / 2
  return {
    spotlight: [x, y, w, h],
    arrow: { from: { x: Math.max(0, cx - 48), y: Math.max(0, cy - 48) }, to: { x: cx, y: cy } },
    ghostCursor: { x: cx, y: cy },
  }
}

// ---------------------------------------------------------------------------------------------
// Browser layer. Text only via textContent; SVG via createElementNS; no inline handlers.
const SVG = 'http://www.w3.org/2000/svg'

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  if (text !== undefined) node.textContent = text
  return node
}

function mountStudioV2(root) {
  const $ = id => document.getElementById(id)
  const byControl = id => root.querySelector(`[data-control="${id}"]`)
  const measure = id => {
    const node = byControl(id)
    if (!node) return { visible: false, rect: [0, 0, 0, 0] }
    const r = node.getBoundingClientRect()
    return { visible: !node.hidden && r.width > 0 && r.height > 0, rect: [r.left, r.top, r.width, r.height] }
  }
  const studio = createStudioV2Controller({}, { measure })
  const brief = $('v2-brief'), slider = $('v2-slider'), overlay = $('v2-overlay')

  function drawTimeline(s) {
    const width = 1000, x = f => 40 + (f / s.total) * (width - 80)
    const parts = [
      svg('rect', { x: x(0), y: 34, width: x(s.split) - x(0), height: 56, rx: 6, class: 'shot one' }),
      svg('rect', { x: x(s.split), y: 34, width: x(s.total) - x(s.split), height: 56, rx: 6, class: 'shot two' }),
      svg('text', { x: x(0) + 12, y: 66, class: 'shot-label' }, `Shot 1 · Ridge · 0–${s.split}`),
      svg('text', { x: x(s.split) + 12, y: 66, class: 'shot-label' }, `Shot 2 · Afterglow · ${s.split}–${s.total}`),
      svg('rect', { x: x(0), y: 102, width: x(s.total) - x(0), height: 30, rx: 5, class: 'bed' }),
      svg('text', { x: x(0) + 12, y: 122, class: 'bed-label' }, 'Soundtrack — Locked 🔒'),
    ]
    for (let f = 0; f <= s.total; f += 60) {
      parts.push(svg('line', { x1: x(f), x2: x(f), y1: 14, y2: 24, class: 'tick' }))
      parts.push(svg('text', { x: x(f), y: 11, class: 'tick-label' }, `${f / FPS}s`))
    }
    if (s.preview) {
      parts.push(svg('rect', { x: Math.min(x(s.split), x(s.preview.split)), y: 30,
        width: Math.abs(x(s.preview.split) - x(s.split)), height: 64, class: 'ghost-span' }))
      parts.push(svg('line', { x1: x(s.preview.split), x2: x(s.preview.split), y1: 26, y2: 140, class: 'ghost' }))
    }
    parts.push(svg('line', { x1: x(s.split), x2: x(s.split), y1: 26, y2: 140, class: 'cut' }))
    $('v2-timeline').replaceChildren(...parts)
    $('v2-frames').textContent = s.preview
      ? `Before: frame ${s.split} · After: frame ${s.preview.split}`
      : `Cut at frame ${s.split} (${seconds(s.split)})`
  }

  function drawOverlay(s) {
    overlay.setAttribute('viewBox', `0 0 ${innerWidth} ${innerHeight}`)
    if (!s.guide?.overlay) { overlay.replaceChildren(); return }
    // Re-measure the live target every draw; the session's rect was taken before the guide panel reflowed.
    const node = byControl(s.guide.targetId)
    const r = node && !node.hidden ? node.getBoundingClientRect() : null
    const o = r ? liveOverlayGeometry([r.left, r.top, r.width, r.height]) : null
    if (!o) { overlay.replaceChildren(); return }
    const [x, y, w, h] = o.spotlight
    const tone = s.guide.status === 'recovering' ? 'recover' : 'guide'
    overlay.replaceChildren(
      svg('rect', { x: x - 6, y: y - 6, width: w + 12, height: h + 12, rx: 10, class: `ring ${tone}` }),
      svg('line', { x1: o.arrow.from.x, y1: o.arrow.from.y, x2: o.arrow.to.x - 8, y2: o.arrow.to.y - 8, class: `arrow ${tone}` }),
      svg('circle', { cx: o.arrow.to.x - 8, cy: o.arrow.to.y - 8, r: 4, class: `arrow-head ${tone}` }),
      svg('path', { d: `M${o.ghostCursor.x} ${o.ghostCursor.y} l0 18 l5 -5 l4 9 l3 -1.5 l-4 -9 l7 0 z`, class: 'ghost-cursor' }),
    )
  }

  function render() {
    const s = studio.getState()
    drawTimeline(s)
    const c = s.controls
    if (c) {
      slider.min = String(c.minSplit)
      slider.max = String(c.maxSplit)
      slider.value = String(c.proposedSplit)
    }
    const value = Number(slider.value)
    $('v2-readout').textContent = `${value} f · ${seconds(value)}`
    for (const [id, on] of Object.entries(s.enabled)) {
      const node = byControl(id)
      if (node) node.disabled = !on
    }
    for (const id of ['takeover', 'guide-stop']) byControl(id).hidden = !s.guide
    const status = $('v2-banner')
    status.dataset.kind = s.banner?.kind ?? 'idle'
    status.textContent = s.banner?.text ?? 'Describe a change, drag the slider, or start a guide.'
    $('v2-hint').textContent = s.banner?.hint ?? ''
    $('v2-step').textContent = s.guide ? `Guide · step ${s.guide.step} of ${s.guide.totalSteps}` : ''
    requestAnimationFrame(() => drawOverlay(studio.getState()))
  }

  root.addEventListener('click', event => {
    const node = event.target.closest('[data-control]')
    if (!node || node.disabled || !event.isTrusted) return
    const id = node.dataset.control
    if (id === 'slider') return
    studio.click(id, id === 'brief-preview' ? brief.value : undefined)
  })
  slider.addEventListener('change', event => { if (event.isTrusted) studio.click('slider', Number(slider.value)) })
  // Synthetic events may not drive the readout or the brief (SV-2). CDP mouse input is trusted.
  slider.addEventListener('input', event => {
    if (!event.isTrusted) return
    $('v2-readout').textContent = `${slider.value} f · ${seconds(Number(slider.value))}`
  })
  brief.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.isTrusted) {
      event.preventDefault()
      studio.click('brief-preview', brief.value)
    }
  })
  for (const node of root.querySelectorAll('[data-example]')) {
    node.addEventListener('click', event => {
      if (!event.isTrusted) return
      brief.value = node.dataset.example
      brief.focus()
    })
  }
  const redrawOverlay = () => drawOverlay(studio.getState())
  addEventListener('resize', redrawOverlay)
  addEventListener('scroll', redrawOverlay, { passive: true, capture: true })
  studio.onChange(render)
  render()
  document.documentElement.dataset.ready = 'true'
  return studio
}

if (typeof document !== 'undefined' && document.getElementById('studio-v2')) {
  mountStudioV2(document.getElementById('studio-v2'))
}
