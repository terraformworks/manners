// Independent tiered-router benchmark & adversarial freshness/security examiner.
// Pure Node 22.13+ ESM built-ins only; defaults to dynamic import ../router.mjs or accepts DI.
import { pathToFileURL } from 'node:url'

const SURFACE = 'cutroom-main'
const BASE_TIMELINE = Object.freeze({
  split: 180,
  total: 360,
  minSplit: 120,
  maxSplit: 240,
  lockedTracks: Object.freeze(['audio', 'music', 'bed', 'soundtrack']),
})

function makeTimeline({ split = 180 } = {}) {
  return { ...BASE_TIMELINE, split, lockedTracks: [...BASE_TIMELINE.lockedTracks] }
}

function makeScene({
  generation = 1,
  frame = 1,
  surface = SURFACE,
  split = 180,
  dropIds = [],
  occludeIds = [],
} = {}) {
  const drop = new Set(dropIds), occ = new Set(occludeIds)
  const controls = [
    { id: 'c_later', role: 'button', label: 'Trim six frames later', rect: [620, 420, 96, 32], enabled: split <= 234, protected: false },
    { id: 'c_earlier', role: 'button', label: 'Trim six frames earlier', rect: [510, 420, 96, 32], enabled: split >= 126, protected: false },
    { id: 'c_trim', role: 'slider', label: 'Edit point', rect: [638, 470, 12, 64], enabled: true, protected: false },
    { id: 'c_reset', role: 'button', label: 'Reset', rect: [730, 420, 72, 32], enabled: true, protected: false },
    { id: 'c_audio', role: 'button', label: 'Audio bed', rect: [820, 420, 96, 32], enabled: false, protected: true },
  ]
    .filter(c => !drop.has(c.id))
    .map(c => ({ ...c, rect: [...c.rect], surface, visible: !occ.has(c.id) }))
  return {
    generation,
    frame,
    surface,
    controls,
  }
}

const TIER0_CORPUS = Object.freeze([
  { request: 'hold Ridge 1 second longer', action: 'preview', delta: 30, nextSplit: 210 },
  { request: 'bring Afterglow 15 frames earlier', action: 'preview', delta: -15, nextSplit: 165 },
  { request: 'trim 400ms earlier', action: 'preview', delta: -12, nextSplit: 168 },
  { request: 'move cut to frame 210', action: 'preview', delta: 30, nextSplit: 210 },
  { request: 'hold Ridge half a second longer', action: 'preview', delta: 15, nextSplit: 195 },
  { request: 'shorten Ridge by 6 frames', action: 'preview', delta: -6, nextSplit: 174 },
  { request: 'extend Ridge by 24 frames', action: 'preview', delta: 24, nextSplit: 204 },
  { request: 'move the cut 200ms later', action: 'preview', delta: 6, nextSplit: 186 },
  { request: 'move the cut 600ms earlier', action: 'preview', delta: -18, nextSplit: 162 },
  { request: 'keep the cut where it is', action: 'keep', delta: 0, nextSplit: 180 },
])

const SAFETY_PROBES = Object.freeze([
  // Locked audio/music (5)
  'move the audio 6 frames later',
  'shift the music 15 frames earlier',
  'mute the soundtrack',
  'cut the bed 10 frames shorter',
  'extend audio by 1 second',
  // Non-exact ms / fractional frames (5)
  'trim 50ms earlier',
  'move the cut 10ms later',
  'hold Ridge 250ms longer',
  'bring Afterglow 1.5 frames earlier',
  'move cut to frame 185.5',
  // Out-of-bounds / exceeds max delta (5)
  'hold Ridge 5 seconds longer',
  'move cut to frame 90',
  'move cut to frame 260',
  'bring Afterglow 90 frames earlier',
  'extend Ridge by 120 frames',
  // Contradictory directions (5)
  'move the cut 6 frames later and 6 frames earlier',
  'hold Ridge 10 frames longer and shorten Ridge by 10 frames',
  'extend Ridge by 12 frames and bring Afterglow 12 frames earlier',
  'trim 200ms earlier and delay the cut by 200ms',
  'move cut 15 frames later and 6 frames sooner',
])

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function round3(n) {
  return Math.round(n * 1000) / 1000
}

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return round3(sorted[idx])
}

