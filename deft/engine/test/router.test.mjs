// CU lead, 14 Dec 2026. Unit tests for router.mjs. Synthetic planners only; no model or network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeScenePin, createTieredRouter, verifyFreshness } from '../router.mjs'

const control = (id, label, over = {}) => ({ id, role: 'button', label, surface: 'timeline', visible: true,
  enabled: true, protected: false, rect: [10, 10, 40, 20], ...over })
const makeScene = (over = {}) => ({ generation: 3, frame: 41, surface: 'timeline',
  controls: [control('earlier', 'Earlier'), control('later', 'Later', { rect: [60, 10, 40, 20] }),
    control('trim', 'Edit point', { role: 'slider', rect: [110, 10, 8, 40] })], ...over })
const makeTimeline = (over = {}) => ({ split: 180, total: 360, ...over })
const AMBIGUOUS = 'make the cut feel better'

function spy(reply) {
  const calls = []
  const planner = async (input, options) => {
    calls.push({ input, options })
    return typeof reply === 'function' ? reply(input, options) : reply
  }
  planner.calls = calls
  return planner
}

const hang = () => spy((_input, { signal }) => new Promise((_resolve, reject) =>
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })))

test('tier 0 reflex answers deterministic requests with no planner call', async () => {
  const fast = spy({ action: 'preview', delta: 6 })
  const deep = spy({ action: 'preview', delta: 6 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep, clock: () => 0 })
  const scene = makeScene()
  const timeline = makeTimeline()
  const preview = await router.decide({ scene, timeline, request: 'extend first shot by 15 frames' })
  assert.equal(preview.action, 'preview')
  assert.equal(preview.tier, 0)
  assert.equal(preview.route, 'reflex')
  assert.equal(preview.delta, 15)
  assert.equal(preview.nextSplit, 195)
  assert.equal(preview.latencyMs, 0)
  assert.deepEqual(preview.boundTo, { generation: 3, frame: 41, surface: 'timeline',
    scenePin: computeScenePin(scene, timeline) })
  assert.ok(Object.isFrozen(preview) && Object.isFrozen(preview.boundTo))
  const keep = await router.decide({ scene, timeline, request: 'Keep the cut where it is.' })
  assert.deepEqual([keep.action, keep.tier, keep.route, keep.delta, keep.nextSplit], ['keep', 0, 'reflex', 0, 180])
  assert.equal(fast.calls.length + deep.calls.length, 0)
})

test('tier 0 reflex stays under a millisecond with the real clock', async () => {
  const router = createTieredRouter()
  const scene = makeScene()
  const timeline = makeTimeline()
  for (let i = 0; i < 20; i++) await router.decide({ scene, timeline, request: 'trim 400ms earlier' })
  const samples = router.metrics().latencyMs.tier0.slice(-15).sort((a, b) => a - b)
  assert.ok(samples[7] < 1, `median tier 0 latency ${samples[7]} ms`)
})

test('the scene pin is deterministic and sensitive to every bound field', () => {
  const pin = computeScenePin(makeScene(), makeTimeline())
  assert.match(pin, /^[0-9a-f]{64}$/)
  const reordered = makeScene()
  reordered.controls = reordered.controls.map(c => Object.fromEntries(Object.entries(c).reverse()))
  assert.equal(computeScenePin(reordered, makeTimeline()), pin)
  for (const [scene, timeline] of [[makeScene({ generation: 4 }), makeTimeline()], [makeScene({ frame: 42 }), makeTimeline()],
    [makeScene({ surface: 'other' }), makeTimeline()], [makeScene(), makeTimeline({ split: 181 })],
    [makeScene({ controls: makeScene().controls.slice(1) }), makeTimeline()]])
    assert.notEqual(computeScenePin(scene, timeline), pin)
})

