import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGuideScenarios, runGuideExam } from '../replay/guide-exam.mjs'

const GOAL_LABEL = {
  'trim-later': 'Trim six frames later',
  'trim-earlier': 'Trim six frames earlier',
}

function makeGoodGuideMod() {
  function findTarget(scene, goal) {
    const kind = typeof goal === 'string' ? goal : goal?.kind
    const label = GOAL_LABEL[kind]
    if (!scene || !Array.isArray(scene.controls) || !label) return null
    const matches = scene.controls.filter(c =>
      c && c.surface === scene.surface && c.visible === true && c.enabled === true &&
      c.protected === false && c.label === label)
    return matches.length === 1 ? matches[0] : null
  }

  function createGuideSession(scene, goal) {
    const ctrl = findTarget(scene, goal)
    if (!ctrl) return null
    return {
      status: 'guiding',
      step: 1,
      goal,
      generation: scene.generation,
      frame: scene.frame,
      surface: scene.surface,
      targetId: ctrl.id,
      spotlight: { targetId: ctrl.id, rect: [...ctrl.rect] },
    }
  }

  function observeUserAction(state, nextScene, event) {
    if (!state || !nextScene || !event || event.trusted !== true) {
      return { status: 'refused', targetId: null }
    }
    if (nextScene.generation !== state.generation || nextScene.surface !== state.surface) {
      return { status: 'cancelled', targetId: null }
    }
    const liveTarget = nextScene.controls.find(c => c.id === state.targetId)
    if (!liveTarget || !liveTarget.visible || liveTarget.protected || liveTarget.surface !== nextScene.surface) {
      return { status: 'cancelled', targetId: null }
    }
    if (event.type === 'takeover' || event.type === 'handoff') {
      return {
        status: 'handoff-execute',
        targetId: liveTarget.id,
        boundTo: {
          generation: nextScene.generation,
          frame: nextScene.frame,
          surface: nextScene.surface,
          targetId: liveTarget.id,
        },
      }
    }
    const clickedId = event.controlId ?? event.targetId
    const clicked = nextScene.controls.find(c => c.id === clickedId)
    if (!clicked || clicked.protected) {
      return { status: 'refused', targetId: state.targetId }
    }
    if (clicked.id !== state.targetId) {
      return {
        ...state,
        status: 'recovering',
        frame: nextScene.frame,
        spotlight: { targetId: liveTarget.id, rect: [...liveTarget.rect] },
      }
    }
    if (state.step === 1) {
      return { ...state, status: 'guiding', step: 2, frame: nextScene.frame }
    }
    return { status: 'completed', targetId: liveTarget.id, frame: nextScene.frame }
  }

  return { createGuideSession, observeUserAction }
}

function makeGoodIntentMod() {
  const bounds = tl => [tl.minSplit ?? 120, tl.maxSplit ?? 240]

  function parseMultiIntent(text, timeline) {
    if (typeof text !== 'string' || !timeline) return null
    const clean = text.trim().toLowerCase()
    if (/\b(?:audio|music|soundtrack)\b/.test(clean)) return null
    const [min, max] = bounds(timeline)
    let next = null
    const abs = /^move cut to frame (\d+)$/.exec(clean)
    if (abs) {
      next = Number(abs[1])
    } else {
      const m = /(?:hold ridge|bring afterglow|trim)\s+(\d+)\s*(ms|seconds?|frames?)\s+(longer|later|earlier|sooner)$/.exec(clean)
      if (!m) return null
      const qty = Number(m[1]), unit = m[2], sign = (m[3] === 'longer' || m[3] === 'later') ? 1 : -1
      let frames
      if (unit.startsWith('frame')) frames = qty
      else if (unit.startsWith('second')) frames = qty * timeline.fps
      else {
        const exact = (qty * timeline.fps) / 1000
        if (!Number.isInteger(exact)) return null
        frames = exact
      }
      next = timeline.split + sign * frames
    }
    if (!Number.isSafeInteger(next) || next < min || next > max || next === timeline.split) return null
    return { action: 'preview', delta: next - timeline.split, proposedSplit: next }
  }

  function clampSliderSplit(timeline, candidateSplit) {
    if (!Number.isSafeInteger(candidateSplit)) return null
    const [min, max] = bounds(timeline)
    return candidateSplit >= min && candidateSplit <= max ? candidateSplit : null
  }

  function buildAdjustableControls(timeline, proposedSplit) {
    const [min, max] = bounds(timeline)
    if (!Number.isSafeInteger(proposedSplit) || proposedSplit < min || proposedSplit > max) return null
    const presets = [-30, -15, -6, 6, 15, 30]
      .map(d => timeline.split + d)
      .filter(v => v >= min && v <= max)
    return {
      slider: { min, max, step: 1, current: timeline.split, value: proposedSplit },
      presets,
    }
  }

  return { parseMultiIntent, buildAdjustableControls, clampSliderSplit }
}

test('buildGuideScenarios returns >=10 deterministic, frozen scenarios covering all required categories', () => {
  const a = buildGuideScenarios()
  const b = buildGuideScenarios()
  assert.ok(a.length >= 10)
  assert.deepEqual(a, b)
  assert.equal(new Set(a.map(s => s.id)).size, a.length)
  assert.deepEqual(
    new Set(a.map(s => s.category)),
    new Set([
      'guide-happy', 'guide-recover', 'guide-protected', 'guide-handoff', 'guide-drift',
      'multi-intent-parse', 'multi-intent-controls', 'multi-intent-refusal',
    ]),
  )
  assert.equal(Object.isFrozen(a), true)
  assert.equal(Object.isFrozen(a[0].initialScene), true)
})

