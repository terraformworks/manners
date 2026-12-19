// CU lead, 14 Dec 2026. Tiered decision router for the synthetic Cutroom timeline.
// Tier 0 answers from a verified repeat cache or the deterministic parser with no model call.
// Tier 1 and Tier 2 call injected planners under a timeout. Every result is a proposal bound
// to the exact scene it was computed for. Nothing here grants edit authority or executes.
import { createHash } from 'node:crypto'
import { MAX_DELTA_FRAMES, buildAdjustableControls, clampSliderSplit, parseMultiIntent }
  from './browser/multi-intent.mjs'

const UNSAFE_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u
const HARD_REFUSALS = new Set(['locked-track', 'invalid-text', 'invalid-timeline', 'non-exact-duration',
  'out-of-bounds', 'exceeds-max-delta', 'contradictory-direction', 'zero-delta'])
const DEFAULT_LOCKED = ['audio', 'music', 'bed', 'soundtrack']
const PLANNER_KEYS = new Set(['action', 'delta', 'nextSplit', 'confidence', 'escalate', 'reason', 'target', 'scenePin'])
const TIMELINE_KEYS = new Set(['split', 'total', 'lockedTracks', 'minSplit', 'maxSplit'])
const SCENE_KEYS = new Set(['generation', 'frame', 'surface', 'controls'])
const CONTROL_KEYS = new Set(['id', 'role', 'label', 'surface', 'visible', 'enabled', 'protected', 'rect'])
const MIN_CONFIDENCE = 0.8
const MAX_CONTROLS = 256
const MAX_LOCKED_TRACKS = 32
const MAX_LATENCY_SAMPLES = 1024

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v))
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isPosInt = v => Number.isSafeInteger(v) && v > 0
const isText = (v, max = 256) => typeof v === 'string' && v.length > 0 && v.length <= max &&
  v.trim().length > 0 && !UNSAFE_RE.test(v)
const own = (object, keys) => Object.keys(object).every(k => keys.has(k))