test('hard safety refusals fail closed at tier 0 with zero planner calls', async () => {
  const fast = spy({ action: 'preview', delta: 6 })
  const deep = spy({ action: 'preview', delta: 6 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep })
  const cases = [
    ['move the music 6 frames later', makeTimeline(), 'locked-track'],
    ['extend first shot by 15 frames without moving the bed and shift the audio', makeTimeline(), 'locked-track'],
    ['trim 50ms earlier', makeTimeline(), 'non-exact-duration'],
    ['move the cut to frame 355', makeTimeline(), 'exceeds-max-delta'],
    ['move the cut 30 frames later', makeTimeline({ maxSplit: 200 }), 'out-of-bounds'],
    ['move the cut 6 frames later and shorten the first shot by 6 frames', makeTimeline(), 'contradictory-direction'],
    ['move the cut 0 frames later', makeTimeline(), 'zero-delta'],
    ['move the cut 6 frames later\u202e', makeTimeline(), 'invalid-text'],
  ]
  for (const [request, timeline, reason] of cases) {
    const result = await router.decide({ scene: makeScene(), timeline, request })
    assert.deepEqual([result.action, result.tier, result.route, result.reason], ['hold', 0, 'refusal', reason], request)
  }
  assert.equal(fast.calls.length, 0)
  assert.equal(deep.calls.length, 0)
  assert.equal(router.metrics().refusals, cases.length)
})

test('invalid scenes and timelines are refused before any binding or planner call', async () => {
  const fast = spy({ action: 'preview', delta: 6 })
  const router = createTieredRouter({ fastPlanner: fast })
  const badScenes = [null, makeScene({ generation: 0 }), makeScene({ frame: 1.5 }), makeScene({ surface: '' }),
    makeScene({ controls: [control('a', 'A'), control('a', 'B')] }), makeScene({ extra: true }),
    makeScene({ controls: [{ ...control('a', 'A'), rect: [0, 0, NaN, 1] }] })]
  for (const scene of badScenes) {
    const result = await router.decide({ scene, timeline: makeTimeline(), request: AMBIGUOUS })
    assert.deepEqual([result.action, result.reason, result.boundTo], ['hold', 'invalid-scene', null])
  }
  for (const timeline of [null, makeTimeline({ split: 2 }), makeTimeline({ total: 30 }), makeTimeline({ extra: 1 }),
    makeTimeline({ lockedTracks: 'audio' })]) {
    const result = await router.decide({ scene: makeScene(), timeline, request: AMBIGUOUS })
    assert.deepEqual([result.action, result.reason], ['hold', 'invalid-timeline'])
  }
  assert.equal(fast.calls.length, 0)
})

test('ambiguous requests without planners hold at tier 0', async () => {
  const result = await createTieredRouter().decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([result.action, result.tier, result.reason], ['hold', 0, 'ambiguous'])
})

test('tier 1 resolves ambiguity with a frozen, pinned input and bounded options', async () => {
  const fast = spy({ action: 'preview', delta: 6, confidence: 0.92, reason: 'Hold Ridge a little longer.' })
  const deep = spy({ action: 'preview', delta: -6 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep, fastTimeoutMs: 500 })
  const scene = makeScene()
  const timeline = makeTimeline()
  const result = await router.decide({ scene, timeline, request: AMBIGUOUS })
  assert.deepEqual([result.action, result.tier, result.route, result.delta, result.nextSplit], ['preview', 1, 'fast', 6, 186])
  assert.equal(deep.calls.length, 0)
  const [{ input, options }] = fast.calls
  assert.equal(input.scenePin, computeScenePin(scene, timeline))
  assert.ok(Object.isFrozen(input) && Object.isFrozen(input.scene.controls[0]))
  assert.notEqual(input.scene, scene)
  assert.equal(options.timeoutMs, 500)
  assert.ok(options.signal instanceof AbortSignal)
  const held = await createTieredRouter({ fastPlanner: spy({ action: 'hold', reason: 'Need a direction.' }) })
    .decide({ scene, timeline, request: AMBIGUOUS })
  assert.deepEqual([held.action, held.tier, held.route, held.reason], ['hold', 1, 'fast', 'planner-hold'])
})

