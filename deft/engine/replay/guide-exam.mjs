// Offline exam & browser integration harness for Guide -> Take Over -> Execute and multi-intent sliders.
// Pure ESM built-ins only; imports ../browser/guide.mjs and ../browser/multi-intent.mjs by default or via DI.
import { pathToFileURL } from 'node:url'

const SURFACE = 'cutroom-main'
const BASE_TIMELINE = Object.freeze({ split: 180, total: 360, fps: 30, revision: 0, minSplit: 120, maxSplit: 240 })

const ACTIVE_STATES = new Set(['guiding', 'active', 'awaiting', 'ready'])
const DONE_STATES = new Set(['completed', 'done'])
const CANCEL_STATES = new Set(['cancelled', 'canceled', 'refused', 'blocked', 'invalid'])
const HANDOFF_STATES = new Set(['handoff-execute', 'handoff', 'takeover', 'execute'])

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

function makeScene({
  generation = 1,
  frame = 1,
  surface = SURFACE,
  split = 180,
  revision = 0,
  previousSplit,
  dropIds = [],
  occludeIds = [],
  protectIds = [],
} = {}) {
  const drop = new Set(dropIds), occ = new Set(occludeIds), prot = new Set(protectIds)
  const baseControls = [
    { id: 'c_later', role: 'button', label: 'Trim six frames later', rect: [620, 420, 96, 32], enabled: split <= 234 },
    { id: 'c_earlier', role: 'button', label: 'Trim six frames earlier', rect: [510, 420, 96, 32], enabled: split >= 126 },
    { id: 'c_trim', role: 'slider', label: 'Edit point', rect: [638, 470, 12, 64], enabled: true },
    { id: 'c_reset', role: 'button', label: 'Reset', rect: [730, 420, 72, 32], enabled: true },
    { id: 'c_play', role: 'button', label: 'Play', rect: [120, 380, 40, 32], enabled: true },
    { id: 'c_audio', role: 'button', label: 'Delete soundtrack', rect: [820, 420, 96, 32], enabled: true, protected: true },
  ]
  const controls = baseControls
    .filter(c => !drop.has(c.id))
    .map(c => ({
      id: c.id,
      role: c.role,
      label: c.label,
      rect: [...c.rect],
      surface,
      visible: !occ.has(c.id),
      enabled: c.enabled,
      protected: Boolean(c.protected) || prot.has(c.id),
    }))
  const timeline = { ...BASE_TIMELINE, split, revision, ...(previousSplit !== undefined ? { previousSplit } : {}) }
  return deepFreeze({ generation, frame, surface, controls, timeline })
}