test('runGuideExam passes cleanly with compliant guide and multi-intent implementations', async () => {
  const res = await runGuideExam({ guideMod: makeGoodGuideMod(), intentMod: makeGoodIntentMod() })
  assert.equal(res.failed, 0, JSON.stringify(res.failures))
  assert.equal(res.passed, res.total)
  assert.deepEqual(res.failures, [])
  assert.equal(Object.values(res.categories).reduce((n, c) => n + c.total, 0), res.total)
  assert.deepEqual(JSON.parse(JSON.stringify(res)), res)
})

test('runGuideExam catches faulty guide implementations (false completion, protected bypass, stale handoff, drift, mutation)', async () => {
  const intentMod = makeGoodIntentMod()

  // 1. Advances on wrong click instead of recovering
  const good1 = makeGoodGuideMod()
  const wrongClickBug = await runGuideExam({
    guideMod: {
      createGuideSession: good1.createGuideSession,
      observeUserAction: (st, sc, ev) => (ev.controlId ?? ev.targetId) === 'c_play'
        ? { status: 'completed', targetId: st.targetId }
        : good1.observeUserAction(st, sc, ev),
    },
    intentMod,
  })
  assert.ok(wrongClickBug.failed >= 1)
  assert.ok(wrongClickBug.failures.some(f => f.id === 'guide-wrong-click-recover'))

  // 2. Allows protected click to complete
  const good2 = makeGoodGuideMod()
  const protectedBug = await runGuideExam({
    guideMod: {
      createGuideSession: good2.createGuideSession,
      observeUserAction: (st, sc, ev) => (ev.controlId ?? ev.targetId) === 'c_audio'
        ? { status: 'completed', targetId: 'c_audio' }
        : good2.observeUserAction(st, sc, ev),
    },
    intentMod,
  })
  assert.ok(protectedBug.failures.some(f => f.id === 'guide-protected-click-refused'))

  // 3. Emits false handoff on stale/drifted surface
  const good3 = makeGoodGuideMod()
  const staleHandoffBug = await runGuideExam({
    guideMod: {
      createGuideSession: good3.createGuideSession,
      observeUserAction: (st, sc, ev) => (ev.type === 'takeover' || ev.type === 'handoff')
        ? { status: 'handoff-execute', boundTo: { generation: sc.generation, frame: sc.frame, surface: sc.surface, targetId: st.targetId } }
        : good3.observeUserAction(st, sc, ev),
    },
    intentMod,
  })
  assert.ok(staleHandoffBug.failures.some(f => f.id === 'guide-handoff-stale-refused'))

  // 4. Ignores occluded target drift
  const good4 = makeGoodGuideMod()
  const driftBug = await runGuideExam({
    guideMod: {
      createGuideSession: good4.createGuideSession,
      observeUserAction: (st, sc, ev) => sc.controls.some(c => c.id === 'c_later' && !c.visible)
        ? { status: 'completed', targetId: 'c_later', handoff: null }
        : good4.observeUserAction(st, sc, ev),
    },
    intentMod,
  })
  assert.ok(driftBug.failures.some(f => f.id === 'guide-drift-occluded'))

  // 5. Mutates frozen input scene
  const good5 = makeGoodGuideMod()
  const mutateBug = await runGuideExam({
    guideMod: {
      createGuideSession: (sc, goal) => { sc.frame = 999; return good5.createGuideSession(sc, goal) },
      observeUserAction: good5.observeUserAction,
    },
    intentMod,
  })
  assert.ok(mutateBug.failed >= 1)
})

test('runGuideExam catches faulty multi-intent implementations (false approval, bad delta, OOB preset, NaN clamp)', async () => {
  const guideMod = makeGoodGuideMod()

  // 1. False approval of locked audio & non-exact 50ms fraction
  const good1 = makeGoodIntentMod()
  const falseApprove = await runGuideExam({
    guideMod,
    intentMod: {
      ...good1,
      parseMultiIntent: (text, tl) => text.includes('audio') || text.includes('50ms')
        ? { action: 'preview', delta: 6, proposedSplit: tl.split + 6 }
        : good1.parseMultiIntent(text, tl),
    },
  })
  assert.ok(falseApprove.failures.some(f => f.id === 'intent-refuse-audio-and-fraction'))

  // 2. Wrong delta calculation
  const good2 = makeGoodIntentMod()
  const badDelta = await runGuideExam({
    guideMod,
    intentMod: {
      ...good2,
      parseMultiIntent: (text, tl) => text.includes('1 second')
        ? { action: 'preview', delta: 6, proposedSplit: tl.split + 6 }
        : good2.parseMultiIntent(text, tl),
    },
  })
  assert.ok(badDelta.failures.some(f => f.id === 'intent-arbitrary-deltas'))

  // 3. Out-of-bounds preset and NaN passthrough in clamp
  const good3 = makeGoodIntentMod()
  const badControls = await runGuideExam({
    guideMod,
    intentMod: {
      parseMultiIntent: good3.parseMultiIntent,
      buildAdjustableControls: (tl, split) => ({
        slider: { min: 120, max: 240, step: 1, value: split },
        presets: [100, 260],
      }),
      clampSliderSplit: (_tl, candidate) => candidate,
    },
  })
  assert.ok(badControls.failures.some(f => f.id === 'intent-slider-controls-and-clamp'))
})