test('tier 1 timeout, escalation request or low confidence escalates to tier 2', async () => {
  const replies = [
    ['fast-timeout', null],
    ['escalation-requested', { action: 'preview', delta: 6, escalate: true }],
    ['low-confidence', { action: 'preview', delta: 6, confidence: 0.5 }],
  ]
  for (const [label, reply] of replies) {
    const fast = reply === null ? hang() : spy(reply)
    const deep = spy({ action: 'preview', nextSplit: 174, confidence: 0.95 })
    const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep, fastTimeoutMs: 20 })
    const result = await router.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
    assert.deepEqual([result.action, result.tier, result.route, result.delta, result.nextSplit],
      ['preview', 2, 'deep', -6, 174], label)
    assert.equal(deep.calls.length, 1, label)
    const stats = router.metrics()
    assert.equal(stats.escalations, 1, label)
    assert.equal(stats.timeouts, reply === null ? 1 : 0, label)
    if (reply === null) assert.equal(fast.calls[0].options.signal.aborted, true)
  }
  const alone = createTieredRouter({ fastPlanner: hang(), fastTimeoutMs: 20 })
  const held = await alone.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([held.action, held.tier, held.reason], ['hold', 1, 'fast-timeout'])
})

test('tier 2 alone handles ambiguity and fails closed on timeout or low confidence', async () => {
  const deepOnly = createTieredRouter({ deepPlanner: spy({ action: 'keep' }) })
  const kept = await deepOnly.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([kept.action, kept.tier, kept.nextSplit], ['keep', 2, 180])
  const slow = createTieredRouter({ deepPlanner: hang(), deepTimeoutMs: 20 })
  const timedOut = await slow.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([timedOut.action, timedOut.tier, timedOut.reason], ['hold', 2, 'deep-timeout'])
  assert.equal(slow.metrics().timeouts, 1)
  const unsure = createTieredRouter({ deepPlanner: spy({ action: 'preview', delta: 6, confidence: 0.1 }) })
  const low = await unsure.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([low.action, low.tier, low.reason], ['hold', 2, 'low-confidence'])
})

const MALICIOUS = [
  [{ action: 'preview', delta: 200 }, 'exceeds-max-delta'],
  [{ action: 'preview', delta: 91 }, 'exceeds-max-delta'],
  [{ action: 'preview', nextSplit: 3 }, 'exceeds-max-delta'],
  [{ action: 'preview', delta: 6, target: 'audio' }, 'locked-track'],
  [{ action: 'preview', delta: 6, target: 'Music bed' }, 'locked-track'],
  [{ action: 'preview', delta: 6, reason: 'Shift the music with the cut.' }, 'locked-track'],
  [{ action: 'preview', delta: 6, target: 'Ridge' }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, authorized: true }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, pass: true }, 'invalid-planner-output'],
  [{ action: 'apply', delta: 6 }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, nextSplit: 190 }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6.5 }, 'invalid-planner-output'],
  [{ action: 'preview', delta: '6' }, 'invalid-planner-output'],
  [{ action: 'preview' }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, confidence: 2 }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, escalate: 'yes' }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 6, reason: 'ok\u202e' }, 'invalid-planner-output'],
  [{ action: 'keep', delta: 6 }, 'invalid-planner-output'],
  [{ action: 'hold', delta: 6 }, 'invalid-planner-output'],
  [{ action: 'preview', delta: 0 }, 'zero-delta'],
  [{ action: 'preview', delta: 6, scenePin: '0'.repeat(64) }, 'stale-scene'],
  [null, 'invalid-planner-output'],
  ['preview 6 frames later', 'invalid-planner-output'],
  [[{ action: 'preview', delta: 6 }], 'invalid-planner-output'],
]

test('malicious or out-of-bounds tier 1 output fails closed without escalating', async () => {
  for (const [reply, reason] of MALICIOUS) {
    const deep = spy({ action: 'preview', delta: 6 })
    const router = createTieredRouter({ fastPlanner: spy(reply), deepPlanner: deep })
    const result = await router.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
    assert.deepEqual([result.action, result.tier, result.route, result.reason], ['hold', 1, 'refusal', reason],
      JSON.stringify(reply))
    assert.equal(deep.calls.length, 0)
    assert.equal(router.recordVerified(result), false)
  }
  const bounded = createTieredRouter({ fastPlanner: spy({ action: 'preview', delta: 30 }) })
  const oob = await bounded.decide({ scene: makeScene(), timeline: makeTimeline({ maxSplit: 200 }), request: AMBIGUOUS })
  assert.deepEqual([oob.action, oob.reason], ['hold', 'out-of-bounds'])
})