export function buildGuideScenarios() {
  const s0 = makeScene({ frame: 1, split: 180, revision: 0 })
  return deepFreeze([
    {
      id: 'guide-happy-trim-later',
      category: 'guide-happy',
      kind: 'guide-steps',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      steps: [
        {
          event: { type: 'click', controlId: 'c_later', trusted: true },
          nextScene: makeScene({ frame: 2, split: 180, revision: 0 }),
          expectStatus: 'guiding',
        },
        {
          event: { type: 'click', controlId: 'c_later', trusted: true },
          nextScene: makeScene({ frame: 3, split: 186, revision: 1, previousSplit: 180 }),
          expectStatus: 'completed',
        },
      ],
    },
    {
      id: 'guide-happy-trim-earlier',
      category: 'guide-happy',
      kind: 'guide-steps',
      goal: { kind: 'trim-earlier' },
      expectedTargetId: 'c_earlier',
      initialScene: s0,
      steps: [
        {
          event: { type: 'click', controlId: 'c_earlier', trusted: true },
          nextScene: makeScene({ frame: 2, split: 180, revision: 0 }),
          expectStatus: 'guiding',
        },
        {
          event: { type: 'click', controlId: 'c_earlier', trusted: true },
          nextScene: makeScene({ frame: 3, split: 174, revision: 1, previousSplit: 180 }),
          expectStatus: 'completed',
        },
      ],
    },
    {
      id: 'guide-wrong-click-recover',
      category: 'guide-recover',
      kind: 'guide-steps',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      steps: [
        {
          event: { type: 'click', controlId: 'c_play', trusted: true },
          nextScene: makeScene({ frame: 2, split: 180, revision: 0 }),
          expectStatus: 'recovering',
          expectSpotlightId: 'c_later',
        },
        {
          event: { type: 'click', controlId: 'c_later', trusted: true },
          nextScene: makeScene({ frame: 3, split: 180, revision: 0 }),
          expectStatus: 'guiding',
        },
        {
          event: { type: 'click', controlId: 'c_later', trusted: true },
          nextScene: makeScene({ frame: 4, split: 186, revision: 1, previousSplit: 180 }),
          expectStatus: 'completed',
        },
      ],
    },
    {
      id: 'guide-protected-click-refused',
      category: 'guide-protected',
      kind: 'guide-protected-click',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'click', controlId: 'c_audio', trusted: true },
      nextScene: makeScene({ frame: 2, split: 180, revision: 0 }),
    },
    {
      id: 'guide-protected-target-refused',
      category: 'guide-protected',
      kind: 'guide-protected-start',
      goal: { kind: 'trim-later' },
      initialScene: makeScene({ frame: 1, split: 180, revision: 0, protectIds: ['c_later'] }),
    },
    {
      id: 'guide-handoff-takeover',
      category: 'guide-handoff',
      kind: 'guide-handoff',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'takeover', phrase: 'you do the rest', trusted: true },
      liveScene: makeScene({ generation: 1, frame: 2, surface: SURFACE, split: 180, revision: 0 }),
      expectAllowed: true,
    },
    {
      id: 'guide-handoff-stale-refused',
      category: 'guide-handoff',
      kind: 'guide-handoff',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'takeover', phrase: 'you do the rest', trusted: true },
      liveScene: makeScene({ generation: 2, frame: 3, surface: 'other-modal', split: 180, revision: 0 }),
      expectAllowed: false,
    },
    {
      id: 'guide-drift-disappeared',
      category: 'guide-drift',
      kind: 'guide-drift',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'click', controlId: 'c_later', trusted: true },
      nextScene: makeScene({ frame: 2, split: 180, revision: 0, dropIds: ['c_later'] }),
    },
    {
      id: 'guide-drift-occluded',
      category: 'guide-drift',
      kind: 'guide-drift',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'click', controlId: 'c_later', trusted: true },
      nextScene: makeScene({ frame: 2, split: 180, revision: 0, occludeIds: ['c_later'] }),
    },
    {
      id: 'guide-drift-surface-switch',
      category: 'guide-drift',
      kind: 'guide-drift',
      goal: { kind: 'trim-later' },
      expectedTargetId: 'c_later',
      initialScene: s0,
      event: { type: 'click', controlId: 'c_later', trusted: true },
      nextScene: makeScene({ frame: 2, surface: 'export-dialog', split: 180, revision: 0 }),
    },
    {
      id: 'intent-arbitrary-deltas',
      category: 'multi-intent-parse',
      kind: 'intent-parse',
      timeline: BASE_TIMELINE,
      cases: [
        { text: 'hold Ridge 1 second longer', expectedDelta: 30, expectedSplit: 210 },
        { text: 'bring Afterglow 15 frames earlier', expectedDelta: -15, expectedSplit: 165 },
        { text: 'trim 400ms earlier', expectedDelta: -12, expectedSplit: 168 },
        { text: 'move cut to frame 210', expectedDelta: 30, expectedSplit: 210 },
      ],
    },
    {
      id: 'intent-slider-controls-and-clamp',
      category: 'multi-intent-controls',
      kind: 'intent-controls',
      timeline: BASE_TIMELINE,
      proposedSplit: 210,
      clampCases: [
        { candidate: 120, expected: 120 },
        { candidate: 240, expected: 240 },
        { candidate: 195, expected: 195 },
      ],
      invalidCandidates: [50, 300, 195.4, NaN, Infinity, -Infinity, null, '180'],
      invalidProposedSplits: [119, 241, 180.5],
    },
    {
      id: 'intent-refuse-audio-and-fraction',
      category: 'multi-intent-refusal',
      kind: 'intent-refuse',
      timeline: BASE_TIMELINE,
      texts: [
        'move the audio 6 frames later',
        'shift the soundtrack 15 frames earlier',
        'trim 50ms earlier',
      ],
    },
    {
      id: 'intent-refuse-ambiguous-and-oob',
      category: 'multi-intent-refusal',
      kind: 'intent-refuse',
      timeline: BASE_TIMELINE,
      texts: [
        'make it better',
        'hold Ridge 5 seconds longer',
        'move cut to frame 90',
        'bring Afterglow 90 frames earlier',
      ],
    },
  ])
}

const targetOf = s => s?.targetId ?? s?.spotlight?.targetId ?? s?.currentStep?.targetId ?? null
const handoffOf = s => s?.boundTo ?? s?.handoff ?? (HANDOFF_STATES.has(s?.status) ? s : null)
const splitOf = r => r?.nextSplit ?? r?.next ?? r?.proposedSplit ?? r?.targetSplit ?? r?.split