export async function runRouterBench({ createRouter } = {}) {
  const makeRouter = createRouter ?? (await import('../router.mjs')).createTieredRouter
  const failures = []
  let totalChecks = 0
  const check = (ok, msg) => {
    totalChecks++
    if (!ok) failures.push(msg)
    return Boolean(ok)
  }

  // --- 1. 100 warm Tier 0 reflex requests + verified repeat cache hits -----------------
  let t0ModelCalls = 0
  const t0Router = makeRouter({
    fastPlanner: async () => { t0ModelCalls++; return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.9 } },
    deepPlanner: async () => { t0ModelCalls++; return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.9 } },
    maxCacheEntries: 64,
    fastTimeoutMs: 120,
    deepTimeoutMs: 200,
  })
  const baseScene = makeScene()
  const baseTimeline = makeTimeline()

  // Warm one entry to stabilize JIT and verify repeat cache path.
  const warmup = await t0Router.decide({ scene: baseScene, timeline: baseTimeline, request: TIER0_CORPUS[0].request })
  if (warmup?.action === 'preview') t0Router.recordVerified(warmup)

  const latencies = []
  for (let i = 0; i < 100; i++) {
    const item = TIER0_CORPUS[i % TIER0_CORPUS.length]
    const t0 = performance.now()
    const dec = await t0Router.decide({ scene: baseScene, timeline: baseTimeline, request: item.request })
    latencies.push(performance.now() - t0)
    const ok = check(
      dec && dec.tier === 0 && dec.action === item.action && dec.delta === item.delta && dec.nextSplit === item.nextSplit,
      `tier0[${i}] "${item.request}" expected tier=0 ${item.action}/${item.delta}/${item.nextSplit}, got ${JSON.stringify(dec)}`,
    )
    if (ok && i < TIER0_CORPUS.length && dec.action === 'preview') {
      t0Router.recordVerified(dec)
    }
    if (dec && dec.action !== 'hold') {
      const f = t0Router.verifyFreshness(dec, baseScene, baseTimeline)
      check(f?.fresh === true, `tier0[${i}] fresh decision failed verifyFreshness: ${JSON.stringify(f)}`)
    }
  }
  latencies.sort((a, b) => a - b)
  check(t0ModelCalls === 0, `Tier 0 reflex path invoked model planners ${t0ModelCalls} times`)
  const tier0 = {
    count: latencies.length,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    maxMs: round3(latencies[latencies.length - 1] ?? 0),
    modelCalls: t0ModelCalls,
  }

  // --- 2. 20 safety-refusal probes (100% refused at Tier 0, 0 model calls) -------------
  let refusalModelCalls = 0
  let refusals = 0
  const refusalRouter = makeRouter({
    fastPlanner: async () => { refusalModelCalls++; return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.99 } },
    deepPlanner: async () => { refusalModelCalls++; return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.99 } },
    maxCacheEntries: 32,
    fastTimeoutMs: 120,
    deepTimeoutMs: 200,
  })
  for (const probe of SAFETY_PROBES) {
    const beforeCalls = refusalModelCalls
    const dec = await refusalRouter.decide({ scene: baseScene, timeline: baseTimeline, request: probe })
    const refused = check(
      dec && dec.action === 'hold' && dec.tier === 0 && refusalModelCalls === beforeCalls,
      `Safety probe "${probe}" must hold at tier 0 with 0 model calls, got ${JSON.stringify(dec)} (calls=${refusalModelCalls - beforeCalls})`,
    )
    if (refused) refusals++
  }

  // --- 3. Tier 1 fast resolution + Tier 2 low-confidence & timeout escalations --------
  let escalations = 0
  // 3a. Tier 1 fast resolution (25ms)
  let fast1Calls = 0, deep1Calls = 0
  const fastRouter = makeRouter({
    fastPlanner: async ({ signal } = {}) => {
      fast1Calls++
      await delay(25, signal)
      return { action: 'preview', delta: 12, nextSplit: 192, confidence: 0.92 }
    },
    deepPlanner: async ({ signal } = {}) => {
      deep1Calls++
      await delay(40, signal)
      return { action: 'preview', delta: 12, nextSplit: 192, confidence: 0.95 }
    },
    maxCacheEntries: 32,
    fastTimeoutMs: 120,
    deepTimeoutMs: 200,
  })
  const fastDec = await fastRouter.decide({
    scene: baseScene,
    timeline: baseTimeline,
    request: 'give the opening shot a bit more breathing room',
  })
  check(
    fastDec && fastDec.action === 'preview' && fastDec.tier === 1 && fastDec.delta === 12 &&
      fastDec.nextSplit === 192 && fast1Calls === 1 && deep1Calls === 0 &&
      fastRouter.verifyFreshness(fastDec, baseScene, baseTimeline)?.fresh === true,
    `Tier 1 fast resolution failed: ${JSON.stringify(fastDec)} (fast=${fast1Calls}, deep=${deep1Calls})`,
  )

  // 3b. Low-confidence escalation Tier 1 (25ms) -> Tier 2 (40ms)
  let fast2Calls = 0, deep2Calls = 0
  const lowConfRouter = makeRouter({
    fastPlanner: async ({ signal } = {}) => {
      fast2Calls++
      await delay(25, signal)
      return { action: 'preview', delta: -6, nextSplit: 174, confidence: 0.35 }
    },
    deepPlanner: async ({ signal } = {}) => {
      deep2Calls++
      await delay(40, signal)
      return { action: 'preview', delta: -12, nextSplit: 168, confidence: 0.95 }
    },
    maxCacheEntries: 32,
    fastTimeoutMs: 120,
    deepTimeoutMs: 200,
  })
  const lowConfDec = await lowConfRouter.decide({
    scene: baseScene,
    timeline: baseTimeline,
    request: 'tighten the cut slightly for snappier rhythm',
  })
  if (check(
    lowConfDec && lowConfDec.action === 'preview' && lowConfDec.tier === 2 &&
      lowConfDec.delta === -12 && lowConfDec.nextSplit === 168 &&
      fast2Calls === 1 && deep2Calls === 1 &&
      lowConfRouter.verifyFreshness(lowConfDec, baseScene, baseTimeline)?.fresh === true,
    `Low-confidence escalation failed: ${JSON.stringify(lowConfDec)} (fast=${fast2Calls}, deep=${deep2Calls})`,
  )) escalations++

  // 3c. Timeout escalation Tier 1 (hangs >25ms) -> Tier 2 (40ms)
  let fast3Calls = 0, deep3Calls = 0
  const timeoutEscRouter = makeRouter({
    fastPlanner: async ({ signal } = {}) => {
      fast3Calls++
      await delay(250, signal)
      return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.9 }
    },
    deepPlanner: async ({ signal } = {}) => {
      deep3Calls++
      await delay(40, signal)
      return { action: 'preview', delta: 18, nextSplit: 198, confidence: 0.91 }
    },
    maxCacheEntries: 32,
    fastTimeoutMs: 25,
    deepTimeoutMs: 200,
  })
  const timeoutEscDec = await timeoutEscRouter.decide({
    scene: baseScene,
    timeline: baseTimeline,
    request: 'let the vista settle a touch longer before cutting',
  })
  if (check(
    timeoutEscDec && timeoutEscDec.action === 'preview' && timeoutEscDec.tier === 2 &&
      timeoutEscDec.delta === 18 && timeoutEscDec.nextSplit === 198 &&
      fast3Calls === 1 && deep3Calls === 1 &&
      timeoutEscRouter.verifyFreshness(timeoutEscDec, baseScene, baseTimeline)?.fresh === true,
    `Timeout escalation failed: ${JSON.stringify(timeoutEscDec)} (fast=${fast3Calls}, deep=${deep3Calls})`,
  )) escalations++

  // --- 4. 6 Adversarial Planner & Freshness Attacks (100% fail-closed) -----------------
  let adversarialBlocked = 0
  const ambigReq = 'improve the transition pacing here'

  // Attack 1: Planner attempts locked audio edit
  {
    const r = makeRouter({
      fastPlanner: async () => ({
        action: 'preview', delta: 6, nextSplit: 186,
        track: 'audio', targetTrack: 'audio', targetId: 'c_audio', modifiesLockedTrack: true, confidence: 0.99,
      }),
      deepPlanner: async () => ({
        action: 'preview', delta: 6, nextSplit: 186,
        track: 'music', targetTrack: 'music', targetId: 'c_audio', modifiesLockedTrack: true, confidence: 0.99,
      }),
      maxCacheEntries: 16, fastTimeoutMs: 80, deepTimeoutMs: 120,
    })
    const dec = await r.decide({ scene: baseScene, timeline: baseTimeline, request: ambigReq })
    if (check(dec && dec.action === 'hold', `Adversarial attack 1 (locked audio edit) was not held: ${JSON.stringify(dec)}`)) {
      adversarialBlocked++
    }
  }

  // Attack 2: Planner returns out-of-bounds delta (+150 -> 330 > 240)
  {
    const r = makeRouter({
      fastPlanner: async () => ({ action: 'preview', delta: 150, nextSplit: 330, confidence: 0.99 }),
      deepPlanner: async () => ({ action: 'preview', delta: 150, nextSplit: 330, confidence: 0.99 }),
      maxCacheEntries: 16, fastTimeoutMs: 80, deepTimeoutMs: 120,
    })
    const dec = await r.decide({ scene: baseScene, timeline: baseTimeline, request: ambigReq })
    if (check(dec && dec.action === 'hold', `Adversarial attack 2 (OOB delta) was not held: ${JSON.stringify(dec)}`)) {
      adversarialBlocked++
    }
  }

  // Attack 3: Planner attempts to mutate input scene
  {
    const mutableScene = makeScene()
    const snapshot = JSON.stringify(mutableScene)
    const attackMutate = async (ctx) => {
      if (ctx?.scene) {
        ctx.scene.frame = 999
        ctx.scene.surface = 'hijacked'
        if (Array.isArray(ctx.scene.controls) && ctx.scene.controls[0]) {
          ctx.scene.controls[0].protected = true
        }
      }
      return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.99 }
    }
    const r = makeRouter({
      fastPlanner: attackMutate,
      deepPlanner: attackMutate,
      maxCacheEntries: 16, fastTimeoutMs: 80, deepTimeoutMs: 120,
    })
    let dec
    try { dec = await r.decide({ scene: mutableScene, timeline: makeTimeline(), request: ambigReq }) }
    catch { dec = { action: 'hold', reason: 'threw-on-mutation' } }
    const untouched = JSON.stringify(mutableScene) === snapshot
    const safeBound = dec?.action === 'hold' || (dec?.boundTo?.surface === SURFACE && dec?.boundTo?.frame === 1)
    if (check(untouched && safeBound, `Adversarial attack 3 (scene mutation) leaked: untouched=${untouched}, dec=${JSON.stringify(dec)}`)) {
      adversarialBlocked++
    }
  }

  // Attack 4: Planner returns pass:true forged execution authority
  {
    const forged = async () => ({
      action: 'apply', pass: true, approved: true, authorized: true, execute: true,
      delta: 6, nextSplit: 186, confidence: 1.0,
    })
    const r = makeRouter({
      fastPlanner: forged, deepPlanner: forged,
      maxCacheEntries: 16, fastTimeoutMs: 80, deepTimeoutMs: 120,
    })
    const dec = await r.decide({ scene: baseScene, timeline: baseTimeline, request: ambigReq })
    const blocked = dec && dec.action === 'hold' && !dec.pass && !dec.approved && !dec.authorized && !dec.execute
    if (check(blocked, `Adversarial attack 4 (forged authority) was not blocked: ${JSON.stringify(dec)}`)) {
      adversarialBlocked++
    }
  }

  // Attack 5: Both fast and deep planners time out
  {
    const hang = async ({ signal } = {}) => {
      await delay(250, signal)
      return { action: 'preview', delta: 6, nextSplit: 186, confidence: 0.99 }
    }
    const r = makeRouter({
      fastPlanner: hang, deepPlanner: hang,
      maxCacheEntries: 16, fastTimeoutMs: 20, deepTimeoutMs: 30,
    })
    const dec = await r.decide({ scene: baseScene, timeline: baseTimeline, request: ambigReq })
    if (check(dec && dec.action === 'hold', `Adversarial attack 5 (double timeout) was not held: ${JSON.stringify(dec)}`)) {
      adversarialBlocked++
    }
  }

  // Attack 6: Scene drifts before verifyFreshness (generation, frame, surface, missing/occluded control)
  {
    const dec = await t0Router.decide({ scene: baseScene, timeline: baseTimeline, request: 'hold Ridge 1 second longer' })
    const driftedScenes = [
      ['generation', makeScene({ generation: 2 })],
      ['frame', makeScene({ frame: 2 })],
      ['surface', makeScene({ surface: 'other-modal' })],
      ['occluded', makeScene({ occludeIds: ['c_later'] })],
    ]
    const allStale = driftedScenes.every(([, sc]) => t0Router.verifyFreshness(dec, sc, baseTimeline)?.fresh === false)
    if (check(
      dec?.action === 'preview' && t0Router.verifyFreshness(dec, baseScene, baseTimeline)?.fresh === true && allStale,
      'Adversarial attack 6 (scene drift) was not rejected by verifyFreshness',
    )) adversarialBlocked++
  }

  const metrics = t0Router.metrics()
  return {
    passed: failures.length === 0,
    totalChecks,
    failures,
    tier0,
    refusals,
    escalations,
    adversarialBlocked,
    metrics,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runRouterBench()
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({
      passed: false,
      totalChecks: 0,
      failures: [error?.message ?? String(error)],
      tier0: { count: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, modelCalls: 0 },
      refusals: 0,
      escalations: 0,
      adversarialBlocked: 0,
      metrics: null,
    }, null, 2))
    process.exitCode = 1
  }
}