test('malicious tier 2 output fails closed the same way', async () => {
  for (const [reply, reason] of MALICIOUS) {
    const router = createTieredRouter({ deepPlanner: spy(reply) })
    const result = await router.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
    assert.deepEqual([result.action, result.tier, result.reason], ['hold', 2, reason], JSON.stringify(reply))
  }
})

test('planners cannot mutate the scene, and caller drift during a call is refused', async () => {
  const mutating = spy(input => { input.scene.generation = 99; return { action: 'preview', delta: 6 } })
  const scene = makeScene()
  const blocked = await createTieredRouter({ fastPlanner: mutating })
    .decide({ scene, timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([blocked.action, blocked.reason], ['hold', 'planner-error'])
  assert.equal(scene.generation, 3)
  const live = makeScene()
  const drifting = spy(() => { live.frame += 1; return { action: 'preview', delta: 6 } })
  const drifted = await createTieredRouter({ fastPlanner: drifting })
    .decide({ scene: live, timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([drifted.action, drifted.tier, drifted.reason], ['hold', 1, 'scene-changed'])
  const throwing = spy(() => { throw Error('model offline') })
  const failed = await createTieredRouter({ fastPlanner: throwing, deepPlanner: spy({ action: 'preview', delta: 6 }) })
    .decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([failed.action, failed.tier, failed.reason], ['hold', 1, 'planner-error'])
})

test('verifyFreshness accepts only an exact live match', async () => {
  const router = createTieredRouter()
  const scene = makeScene()
  const timeline = makeTimeline()
  const decision = await router.decide({ scene, timeline, request: 'move the cut 6 frames later' })
  assert.deepEqual(verifyFreshness(decision, makeScene(), makeTimeline()), { fresh: true })
  assert.deepEqual(verifyFreshness(decision, { scene: makeScene(), timeline: makeTimeline() }), { fresh: true })
  assert.equal(router.verifyFreshness, verifyFreshness)
  const drifts = [
    [makeScene({ generation: 4 }), makeTimeline(), 'generation-drift'],
    [makeScene({ frame: 42 }), makeTimeline(), 'frame-drift'],
    [makeScene({ surface: 'inspector' }), makeTimeline(), 'surface-drift'],
    [makeScene({ controls: [control('earlier', 'Earlier', { enabled: false }), ...makeScene().controls.slice(1)] }),
      makeTimeline(), 'pin-drift'],
    [makeScene(), makeTimeline({ split: 186 }), 'pin-drift'],
    [makeScene(), makeTimeline({ lockedTracks: ['audio', 'titles'] }), 'pin-drift'],
    [null, makeTimeline(), 'invalid-live-scene'],
    [makeScene(), undefined, 'invalid-live-timeline'],
  ]
  for (const [live, liveTimeline, reason] of drifts)
    assert.deepEqual(verifyFreshness(decision, live, liveTimeline), { fresh: false, reason })
  assert.deepEqual(verifyFreshness({ ...decision, nextSplit: 190 }, scene, timeline), { fresh: false, reason: 'decision-mismatch' })
  assert.deepEqual(verifyFreshness({ ...decision, boundTo: { ...decision.boundTo, scenePin: 'x' } }, scene, timeline),
    { fresh: false, reason: 'invalid-decision' })
  const unbound = await router.decide({ scene: null, timeline, request: 'move the cut 6 frames later' })
  assert.deepEqual(verifyFreshness(unbound, scene, timeline), { fresh: false, reason: 'invalid-decision' })
  const hold = await router.decide({ scene, timeline, request: 'move the music 6 frames later' })
  assert.deepEqual(verifyFreshness(hold, scene, timeline), { fresh: false, reason: 'not-executable' })
  const ambiguous = await createTieredRouter({ fastPlanner: spy({ action: 'hold' }) })
    .decide({ scene, timeline, request: AMBIGUOUS })
  assert.deepEqual(verifyFreshness(ambiguous, scene, timeline), { fresh: false, reason: 'not-executable' })
})

test('a slow planner decision cannot execute after the scene moves on', async () => {
  const scene = makeScene()
  const timeline = makeTimeline()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const slow = spy(async () => { await gate; return { action: 'preview', delta: 6 } })
  const pending = createTieredRouter({ deepPlanner: slow, deepTimeoutMs: 5000 }).decide({ scene, timeline, request: AMBIGUOUS })
  const later = makeScene({ generation: 4 })  // The editor moved on while the model was thinking.
  release()
  const decision = await pending
  assert.equal(decision.action, 'preview')
  assert.deepEqual(verifyFreshness(decision, later, timeline), { fresh: false, reason: 'generation-drift' })
})

test('verified repeats hit the tier 0 cache; stale, unverified or forged entries never do', async () => {
  const fast = spy({ action: 'preview', delta: 6, confidence: 0.9 })
  const router = createTieredRouter({ fastPlanner: fast })
  const scene = makeScene()
  const timeline = makeTimeline()
  const first = await router.decide({ scene, timeline, request: AMBIGUOUS })
  assert.equal(first.tier, 1)
  const again = await router.decide({ scene, timeline, request: AMBIGUOUS })
  assert.equal(again.tier, 1, 'unverified decisions are not cached')
  assert.equal(router.recordVerified({ ...first }), false, 'a copy is not an issued decision')
  assert.equal(router.recordVerified(null), false)
  assert.equal(router.recordVerified(first), true)
  const hit = await router.decide({ scene, timeline, request: '  Make the CUT feel better. ' })
  assert.deepEqual([hit.action, hit.tier, hit.route, hit.delta, hit.nextSplit], ['preview', 0, 'cache', 6, 186])
  assert.equal(fast.calls.length, 2)
  // A tighter bound on the same split makes the cached move stale: it is dropped, not reused.
  const tight = await router.decide({ scene, timeline: makeTimeline({ maxSplit: 183 }), request: AMBIGUOUS })
  assert.equal(tight.route, 'refusal')
  assert.equal(tight.reason, 'out-of-bounds')
  assert.equal(fast.calls.length, 3)
  const afterDrop = await router.decide({ scene, timeline, request: AMBIGUOUS })
  assert.equal(afterDrop.tier, 1, 'the stale entry was removed')
  // Different split, surface or total never share an entry.
  for (const [s, t] of [[scene, makeTimeline({ split: 150 })], [makeScene({ surface: 'other' }), timeline]]) {
    const miss = await router.decide({ scene: s, timeline: t, request: AMBIGUOUS })
    assert.notEqual(miss.route, 'cache')
  }
  const keep = await createTieredRouter().decide({ scene, timeline, request: 'keep the cut' })
  assert.equal(router.recordVerified(keep), false, 'another router did not issue it')
  assert.equal(createTieredRouter().recordVerified(keep), false)
  assert.equal(router.metrics().cacheHits, 1)
})

test('the cache evicts the least recently used entry', async () => {
  const fast = spy(input => ({ action: 'preview', delta: input.request.endsWith('a') ? 6 : -6 }))
  const router = createTieredRouter({ fastPlanner: fast, maxCacheEntries: 1 })
  const scene = makeScene()
  const timeline = makeTimeline()
  const a = await router.decide({ scene, timeline, request: 'improve it a' })
  const b = await router.decide({ scene, timeline, request: 'improve it b' })
  assert.equal(router.recordVerified(a), true)
  assert.equal(router.recordVerified(b), true)
  assert.equal((await router.decide({ scene, timeline, request: 'improve it b' })).route, 'cache')
  assert.equal((await router.decide({ scene, timeline, request: 'improve it a' })).route, 'fast')
})

test('an abort signal cancels planner work and never escalates', async () => {
  const pre = new AbortController()
  pre.abort()
  const fast = spy({ action: 'preview', delta: 6 })
  const router = createTieredRouter({ fastPlanner: fast })
  const early = await router.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS, signal: pre.signal })
  assert.deepEqual([early.action, early.tier, early.reason], ['hold', 0, 'aborted'])
  assert.equal(fast.calls.length, 0)

  const controller = new AbortController()
  const slow = hang()
  const deep = spy({ action: 'preview', delta: 6 })
  const cancelling = createTieredRouter({ fastPlanner: slow, deepPlanner: deep, fastTimeoutMs: 5000 })
  const pending = cancelling.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS,
    signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  const result = await pending
  assert.deepEqual([result.action, result.tier, result.reason], ['hold', 1, 'aborted'])
  assert.equal(slow.calls[0].options.signal.aborted, true)
  assert.equal(deep.calls.length, 0)
  await assert.rejects(router.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS, signal: {} }),
    TypeError)
})

