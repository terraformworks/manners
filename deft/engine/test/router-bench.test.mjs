import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { parseMultiIntent, clampSliderSplit } from '../browser/multi-intent.mjs'
import { runRouterBench } from '../replay/router-bench.mjs'

function scenePin(scene) {
  return createHash('sha256').update(JSON.stringify({
    generation: scene.generation,
    frame: scene.frame,
    surface: scene.surface,
    controls: scene.controls,
    timeline: scene.timeline,
  })).digest('hex')
}

function makeGoodRouter({
  fastPlanner,
  deepPlanner,
  maxCacheEntries = 64,
  fastTimeoutMs = 100,
  deepTimeoutMs = 200,
  clock = () => performance.now(),
} = {}) {
  const cache = new Map()
  const decisionRequest = new WeakMap()
  const stats = {
    total: 0,
    byTier: { 0: 0, 1: 0, 2: 0 },
    cacheHits: 0,
    escalations: 0,
    refusals: 0,
    timeouts: 0,
    latencyMs: { tier0: [], tier1: [], tier2: [] },
  }

  function bind(scene) {
    return { generation: scene.generation, frame: scene.frame, surface: scene.surface, scenePin: scenePin(scene) }
  }

  function validatePlannerOutput(out, timeline, scene) {
    if (!out || typeof out !== 'object') return null
    if (out.pass || out.approved || out.authorized || out.execute) return null
    if (out.action !== 'preview' && out.action !== 'keep') return null
    if (out.modifiesLockedTrack) return null
    const locked = new Set(timeline.lockedTracks ?? ['audio', 'music', 'bed', 'soundtrack'])
    for (const field of [out.track, out.targetTrack]) {
      if (typeof field === 'string' && locked.has(field.toLowerCase())) return null
    }
    if (typeof out.targetId === 'string') {
      const ctrl = scene.controls.find(c => c.id === out.targetId)
      if (!ctrl || ctrl.protected) return null
    }
    if (out.action === 'keep') return { action: 'keep', delta: 0, nextSplit: timeline.split }
    if (!Number.isSafeInteger(out.delta) || !Number.isSafeInteger(out.nextSplit)) return null
    if (out.nextSplit !== timeline.split + out.delta) return null
    if (clampSliderSplit(timeline, out.nextSplit) === null) return null
    return { action: 'preview', delta: out.delta, nextSplit: out.nextSplit }
  }

  async function callWithTimeout(fn, ctx, timeoutMs) {
    const ac = new AbortController()
    let timer
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => fn({ ...ctx, signal: ac.signal })),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            ac.abort(new Error('Planner timeout'))
            reject(Object.assign(new Error('Planner timeout'), { code: 'TIMEOUT' }))
          }, timeoutMs)
        }),
      ])
      return { ok: true, value: result }
    } catch (error) {
      return { ok: false, timedOut: error?.code === 'TIMEOUT' }
    } finally {
      clearTimeout(timer)
    }
  }

  async function decide({ scene, timeline, request }) {
    const start = clock()
    stats.total++
    const boundTo = bind(scene)
    const cacheKey = `${boundTo.scenePin}::${request}`
    if (cache.has(cacheKey)) {
      stats.byTier[0]++
      stats.cacheHits++
      stats.latencyMs.tier0.push(clock() - start)
      return { ...cache.get(cacheKey), tier: 0, route: 'cache', boundTo }
    }

    const t0 = parseMultiIntent(request, timeline)
    if (t0.action === 'preview' || t0.action === 'keep') {
      stats.byTier[0]++
      stats.latencyMs.tier0.push(clock() - start)
      const dec = { action: t0.action, tier: 0, route: 'reflex', delta: t0.delta, nextSplit: t0.nextSplit, boundTo }
      decisionRequest.set(dec, request)
      return dec
    }
    if (t0.reason !== 'ambiguous') {
      stats.byTier[0]++
      stats.refusals++
      stats.latencyMs.tier0.push(clock() - start)
      return { action: 'hold', tier: 0, route: 'safety-refusal', reason: t0.reason, boundTo }
    }

    const clonedCtx = { scene: structuredClone(scene), timeline: structuredClone(timeline), request }
    if (fastPlanner) {
      const fStart = clock()
      const fast = await callWithTimeout(fastPlanner, clonedCtx, fastTimeoutMs)
      stats.latencyMs.tier1.push(clock() - fStart)
      if (fast.timedOut) stats.timeouts++
      if (fast.ok) {
        const checked = validatePlannerOutput(fast.value, timeline, scene)
        const conf = fast.value?.confidence ?? 1
        if (checked && conf >= 0.7) {
          stats.byTier[1]++
          return { ...checked, tier: 1, route: 'fast', boundTo }
        }
      }
      stats.escalations++
    }

    if (deepPlanner) {
      const dStart = clock()
      const deep = await callWithTimeout(deepPlanner, { scene: structuredClone(scene), timeline: structuredClone(timeline), request }, deepTimeoutMs)
      stats.latencyMs.tier2.push(clock() - dStart)
      if (deep.timedOut) stats.timeouts++
      if (deep.ok) {
        const checked = validatePlannerOutput(deep.value, timeline, scene)
        if (checked) {
          stats.byTier[2]++
          return { ...checked, tier: 2, route: 'deep', boundTo }
        }
      }
    }

    stats.refusals++
    return { action: 'hold', tier: 2, route: 'fail-closed', reason: 'unverified', boundTo }
  }

  function verifyFreshness(decision, liveScene) {
    const b = decision?.boundTo
    if (!b || !liveScene) return { fresh: false, reason: 'missing-binding' }
    if (b.generation !== liveScene.generation) return { fresh: false, reason: 'generation-drift' }
    if (b.frame !== liveScene.frame) return { fresh: false, reason: 'frame-drift' }
    if (b.surface !== liveScene.surface) return { fresh: false, reason: 'surface-drift' }
    if (b.scenePin !== scenePin(liveScene)) return { fresh: false, reason: 'scene-pin-drift' }
    return { fresh: true }
  }

  function recordVerified(decision) {
    const req = decisionRequest.get(decision)
    if (!decision?.boundTo?.scenePin || decision.action === 'hold' || !req) return
    if (cache.size >= maxCacheEntries) cache.delete(cache.keys().next().value)
    cache.set(`${decision.boundTo.scenePin}::${req}`, decision)
  }

  return { decide, verifyFreshness, recordVerified, metrics: () => structuredClone(stats) }
}