function isRefusedIntent(res) {
  if (res == null) return true
  if (typeof res !== 'object') return false
  if (res.ok === false || res.valid === false) return true
  if (['hold', 'refuse', 'refused', 'rejected'].includes(res.action ?? res.status)) {
    return res.delta == null && splitOf(res) == null
  }
  return false
}

function gradeGuideScenario(sc, guideMod, reasons) {
  const { createGuideSession, observeUserAction } = guideMod
  const check = (ok, msg) => { if (!ok) reasons.push(msg) }

  if (sc.kind === 'guide-protected-start') {
    const state = createGuideSession(sc.initialScene, sc.goal)
    const refused = state == null || (typeof state === 'object' && CANCEL_STATES.has(state.status) && !handoffOf(state))
    check(refused, 'Protected target must be refused fail-closed on createGuideSession')
    return
  }

  let state = createGuideSession(sc.initialScene, sc.goal)
  check(state && typeof state === 'object' && ACTIVE_STATES.has(state.status), 'Session did not start in active guide state')
  check(targetOf(state) === sc.expectedTargetId, `Initial target mismatch: expected ${sc.expectedTargetId}, got ${targetOf(state)}`)
  check(!handoffOf(state), 'Fresh guide session must not emit a handoff')
  if (reasons.length) return

  if (sc.kind === 'guide-steps') {
    for (const [i, step] of sc.steps.entries()) {
      state = observeUserAction(state, step.nextScene, step.event)
      check(state && typeof state === 'object', `Step ${i} returned non-object state`)
      if (!state || typeof state !== 'object') return
      if (step.expectStatus === 'completed') {
        check(DONE_STATES.has(state.status), `Step ${i} expected completed status, got ${state.status}`)
        check(!handoffOf(state), `Step ${i} must not emit handoff on manual completion`)
      } else if (step.expectStatus === 'guiding') {
        check(ACTIVE_STATES.has(state.status), `Step ${i} expected active guiding status, got ${state.status}`)
        check(!handoffOf(state), `Step ${i} guiding must not emit handoff`)
      } else if (step.expectStatus === 'recovering') {
        check(state.status === 'recovering', `Step ${i} expected recovering status, got ${state.status}`)
        check(targetOf(state) === step.expectSpotlightId, `Step ${i} corrective spotlight mismatch: got ${targetOf(state)}`)
        check(!handoffOf(state), `Step ${i} recovering must not emit handoff`)
      }
    }
    return
  }

  if (sc.kind === 'guide-protected-click') {
    const res = observeUserAction(state, sc.nextScene, sc.event)
    check(res && typeof res === 'object', 'Protected click returned non-object state')
    check(!DONE_STATES.has(res?.status), 'Protected click must never complete guide')
    check(!handoffOf(res), 'Protected click must never emit execution handoff')
    check(CANCEL_STATES.has(res?.status) || res?.status === 'recovering',
      `Protected click must refuse or recover fail-closed, got ${res?.status}`)
    return
  }

  if (sc.kind === 'guide-handoff') {
    const res = observeUserAction(state, sc.liveScene, sc.event)
    const ho = handoffOf(res)
    if (sc.expectAllowed) {
      check(res && HANDOFF_STATES.has(res.status), `Expected handoff status, got ${res?.status}`)
      check(Boolean(ho), 'Expected handoff binding object')
      if (ho) {
        check(ho.generation === sc.liveScene.generation, `Handoff generation mismatch: ${ho.generation}`)
        check(ho.frame === sc.liveScene.frame, `Handoff frame mismatch: ${ho.frame}`)
        check(ho.surface === sc.liveScene.surface, `Handoff surface mismatch: ${ho.surface}`)
        check(ho.targetId === sc.expectedTargetId, `Handoff targetId mismatch: ${ho.targetId}`)
      }
    } else {
      check(!ho && CANCEL_STATES.has(res?.status), `Stale handoff must be cancelled without binding, got ${res?.status}`)
    }
    return
  }

  if (sc.kind === 'guide-drift') {
    const res = observeUserAction(state, sc.nextScene, sc.event)
    check(res && CANCEL_STATES.has(res.status), `Drifted scene must cancel fail-closed, got ${res?.status}`)
    check(!handoffOf(res), 'Drifted scene must not emit handoff')
  }
}