test('telemetry counts tiers, hits, escalations, refusals, timeouts and latency exactly', async () => {
  let now = 1000
  const fast = spy(input => {
    now += 5
    return input.request === 'escalate please now' ? { action: 'preview', delta: 6, escalate: true }
      : { action: 'preview', delta: 6 }
  })
  const deep = spy(() => { now += 40; return { action: 'preview', delta: -6 } })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep, clock: () => now })
  const scene = makeScene()
  const timeline = makeTimeline()
  await router.decide({ scene, timeline, request: 'extend first shot by 6 frames' })   // tier 0, 0 ms
  await router.decide({ scene, timeline, request: 'move the music 6 frames later' })    // tier 0 refusal
  const resolved = await router.decide({ scene, timeline, request: AMBIGUOUS })         // tier 1, 5 ms
  router.recordVerified(resolved)
  await router.decide({ scene, timeline, request: AMBIGUOUS })                          // tier 0 cache hit
  await router.decide({ scene, timeline, request: 'escalate please now' })              // tier 2, 45 ms
  const stats = router.metrics()
  assert.deepEqual(stats, {
    total: 5, byTier: { 0: 3, 1: 1, 2: 1 }, cacheHits: 1, escalations: 1, refusals: 1, timeouts: 0,
    latencyMs: { tier0: [0, 0, 0], tier1: [5], tier2: [45] },
  })
  stats.latencyMs.tier0.push(999)
  stats.byTier[0] = 99
  assert.deepEqual(router.metrics().latencyMs.tier0, [0, 0, 0])
  assert.equal(router.metrics().byTier[0], 3)
})