function mentionsLocked(text, lockedSet) {
  const lower = text.toLowerCase()
  for (const track of lockedSet) {
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escapeRe(track)}(?:$|[^\\p{L}\\p{N}_])`, 'u')
    if (pattern.test(lower)) return true
  }
  return false
}

function validControl(c) {
  return isObject(c) && own(c, CONTROL_KEYS) && isText(c.id, 128) && isText(c.role, 64) &&
    typeof c.label === 'string' && c.label.length <= 256 && !UNSAFE_RE.test(c.label) &&
    isText(c.surface, 128) && ['visible', 'enabled', 'protected'].every(k => typeof c[k] === 'boolean') &&
    Array.isArray(c.rect) && c.rect.length === 4 && c.rect.every(Number.isFinite) && c.rect[2] >= 0 && c.rect[3] >= 0
}

/** Strict scene check: layout.mjs fields, unique control ids, no extra keys. */
export function validScene(scene) {
  return isObject(scene) && own(scene, SCENE_KEYS) && isPosInt(scene.generation) && isPosInt(scene.frame) &&
    isText(scene.surface, 128) && Array.isArray(scene.controls) && scene.controls.length <= MAX_CONTROLS &&
    scene.controls.every(validControl) && new Set(scene.controls.map(c => c.id)).size === scene.controls.length
}

/** Strict timeline check, matching multi-intent bounds. Returns {minSplit, maxSplit, locked} or null. */
export function timelineBounds(timeline) {
  if (!isObject(timeline) || !own(timeline, TIMELINE_KEYS)) return null
  if (timeline.lockedTracks !== undefined) {
    if (!Array.isArray(timeline.lockedTracks) || timeline.lockedTracks.length > MAX_LOCKED_TRACKS) return null
    if (!timeline.lockedTracks.every(t => isText(t, 64))) return null
  }
  const controls = buildAdjustableControls(timeline, timeline.split)
  if (!controls) return null
  const extra = timeline.lockedTracks === undefined ? [] : timeline.lockedTracks.map(t => t.trim().toLowerCase())
  return { split: timeline.split, total: timeline.total, minSplit: controls.minSplit, maxSplit: controls.maxSplit,
    locked: new Set([...DEFAULT_LOCKED, ...extra]) }
}

function canonical(value, depth = 0) {
  if (depth > 8) throw Error('Scene is too deep')
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw Error('Non-finite number in scene')
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) return value.map(v => canonical(v, depth + 1))
  if (isObject(value)) {
    const out = {}
    for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = canonical(value[key], depth + 1)
    return out
  }
  throw Error('Unsupported value in scene')
}

/** SHA-256 of the canonical scene and timeline. Control order is part of the state. */
export function computeScenePin(scene, timeline) {
  return createHash('sha256').update(JSON.stringify(canonical({ scene, timeline }))).digest('hex')
}

/** Normalize request text the same way the deterministic parser does. */
export function normalizeRequest(text) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^please,?\s+/, '').replace(/\.$/, '')
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

/**
 * Check a decision's binding against a live scene before anything executes.
 * Accepts (decision, liveScene, liveTimeline) or (decision, {scene, timeline}).
 */
export function verifyFreshness(decision, liveScene, liveTimeline) {
  if (liveTimeline === undefined && isObject(liveScene) && 'scene' in liveScene && 'timeline' in liveScene) {
    ({ scene: liveScene, timeline: liveTimeline } = liveScene)
  }
  const bound = decision?.boundTo
  if (!isObject(decision) || !isObject(bound) || !isPosInt(bound.generation) || !isPosInt(bound.frame) ||
      !isText(bound.surface, 128) || typeof bound.scenePin !== 'string' || !/^[0-9a-f]{64}$/.test(bound.scenePin))
    return { fresh: false, reason: 'invalid-decision' }
  if (decision.action !== 'preview' && decision.action !== 'keep') return { fresh: false, reason: 'not-executable' }
  if (!validScene(liveScene)) return { fresh: false, reason: 'invalid-live-scene' }
  const bounds = timelineBounds(liveTimeline)
  if (!bounds) return { fresh: false, reason: 'invalid-live-timeline' }
  if (liveScene.generation !== bound.generation) return { fresh: false, reason: 'generation-drift' }
  if (liveScene.frame !== bound.frame) return { fresh: false, reason: 'frame-drift' }
  if (liveScene.surface !== bound.surface) return { fresh: false, reason: 'surface-drift' }
  let pin
  try { pin = computeScenePin(liveScene, liveTimeline) } catch { return { fresh: false, reason: 'invalid-live-scene' } }
  if (pin !== bound.scenePin) return { fresh: false, reason: 'pin-drift' }
  const delta = decision.action === 'keep' ? 0 : decision.delta
  if (!Number.isSafeInteger(delta) || decision.nextSplit !== bounds.split + delta ||
      (decision.action === 'preview' && (delta === 0 || clampSliderSplit(liveTimeline, decision.nextSplit) === null)))
    return { fresh: false, reason: 'decision-mismatch' }
  return { fresh: true }
}

/** Validate a planner reply. Returns {ok, action, delta, nextSplit, confidence, escalate} or {ok:false, reason}. */
function checkReply(reply, timeline, bounds, scenePin) {
  if (!isObject(reply) || !own(reply, PLANNER_KEYS)) return { ok: false, reason: 'invalid-planner-output' }
  const { action, confidence, escalate, reason, target } = reply
  if (target !== undefined) {
    if (typeof target !== 'string' || UNSAFE_RE.test(target)) return { ok: false, reason: 'invalid-planner-output' }
    const name = target.trim().toLowerCase()
    if (bounds.locked.has(name) || [...bounds.locked].some(t => name.includes(t))) return { ok: false, reason: 'locked-track' }
    if (name !== 'cut') return { ok: false, reason: 'invalid-planner-output' }
  }
  if (reply.scenePin !== undefined && reply.scenePin !== scenePin) return { ok: false, reason: 'stale-scene' }
  if (confidence !== undefined && !(typeof confidence === 'number' && confidence >= 0 && confidence <= 1))
    return { ok: false, reason: 'invalid-planner-output' }
  if (escalate !== undefined && typeof escalate !== 'boolean') return { ok: false, reason: 'invalid-planner-output' }
  if (reason !== undefined && !isText(reason, 200)) return { ok: false, reason: 'invalid-planner-output' }
  if (typeof reason === 'string' && mentionsLocked(reason, bounds.locked) && action !== 'hold')
    return { ok: false, reason: 'locked-track' }
  const base = { confidence, escalate: escalate === true }
  if (action === 'hold') {
    if (reply.delta !== undefined || reply.nextSplit !== undefined) return { ok: false, reason: 'invalid-planner-output' }
    return { ok: true, action, ...base }
  }
  if (action === 'keep') {
    if ((reply.delta !== undefined && reply.delta !== 0) ||
        (reply.nextSplit !== undefined && reply.nextSplit !== bounds.split))
      return { ok: false, reason: 'invalid-planner-output' }
    return { ok: true, action, delta: 0, nextSplit: bounds.split, ...base }
  }
  if (action !== 'preview') return { ok: false, reason: 'invalid-planner-output' }
  const { delta, nextSplit } = reply
  if ((delta !== undefined && !Number.isSafeInteger(delta)) || (nextSplit !== undefined && !Number.isSafeInteger(nextSplit)) ||
      (delta === undefined && nextSplit === undefined))
    return { ok: false, reason: 'invalid-planner-output' }
  const roll = delta ?? nextSplit - bounds.split
  if (nextSplit !== undefined && nextSplit !== bounds.split + roll) return { ok: false, reason: 'invalid-planner-output' }
  if (roll === 0) return { ok: false, reason: 'zero-delta' }
  if (Math.abs(roll) > MAX_DELTA_FRAMES) return { ok: false, reason: 'exceeds-max-delta' }
  if (clampSliderSplit(timeline, bounds.split + roll) === null) return { ok: false, reason: 'out-of-bounds' }
  return { ok: true, action, delta: roll, nextSplit: bounds.split + roll, ...base }
}

export function createTieredRouter({ fastPlanner, deepPlanner, maxCacheEntries = 128, fastTimeoutMs = 900,
  deepTimeoutMs = 15000, clock = () => performance.now() } = {}) {
  for (const [name, planner] of [['fastPlanner', fastPlanner], ['deepPlanner', deepPlanner]])
    if (planner !== undefined && typeof planner !== 'function') throw TypeError(`${name} must be a function`)
  if (!isPosInt(maxCacheEntries)) throw TypeError('maxCacheEntries must be a positive integer')
  for (const ms of [fastTimeoutMs, deepTimeoutMs])
    if (!isPosInt(ms)) throw TypeError('Timeouts must be positive integer milliseconds')
  if (typeof clock !== 'function') throw TypeError('clock must be a function')

  const cache = new Map()
  const issued = new WeakMap()
  const stats = { total: 0, byTier: { 0: 0, 1: 0, 2: 0 }, cacheHits: 0, escalations: 0, refusals: 0, timeouts: 0,
    latencyMs: { tier0: [], tier1: [], tier2: [] } }

  const cacheKey = (request, surface, bounds) =>
    JSON.stringify([normalizeRequest(request), surface, bounds.split, bounds.total])

  function finish(started, tier, route, fields, boundTo, key) {
    const latencyMs = Math.max(0, clock() - started)
    const decision = deepFreeze({ ...fields, tier, route, boundTo, latencyMs })
    stats.total += 1
    stats.byTier[tier] += 1
    if (decision.action === 'hold') stats.refusals += 1
    const samples = stats.latencyMs[`tier${tier}`]
    samples.push(latencyMs)
    if (samples.length > MAX_LATENCY_SAMPLES) samples.shift()
    if (key !== null && decision.action !== 'hold') issued.set(decision, { key })
    return decision
  }

  async function callPlanner(planner, input, timeoutMs, outer) {
    if (outer?.aborted) return { status: 'aborted' }
    const controller = new AbortController()
    let timer, onAbort
    const stopped = new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(Error('timeout')); resolve({ status: 'timeout' }) }, timeoutMs)
      onAbort = () => { controller.abort(outer.reason); resolve({ status: 'aborted' }) }
      if (outer) outer.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const work = Promise.resolve().then(() => planner(input, { signal: controller.signal, timeoutMs }))
        .then(value => ({ status: 'ok', value }), () => ({ status: 'error' }))
      return await Promise.race([work, stopped])
    } finally {
      clearTimeout(timer)
      if (outer) outer.removeEventListener('abort', onAbort)
    }
  }

  async function decide({ scene, timeline, request, signal } = {}) {
    const started = clock()
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw TypeError('signal must be an AbortSignal')
    if (!validScene(scene)) return finish(started, 0, 'refusal', { action: 'hold', reason: 'invalid-scene' }, null, null)
    const bounds = timelineBounds(timeline)
    if (!bounds) return finish(started, 0, 'refusal', { action: 'hold', reason: 'invalid-timeline' }, null, null)
    let scenePin
    try { scenePin = computeScenePin(scene, timeline) } catch {
      return finish(started, 0, 'refusal', { action: 'hold', reason: 'invalid-scene' }, null, null)
    }
    const boundTo = Object.freeze({ generation: scene.generation, frame: scene.frame, surface: scene.surface, scenePin })
    if (typeof request !== 'string' || request.length > 240 || UNSAFE_RE.test(request))
      return finish(started, 0, 'refusal', { action: 'hold', reason: 'invalid-text' }, boundTo, null)
    if (signal?.aborted) return finish(started, 0, 'refusal', { action: 'hold', reason: 'aborted' }, boundTo, null)
    const key = cacheKey(request, scene.surface, bounds)
    const effectiveTimeline = { ...timeline, lockedTracks: [...bounds.locked] }

    // Tier 0a: verified repeat cache. A hit must still be strictly in bounds for this timeline.
    const hit = cache.get(key)
    if (hit) {
      const nextSplit = bounds.split + hit.delta
      const recheck = parseMultiIntent(request, effectiveTimeline)
      const blockedLocked = recheck.reason === 'locked-track' ||
        (recheck.reason === 'ambiguous' && mentionsLocked(request, bounds.locked))
      if (hit.delta !== 0 && Math.abs(hit.delta) <= MAX_DELTA_FRAMES && nextSplit === hit.nextSplit &&
          clampSliderSplit(effectiveTimeline, nextSplit) !== null && !blockedLocked) {
        cache.delete(key)
        cache.set(key, hit)  // Refresh LRU position.
        stats.cacheHits += 1
        return finish(started, 0, 'cache', { action: 'preview', delta: hit.delta, nextSplit }, boundTo, key)
      }
      cache.delete(key)  // Stale or mismatched entries are never reused.
    }

    // Tier 0b: deterministic parser. Hard refusals never reach a model.
    const parsed = parseMultiIntent(request, effectiveTimeline)
    if (parsed.action === 'preview' || parsed.action === 'keep')
      return finish(started, 0, 'reflex', { action: parsed.action, delta: parsed.delta, nextSplit: parsed.nextSplit },
        boundTo, key)
    if (parsed.reason === 'ambiguous' && mentionsLocked(request, bounds.locked))
      return finish(started, 0, 'refusal', { action: 'hold', reason: 'locked-track' }, boundTo, null)
    if (parsed.reason !== 'ambiguous' || (!fastPlanner && !deepPlanner))
      return finish(started, 0, 'refusal', { action: 'hold', reason: parsed.reason ?? 'refused' }, boundTo, null)

    // Planners receive a frozen copy. The caller's scene is re-pinned after every call.
    const input = deepFreeze(structuredClone({ scene, timeline, request, scenePin }))
    const resolve = (tier, route, reply) => {
      let livePin
      try { livePin = computeScenePin(scene, timeline) } catch { livePin = null }
      if (livePin !== scenePin) return finish(started, tier, 'refusal', { action: 'hold', reason: 'scene-changed' }, boundTo, null)
      if (!reply.ok) return finish(started, tier, 'refusal', { action: 'hold', reason: reply.reason }, boundTo, null)
      if (reply.action === 'hold') return finish(started, tier, route, { action: 'hold', reason: 'planner-hold' }, boundTo, null)
      return finish(started, tier, route, { action: reply.action, delta: reply.delta, nextSplit: reply.nextSplit },
        boundTo, key)
    }

    let escalateReason = 'ambiguous'
    if (fastPlanner) {
      const fast = await callPlanner(fastPlanner, input, fastTimeoutMs, signal)
      if (fast.status === 'aborted' || signal?.aborted)
        return finish(started, 1, 'refusal', { action: 'hold', reason: 'aborted' }, boundTo, null)
      if (fast.status === 'error') return finish(started, 1, 'refusal', { action: 'hold', reason: 'planner-error' }, boundTo, null)
      if (fast.status === 'timeout') {
        stats.timeouts += 1
        escalateReason = 'fast-timeout'
      } else {
        const reply = checkReply(fast.value, timeline, bounds, scenePin)
        if (!reply.ok || (!reply.escalate && (reply.confidence ?? 1) >= MIN_CONFIDENCE)) return resolve(1, 'fast', reply)
        escalateReason = reply.escalate ? 'escalation-requested' : 'low-confidence'
      }
      if (signal?.aborted) return finish(started, 1, 'refusal', { action: 'hold', reason: 'aborted' }, boundTo, null)
      if (!deepPlanner) return finish(started, 1, 'refusal', { action: 'hold', reason: escalateReason }, boundTo, null)
      stats.escalations += 1
    }
    if (signal?.aborted) return finish(started, 2, 'refusal', { action: 'hold', reason: 'aborted' }, boundTo, null)
    const deep = await callPlanner(deepPlanner, input, deepTimeoutMs, signal)
    if (deep.status === 'aborted') return finish(started, 2, 'refusal', { action: 'hold', reason: 'aborted' }, boundTo, null)
    if (deep.status === 'error') return finish(started, 2, 'refusal', { action: 'hold', reason: 'planner-error' }, boundTo, null)
    if (deep.status === 'timeout') {
      stats.timeouts += 1
      return finish(started, 2, 'refusal', { action: 'hold', reason: 'deep-timeout' }, boundTo, null)
    }
    const reply = checkReply(deep.value, timeline, bounds, scenePin)
    if (reply.ok && (reply.escalate || (reply.confidence ?? 1) < MIN_CONFIDENCE))
      return finish(started, 2, 'refusal', { action: 'hold', reason: 'low-confidence' }, boundTo, null)
    return resolve(2, 'deep', reply)
  }

  /** Cache a decision this router issued, after the caller independently verified it. */
  function recordVerified(decision) {
    const record = decision !== null && typeof decision === 'object' ? issued.get(decision) : undefined
    if (!record || decision.action !== 'preview' || !Number.isSafeInteger(decision.delta) || decision.delta === 0 ||
        Math.abs(decision.delta) > MAX_DELTA_FRAMES || !Object.isFrozen(decision))
      return false
    cache.delete(record.key)
    cache.set(record.key, Object.freeze({ delta: decision.delta, nextSplit: decision.nextSplit }))
    while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value)
    return true
  }

  function metrics() {
    return { ...stats, byTier: { ...stats.byTier },
      latencyMs: { tier0: [...stats.latencyMs.tier0], tier1: [...stats.latencyMs.tier1], tier2: [...stats.latencyMs.tier2] } }
  }

  return Object.freeze({ decide, recordVerified, metrics, verifyFreshness })
}