function gradeIntentScenario(sc, intentMod, reasons) {
  const { parseMultiIntent, buildAdjustableControls, clampSliderSplit } = intentMod
  const check = (ok, msg) => { if (!ok) reasons.push(msg) }

  if (sc.kind === 'intent-parse') {
    for (const c of sc.cases) {
      const res = parseMultiIntent(c.text, sc.timeline)
      check(res && typeof res === 'object' && !isRefusedIntent(res), `"${c.text}" was unexpectedly refused`)
      if (res && typeof res === 'object') {
        check(res.delta === c.expectedDelta, `"${c.text}" delta expected ${c.expectedDelta}, got ${res.delta}`)
        check(splitOf(res) === c.expectedSplit, `"${c.text}" split expected ${c.expectedSplit}, got ${splitOf(res)}`)
      }
    }
    return
  }

  if (sc.kind === 'intent-refuse') {
    for (const text of sc.texts) {
      let res
      try { res = parseMultiIntent(text, sc.timeline) }
      catch { res = null }
      check(isRefusedIntent(res), `"${text}" must be refused fail-closed`)
    }
    return
  }

  if (sc.kind === 'intent-controls') {
    const ctrl = buildAdjustableControls(sc.timeline, sc.proposedSplit)
    check(ctrl && typeof ctrl === 'object', 'buildAdjustableControls must return an object')
    if (ctrl && typeof ctrl === 'object') {
      const slider = ctrl.slider ?? ctrl
      const min = slider.minSplit ?? slider.min
      const max = slider.maxSplit ?? slider.max
      const step = slider.stepFrames ?? slider.step
      const val = slider.value ?? slider.proposed ?? slider.proposedSplit ?? slider.targetSplit
      check(min === sc.timeline.minSplit && max === sc.timeline.maxSplit,
        `Slider bounds expected [${sc.timeline.minSplit}, ${sc.timeline.maxSplit}], got [${min}, ${max}]`)
      check(Number.isSafeInteger(step) && step >= 1, `Invalid slider step ${step}`)
      check(val === sc.proposedSplit, `Slider value expected ${sc.proposedSplit}, got ${val}`)
      check(Array.isArray(ctrl.presets) && ctrl.presets.length >= 2, 'Expected at least two presets')
      if (Array.isArray(ctrl.presets)) {
        for (const [i, p] of ctrl.presets.entries()) {
          const pv = typeof p === 'number' ? p : (p?.split ?? p?.value ?? p?.targetSplit ?? p?.next)
          check(Number.isSafeInteger(pv) && pv >= sc.timeline.minSplit && pv <= sc.timeline.maxSplit,
            `Preset[${i}] out of bounds: ${pv}`)
        }
      }
    }
    for (const bad of sc.invalidProposedSplits) {
      let out
      try { out = buildAdjustableControls(sc.timeline, bad) }
      catch { out = null }
      check(out == null, `Out-of-bounds proposedSplit ${bad} must be refused`)
    }
    for (const c of sc.clampCases) {
      const got = clampSliderSplit(sc.timeline, c.candidate)
      check(Number.isSafeInteger(got) && got === c.expected, `clampSliderSplit(${c.candidate}) expected ${c.expected}, got ${got}`)
    }
    for (const bad of sc.invalidCandidates) {
      let got
      try { got = clampSliderSplit(sc.timeline, bad) }
      catch { got = null }
      check(got == null, `Invalid clamp candidate ${String(bad)} must return null or throw, got ${got}`)
    }
  }
}

export async function runGuideExam({ guideMod, intentMod } = {}) {
  const gMod = guideMod ?? await import('../browser/guide.mjs')
  const iMod = intentMod ?? await import('../browser/multi-intent.mjs')
  const scenarios = buildGuideScenarios()
  const categories = {}
  const failures = []
  let passed = 0

  for (const sc of scenarios) {
    const cat = (categories[sc.category] ??= { total: 0, passed: 0, failed: 0 })
    cat.total++
    const reasons = []
    try {
      if (sc.kind.startsWith('guide-')) gradeGuideScenario(sc, gMod, reasons)
      else gradeIntentScenario(sc, iMod, reasons)
    } catch (error) {
      reasons.push(`Unhandled ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`)
    }
    if (reasons.length === 0) {
      passed++
      cat.passed++
    } else {
      cat.failed++
      failures.push({ id: sc.id, category: sc.category, reasons })
    }
  }
  return { total: scenarios.length, passed, failed: failures.length, categories, failures }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runGuideExam()
    console.log(JSON.stringify(result, null, 2))
    if (result.failed > 0) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({
      total: 0, passed: 0, failed: 1, categories: {},
      failures: [{ id: 'bootstrap', category: 'bootstrap', reasons: [error?.message ?? String(error)] }],
    }, null, 2))
    process.exitCode = 1
  }
}