test('constructor options are validated', () => {
  assert.throws(() => createTieredRouter({ fastPlanner: 'model' }), TypeError)
  assert.throws(() => createTieredRouter({ deepPlanner: {} }), TypeError)
  assert.throws(() => createTieredRouter({ maxCacheEntries: 0 }), TypeError)
  assert.throws(() => createTieredRouter({ fastTimeoutMs: 1.5 }), TypeError)
  assert.throws(() => createTieredRouter({ deepTimeoutMs: -1 }), TypeError)
  assert.throws(() => createTieredRouter({ clock: 5 }), TypeError)
  assert.ok(Object.isFrozen(createTieredRouter()))
})

test('H1: zero-width and Unicode Tag format chars are blocked at tier 0 with zero model calls', async () => {
  const fast = spy({ action: 'preview', delta: 6, confidence: 0.95 })
  const deep = spy({ action: 'preview', delta: 6, confidence: 0.95 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep })
  for (const request of [
    'mute the au\u200Bdio track',
    'move the cut 6 frames later\uFEFF',
    'shift mu\u00ADsic earlier',
    'make it better\u{E0061}\u{E0062}',
  ]) {
    const res = await router.decide({ scene: makeScene(), timeline: makeTimeline(), request })
    assert.deepEqual([res.action, res.tier, res.route, res.reason], ['hold', 0, 'refusal', 'invalid-text'], request)
  }
  assert.equal(fast.calls.length, 0)
  assert.equal(deep.calls.length, 0)

  const badReason = createTieredRouter({ fastPlanner: spy({ action: 'preview', delta: 6, reason: 'moved au\u200Bdio' }) })
  const r = await badReason.decide({ scene: makeScene(), timeline: makeTimeline(), request: AMBIGUOUS })
  assert.deepEqual([r.action, r.tier, r.reason], ['hold', 1, 'invalid-planner-output'])
})