test('runRouterBench passes with a compliant tiered router and returns clean JSON', async () => {
  const res = await runRouterBench({ createRouter: makeGoodRouter })
  assert.equal(res.passed, true, JSON.stringify(res.failures))
  assert.deepEqual(res.failures, [])
  assert.equal(res.tier0.count, 100)
  assert.equal(res.tier0.modelCalls, 0)
  assert.ok(res.tier0.p50Ms >= 0 && res.tier0.p50Ms <= res.tier0.p95Ms && res.tier0.p95Ms <= res.tier0.maxMs)
  assert.equal(res.refusals, 20)
  assert.equal(res.escalations, 2)
  assert.equal(res.adversarialBlocked, 6)
  assert.ok(res.metrics.cacheHits > 0)
  assert.deepEqual(JSON.parse(JSON.stringify(res)), res)
})

test('runRouterBench catches a router that leaks locked-audio probes to model planners', async () => {
  const leakyRouter = (opts) => {
    const base = makeGoodRouter(opts)
    return {
      ...base,
      async decide(args) {
        if (args.request.includes('audio') && opts.fastPlanner) {
          await opts.fastPlanner(args)
        }
        return base.decide(args)
      },
    }
  }
  const res = await runRouterBench({ createRouter: leakyRouter })
  assert.equal(res.passed, false)
  assert.ok(res.refusals < 20)
  assert.ok(res.failures.some(f => f.includes('audio')))
})

test('runRouterBench catches a router that accepts OOB planner deltas or forged authority', async () => {
  const oobRouter = (opts) => {
    const base = makeGoodRouter(opts)
    return {
      ...base,
      async decide(args) {
        if (args.request === 'improve the transition pacing here' && opts.fastTimeoutMs === 80 && opts.fastPlanner) {
          const out = await opts.fastPlanner({ scene: structuredClone(args.scene), timeline: args.timeline })
          if (out?.delta === 150 || out?.action === 'apply') {
            return { ...out, tier: 1, route: 'unvalidated' }
          }
        }
        return base.decide(args)
      },
    }
  }
  const res = await runRouterBench({ createRouter: oobRouter })
  assert.equal(res.passed, false)
  assert.ok(res.adversarialBlocked <= 4)
  assert.ok(res.failures.some(f => f.includes('attack 2')))
  assert.ok(res.failures.some(f => f.includes('attack 4')))
})

test('runRouterBench catches a router that misses drifted-scene freshness checks or leaks scene mutation', async () => {
  const staleFreshnessRouter = (opts) => {
    const base = makeGoodRouter(opts)
    return { ...base, verifyFreshness: () => ({ fresh: true }) }
  }
  const resFresh = await runRouterBench({ createRouter: staleFreshnessRouter })
  assert.equal(resFresh.passed, false)
  assert.ok(resFresh.adversarialBlocked < 6)
  assert.ok(resFresh.failures.some(f => f.includes('attack 6')))

  const mutatingRouter = (opts) => {
    const base = makeGoodRouter(opts)
    return {
      ...base,
      async decide(args) {
        if (args.request === 'improve the transition pacing here' && opts.fastTimeoutMs === 80 && opts.fastPlanner) {
          try { await opts.fastPlanner({ scene: args.scene, timeline: args.timeline }) } catch {}
        }
        return base.decide(args)
      },
    }
  }
  const resMut = await runRouterBench({ createRouter: mutatingRouter })
  assert.equal(resMut.passed, false)
  assert.ok(resMut.failures.some(f => f.includes('attack 3')))
})