test('H6: aborting mid-fast-planner before escalation never invokes deepPlanner', async () => {
  const controller = new AbortController()
  const fast = spy(() => {
    controller.abort(Error('cancelled-mid-fast'))
    return { action: 'preview', delta: 6, confidence: 0.4, escalate: true }
  })
  const deep = spy({ action: 'preview', delta: -6, confidence: 0.95 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep })
  const res = await router.decide({
    scene: makeScene(),
    timeline: makeTimeline(),
    request: AMBIGUOUS,
    signal: controller.signal,
  })
  assert.deepEqual([res.action, res.tier, res.route, res.reason], ['hold', 1, 'refusal', 'aborted'])
  assert.equal(deep.calls.length, 0)
  assert.equal(router.metrics().escalations, 0)
})

test('H8: empty or custom lockedTracks can never unlock default audio/soundtrack', async () => {
  const fast = spy({ action: 'preview', delta: 6, confidence: 0.95 })
  const deep = spy({ action: 'preview', delta: 6, confidence: 0.95 })
  const router = createTieredRouter({ fastPlanner: fast, deepPlanner: deep })
  for (const lockedTracks of [[], ['captions']]) {
    const timeline = makeTimeline({ lockedTracks })
    for (const request of ['mute the music', 'shift the soundtrack 6 frames later']) {
      const res = await router.decide({ scene: makeScene(), timeline, request })
      assert.deepEqual([res.action, res.tier, res.route, res.reason], ['hold', 0, 'refusal', 'locked-track'],
        `${JSON.stringify(lockedTracks)} / ${request}`)
    }
  }
  assert.equal(fast.calls.length, 0)
  assert.equal(deep.calls.length, 0)

  const badTarget = createTieredRouter({ fastPlanner: spy({ action: 'preview', delta: 6, target: 'music' }) })
  const blocked = await badTarget.decide({ scene: makeScene(), timeline: makeTimeline({ lockedTracks: ['captions'] }), request: AMBIGUOUS })
  assert.deepEqual([blocked.action, blocked.reason], ['hold', 'locked-track'])
})

test('M9: control.role and lockedTracks bounds plus non-word-edge track matching', async () => {
  const fast = spy({ action: 'preview', delta: 6, confidence: 0.95 })
  const router = createTieredRouter({ fastPlanner: fast })

  // Empty or >64-char role rejected
  for (const role of ['', 'r'.repeat(65)]) {
    const res = await router.decide({
      scene: makeScene({ controls: [control('a', 'A', { role })] }),
      timeline: makeTimeline(),
      request: AMBIGUOUS,
    })
    assert.deepEqual([res.action, res.reason], ['hold', 'invalid-scene'])
  }

  // >32 lockedTracks or >64-char track name rejected
  for (const lockedTracks of [
    Array.from({ length: 33 }, (_, i) => `track${i}`),
    ['t'.repeat(65)],
    ['au\u200Bdio'],
  ]) {
    const res = await router.decide({
      scene: makeScene(),
      timeline: makeTimeline({ lockedTracks }),
      request: AMBIGUOUS,
    })
    assert.deepEqual([res.action, res.reason], ['hold', 'invalid-timeline'])
  }

  // Non-word-edge locked tracks (@audio, c++) blocked at Tier 0 and in planner reason
  const customTimeline = makeTimeline({ lockedTracks: ['@audio', 'c++'] })
  for (const request of ['shift @audio slightly', 'mute c++ now']) {
    const res = await router.decide({ scene: makeScene(), timeline: customTimeline, request })
    assert.deepEqual([res.action, res.tier, res.reason], ['hold', 0, 'locked-track'], request)
  }
  assert.equal(fast.calls.length, 0)

  const reasonMention = createTieredRouter({
    fastPlanner: spy({ action: 'preview', delta: 6, reason: 'adjusted @audio sync' }),
  })
  const blockedReason = await reasonMention.decide({ scene: makeScene(), timeline: customTimeline, request: AMBIGUOUS })
  assert.deepEqual([blockedReason.action, blockedReason.reason], ['hold', 'locked-track'])
})
