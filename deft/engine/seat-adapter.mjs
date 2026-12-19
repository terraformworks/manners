// Track AE, 14 Dec 2026. Negotiated 8-verb seat compatibility adapter (architecture/spec/migration.md).
// Legacy and new execution paths share ONE Lease and ONE durable Journal. Rollout order: read-only
// observation and shadow proposals first; new execution only in 'active' mode behind a capability flag.
// Rollback: stop admission, fence the generation, drain in-flight acts, keep every disputed pending
// effect held, turn off new execution, and re-arm the legacy worker only after journal and receipt
// readability are proven.
// Wave 17 hardening (14 Dec 2026): SA-1..SA-7 from the cross-provider audit.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const SEAT_VERBS = Object.freeze(['hello', 'health', 'arm', 'observe', 'gate', 'act', 'interrupt', 'disarm'])
export const PROTOCOL_VERSION = 2
const PLATFORMS = new Set(['macos', 'linux', 'windows', 'browser', 'synthetic'])
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/
const MAX_DRAIN_MS = 60_000

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value)) deepFreeze(inner)
  }
  return value
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

function canonical(value, depth = 0) {
  if (depth > 16) throw new RangeError('Proposal is too deep')
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('Non-finite number in proposal')
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) {
    const out = []
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) throw new TypeError('Sparse array in proposal')  // SA-6
      out.push(canonical(value[i], depth + 1))
    }
    return out
  }
  // Only plain objects: Date, Map, Set, RegExp and class instances would all hash like {} (SA-6).
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = canonical(value[key], depth + 1)
    return out
  }
  throw new TypeError('Unsupported value in proposal')
}

/** Stable digest of an effect proposal; the journal binds effectId to it. */
export function proposalDigest(proposal) {
  return createHash('sha256').update(JSON.stringify(['seat-effect-v1', canonical(proposal)])).digest('hex')
}

const isProtected = (proposal, scene) => {
  if (proposal?.protected === true || proposal?.target?.protected === true || proposal?.effect === 'send') return true
  const targetId = proposal?.targetId ?? proposal?.target?.id
  return Array.isArray(scene?.controls) && targetId !== undefined &&
    scene.controls.some(c => c?.id === targetId && c?.protected === true)
}

export function createSeatAdapter({ seatId, platform, capabilities = {}, lease, journal, journalPath, mode = 'shadow',
  capabilityFlag = false, handlers = {}, clock = () => Date.now() } = {}) {
  if (typeof seatId !== 'string' || !ID_RE.test(seatId)) throw new TypeError('seatId is invalid')
  if (!PLATFORMS.has(platform)) throw new TypeError('platform is invalid')
  if (capabilities === null || typeof capabilities !== 'object') throw new TypeError('capabilities must be an object')
  for (const method of ['acquire', 'valid', 'renew', 'fence', 'rearm', 'release'])
    if (typeof lease?.[method] !== 'function') throw new TypeError('lease must be a lease.mjs Lease')
  for (const method of ['claim', 'status', 'verify'])
    if (typeof journal?.[method] !== 'function') throw new TypeError('journal must be a journal.mjs Journal')
  if (journalPath !== undefined && (typeof journalPath !== 'string' || !journalPath)) throw new TypeError('journalPath is invalid')
  if (mode !== 'shadow' && mode !== 'active') throw new TypeError("mode must be 'shadow' or 'active'")
  if (typeof capabilityFlag !== 'boolean') throw new TypeError('capabilityFlag must be a boolean')
  if (handlers === null || typeof handlers !== 'object') throw new TypeError('handlers must be an object')
  if (typeof clock !== 'function') throw new TypeError('clock must be a function')

  const caps = Object.freeze({ observe: capabilities.observe === true, gate: capabilities.gate === true,
    act: capabilities.act === true })
  const has = name => typeof handlers[name] === 'function'
  // fenced: this adapter knows the shared lease is fenced (interrupt, rollback, detected expiry) and
  // will not clear it without an explicit arm({ rearm: true }) (SA-3).
  const state = { mode, capabilityFlag, admissionOpen: true, rollbackInProgress: false, generation: 1, token: null,
    owner: null, fenced: false, handlerCalls: { act: 0, observe: 0, health: 0, interrupt: 0 } }
  const pending = new Map()  // effectId -> digest, claimed here and not verified
  const inFlightActs = new Set()  // { controller, settled } for every act() awaiting its handler (SA-1)

  const done = value => deepFreeze(value)
  const refuse = (reason, extra = {}) => done({ ok: false, reason, ...extra })

  /** Detect a lost token (expiry, foreign fence): bump the generation so its epoch can never be replayed. */
  function syncLease() {
    if (state.token !== null && !lease.valid(state.token)) {
      state.token = null
      state.owner = null
      state.generation += 1
      state.fenced = true
    }
  }
  const armed = () => { syncLease(); return state.token !== null }

  function abortInFlight(reason) {
    for (const flight of inFlightActs) flight.controller.abort(new Error(reason))
  }

  /** Every claimed-but-unverified effect: durable rows from the journal file plus this process's claims. */
  function heldEffects() {
    const held = new Map()
    if (journalPath) {
      // Read-only (never creates a file at a typo path) and patient with concurrent WAL writers (SA-5).
      const db = new DatabaseSync(journalPath, { readOnly: true })
      try {
        db.exec('PRAGMA busy_timeout = 3000;')
        for (const row of db.prepare('SELECT id, digest FROM attempts WHERE verified=0 ORDER BY id').all())
          held.set(row.id, row.digest)
      } finally { db.close() }
    }
    for (const [effectId, digest] of pending) {
      if (journal.status(effectId, digest) === 'uncertain') held.set(effectId, digest)
      else pending.delete(effectId)
    }
    return [...held].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([effectId, digest]) => ({ effectId, digest, status: 'held' }))
  }

  function supported() {
    return {
      hello: true, health: has('health'), arm: true, observe: caps.observe && has('observe'), gate: caps.gate,
      act: caps.act && has('act'), interrupt: true, disarm: true,
    }
  }

  async function hello() {
    const support = supported()
    return done({ ok: true, protocolVersion: PROTOCOL_VERSION, seatId, platform, mode: state.mode,
      capabilityFlag: state.capabilityFlag, supportedVerbs: SEAT_VERBS.filter(v => support[v]),
      unsupportedCapabilities: SEAT_VERBS.filter(v => !support[v]) })
  }

  async function health() {
    if (!has('health')) return refuse('unsupported')
    let report
    try {
      state.handlerCalls.health += 1
      report = await handlers.health()
    } catch { return refuse('health-check-failed') }
    let disputedPendingCount
    try { disputedPendingCount = heldEffects().length } catch { return refuse('journal-unreadable') }
    const isArmed = armed()
    return done({ ok: true, ready: report?.ready === true && state.admissionOpen, generation: state.generation,
      armed: isArmed, fenced: state.fenced, admissionOpen: state.admissionOpen, disputedPendingCount, mode: state.mode,
      capabilityFlag: state.capabilityFlag, inFlight: inFlightActs.size, checkedAt: clock() })
  }

  async function arm({ owner, generation, rearm = false } = {}) {
    if (!state.admissionOpen || state.rollbackInProgress) return refuse('admission-closed')
    if (typeof owner !== 'string' || !ID_RE.test(owner)) return refuse('invalid-owner')
    if (typeof rearm !== 'boolean') return refuse('invalid-rearm')
    if (generation !== undefined && (!Number.isSafeInteger(generation) || generation < state.generation))
      return refuse('stale-generation', { generation: state.generation })
    if (armed()) return refuse('already-armed', { generation: state.generation })
    // A fence is cleared only by an explicit re-arm, never as a side effect of arming (SA-3).
    if (state.fenced && !rearm) return refuse('lease-fenced', { generation: state.generation })
    if (rearm) lease.rearm()
    const token = lease.acquire(owner)
    if (!token) return refuse('lease-busy')
    // Every acquisition is a new epoch: scenes and approvals from earlier leases cannot replay (SA-3).
    state.generation = Math.max(state.generation + 1, generation ?? 0)
    state.token = token
    state.owner = owner
    state.fenced = false
    return done({ ok: true, token, generation: state.generation, owner })
  }

  async function observe(params = {}) {
    if (!caps.observe || !has('observe')) return refuse('unsupported')
    const generation = state.generation
    let observation
    try {
      state.handlerCalls.observe += 1
      observation = structuredClone(await handlers.observe(params))
    } catch { return refuse('observe-failed') }
    if (generation !== state.generation) return refuse('generation-changed')
    return done({ ok: true, readOnly: true, generation, armed: armed(), observation })
  }

  async function gate({ effectId, proposal, scene, approval } = {}) {
    if (!caps.gate) return refuse('unsupported')
    const reasons = []
    let digest = null, journalStatus = null
    if (typeof effectId !== 'string' || !ID_RE.test(effectId)) reasons.push('invalid-effect-id')
    if (!isPlainObject(proposal)) reasons.push('invalid-proposal')
    else {
      try { digest = proposalDigest(proposal) } catch { reasons.push('invalid-proposal') }
    }
    if (!armed()) reasons.push('lease-invalid')
    if (scene !== undefined && scene?.generation !== state.generation) reasons.push('generation-mismatch')
    if (isProtected(proposal, scene)) reasons.push('protected-target')
    if (approval !== undefined &&
        (approval?.effectId !== effectId || approval?.generation !== state.generation || approval?.digest !== digest))
      reasons.push('approval-mismatch')
    if (digest && !reasons.includes('invalid-effect-id')) {
      try {
        journalStatus = journal.status(effectId, digest)
        if (journalStatus === 'uncertain') reasons.push('disputed-pending-held')
        if (journalStatus === 'conflict') reasons.push('effect-id-conflict')
        if (journalStatus === 'verified') reasons.push('already-committed')
      } catch { reasons.push('journal-unreadable') }  // SA-7
    }
    if (!state.admissionOpen) reasons.push('admission-closed')
    if (has('gate')) {
      try {
        const extra = await handlers.gate({ effectId, proposal: structuredClone(proposal), generation: state.generation })
        if (extra?.allowed === false) reasons.push(typeof extra.reason === 'string' ? extra.reason : 'handler-refused')
      } catch { reasons.push('gate-handler-failed') }
    }
    const executable = state.mode === 'active' && state.capabilityFlag && caps.act && has('act')
    return done({ ok: true, allowed: reasons.length === 0, shadow: !executable,
      wouldExecute: executable && reasons.length === 0 && journalStatus === 'missing', reasons, digest, journalStatus,
      generation: state.generation })
  }

  async function act({ effectId, token, generation, proposal, digest, scene, approval } = {}) {
    if (!caps.act || !has('act')) return refuse('unsupported')
    if (!state.admissionOpen || state.rollbackInProgress) return refuse('admission-closed')
    if (state.mode !== 'active' || !state.capabilityFlag) return refuse('shadow-mode-only')
    syncLease()
    if (token === undefined || token !== state.token || !lease.valid(token) || generation !== state.generation)
      return refuse('lease-invalid')
    if (typeof effectId !== 'string' || !ID_RE.test(effectId)) return refuse('invalid-effect-id')
    if (!isPlainObject(proposal)) return refuse('invalid-proposal')  // SA-2
    let expected
    try { expected = proposalDigest(proposal) } catch { return refuse('invalid-proposal') }
    if (digest !== undefined && digest !== expected) return refuse('digest-mismatch')
    // The scene the caller acted on must be this generation's, and its protected controls bind (SA-2).
    if (scene !== undefined && (!isPlainObject(scene) || scene.generation !== state.generation)) return refuse('stale-scene')
    if (approval !== undefined &&
        (approval?.effectId !== effectId || approval?.generation !== generation || approval?.digest !== expected))
      return refuse('approval-mismatch')
    if (isProtected(proposal, scene)) return refuse('protected-target')

    let prior
    try { prior = journal.status(effectId, expected) } catch { return refuse('journal-unreadable') }  // SA-7
    if (prior === 'verified') return done({ ok: true, status: 'already-committed', duplicatePrevented: true, effectId })
    if (prior === 'uncertain') return done({ ok: false, status: 'held', reason: 'disputed-pending-held', effectId })
    if (prior === 'conflict') return refuse('effect-id-conflict', { status: 'refused', effectId })

    // Durable claim before any side effect. From here on the effect is never retried automatically.
    let claim
    try { claim = journal.claim(effectId, expected) } catch {
      return done({ ok: false, status: 'held', reason: 'journal-error', effectId })
    }
    if (claim === 'verified') return done({ ok: true, status: 'already-committed', duplicatePrevented: true, effectId })
    if (claim !== 'claimed') return done({ ok: false, status: 'held', reason: 'disputed-pending-held', effectId })
    pending.set(effectId, expected)

    const controller = new AbortController()
    let finish
    const flight = { controller, settled: new Promise(resolve => { finish = resolve }) }
    inFlightActs.add(flight)
    try {
      let receipt
      try {
        state.handlerCalls.act += 1
        receipt = await handlers.act({ effectId, proposal: structuredClone(proposal), generation, digest: expected,
          signal: controller.signal })
      } catch {
        return done({ ok: false, status: 'held', reason: 'act-failed-unverified', effectId })
      }
      // Interrupt or rollback while the handler ran: the receipt cannot clear the hold (SA-1).
      if (controller.signal.aborted || generation !== state.generation || !state.admissionOpen ||
          state.rollbackInProgress || token !== state.token || !lease.valid(token)) {
        return done({ ok: false, status: 'held', reason: 'generation-fenced', effectId })
      }
      if (receipt?.verified !== true || receipt?.effectId !== effectId ||
          (receipt.digest !== undefined && receipt.digest !== expected) ||
          (receipt.generation !== undefined && receipt.generation !== generation)) {
        return done({ ok: false, status: 'held', reason: 'receipt-unverified', effectId })
      }
      try { journal.verify(effectId, expected) } catch {
        return done({ ok: false, status: 'held', reason: 'journal-error', effectId })  // SA-7
      }
      pending.delete(effectId)
      return done({ ok: true, status: 'committed', effectId, digest: expected, generation,
        receipt: structuredClone(receipt) })
    } finally {
      inFlightActs.delete(flight)
      finish()
    }
  }

  async function interrupt({ reason = 'interrupt' } = {}) {
    abortInFlight('interrupted')
    lease.fence()
    state.generation += 1
    state.token = null
    state.owner = null
    state.fenced = true
    let handlerOk = null
    if (has('interrupt')) {
      try {
        state.handlerCalls.interrupt += 1
        await handlers.interrupt({ reason: String(reason).slice(0, 200), generation: state.generation })
        handlerOk = true
      } catch { handlerOk = false }
    }
    return done({ ok: true, fenced: true, generation: state.generation, reason: String(reason).slice(0, 200), handlerOk })
  }

  async function disarm({ token } = {}) {
    if (token === undefined || token !== state.token) return refuse('lease-invalid')
    const released = lease.release(token)
    state.token = null
    state.owner = null
    state.generation += 1  // Ending a lease ends its epoch (SA-3).
    if (!released) {
      state.fenced = true  // The lease expired or was fenced underneath us.
      return refuse('lease-invalid', { generation: state.generation })
    }
    return done({ ok: true, released: true, generation: state.generation })
  }

  /** Per-seat rollout switch. Only allowed while admission is open. */
  async function configure({ mode: nextMode = state.mode, capabilityFlag: nextFlag = state.capabilityFlag } = {}) {
    if (!state.admissionOpen || state.rollbackInProgress) return refuse('admission-closed')
    if ((nextMode !== 'shadow' && nextMode !== 'active') || typeof nextFlag !== 'boolean') return refuse('invalid-config')
    state.mode = nextMode
    state.capabilityFlag = nextFlag
    return done({ ok: true, mode: state.mode, capabilityFlag: state.capabilityFlag })
  }

  async function drain(timeoutMs) {
    if (inFlightActs.size === 0) return true
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs) })
    try {
      return await Promise.race([Promise.allSettled([...inFlightActs].map(f => f.settled)).then(() => true), timeout])
    } finally { clearTimeout(timer) }
  }

  async function executeRollback({ verifyLegacyJournalReadable, verifyReceiptsReadable, rearmLegacyWorker,
    drainTimeoutMs = 2000 } = {}) {
    for (const fn of [verifyLegacyJournalReadable, verifyReceiptsReadable, rearmLegacyWorker])
      if (typeof fn !== 'function') throw new TypeError('executeRollback requires three probe/re-arm functions')
    if (!Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 1 || drainTimeoutMs > MAX_DRAIN_MS)
      throw new RangeError(`drainTimeoutMs must be an integer in 1..${MAX_DRAIN_MS}`)
    if (state.rollbackInProgress) return refuse('rollback-in-progress')  // Single flight (SA-4).
    state.rollbackInProgress = true
    try {
      // 1. Stop admission (permanently for this adapter).
      state.admissionOpen = false
      // 2. Fence the active generation and the shared lease, and cancel every in-flight act.
      lease.fence()
      state.generation += 1
      state.token = null
      state.owner = null
      state.fenced = true
      abortInFlight('rollback')
      const base = () => ({ admissionStopped: true, generationFenced: true, newExecutionDisabled: true,
        generation: state.generation })
      const disableNewExecution = () => { state.capabilityFlag = false; state.mode = 'shadow' }
      // Drain before anything is snapshotted or re-armed (SA-1).
      if (!(await drain(drainTimeoutMs))) {
        disableNewExecution()
        let snapshot = []
        try { snapshot = heldEffects() } catch {}
        return done({ ok: false, ...base(), heldDisputedEffects: snapshot, legacyJournalReadable: false,
          receiptsReadable: false, rearmedLegacy: false, reason: 'in-flight-drain-timeout', inFlight: inFlightActs.size })
      }
      // 3. Every disputed pending effect stays held; nothing is dropped or retried.
      let heldDisputedEffects = null
      try { heldDisputedEffects = heldEffects() } catch { heldDisputedEffects = null }
      // 4. New execution off.
      disableNewExecution()
      if (heldDisputedEffects === null) {
        return done({ ok: false, ...base(), heldDisputedEffects: [], legacyJournalReadable: false, receiptsReadable: false,
          rearmedLegacy: false, reason: 'journal-or-receipt-unreadable' })
      }
      // 5. Independent readability proofs.
      const probe = async fn => { try { return (await fn()) === true } catch { return false } }
      const legacyJournalReadable = await probe(verifyLegacyJournalReadable)
      const receiptsReadable = await probe(verifyReceiptsReadable)
      if (!legacyJournalReadable || !receiptsReadable) {
        return done({ ok: false, ...base(), heldDisputedEffects, legacyJournalReadable, receiptsReadable,
          rearmedLegacy: false, reason: 'journal-or-receipt-unreadable' })
      }
      // 6. Re-arm the compatible worker on the shared lease; a failed re-arm leaves it fenced (SA-4).
      lease.rearm()
      try {
        await rearmLegacyWorker({ heldDisputedEffects: structuredClone(heldDisputedEffects), generation: state.generation,
          lease })
      } catch {
        lease.fence()
        return done({ ok: false, ...base(), heldDisputedEffects, legacyJournalReadable, receiptsReadable,
          rearmedLegacy: false, reason: 'legacy-rearm-failed' })
      }
      return done({ ok: true, ...base(), heldDisputedEffects, legacyJournalReadable, receiptsReadable, rearmedLegacy: true })
    } finally {
      state.rollbackInProgress = false  // Admission stays closed; the legacy worker now owns the seat.
    }
  }

  return Object.freeze({
    hello, health, arm, observe, gate, act, interrupt, disarm, configure, executeRollback,
    heldEffects: () => deepFreeze(heldEffects()),
    status: () => deepFreeze({ seatId, platform, mode: state.mode, capabilityFlag: state.capabilityFlag,
      admissionOpen: state.admissionOpen, rollbackInProgress: state.rollbackInProgress, generation: state.generation,
      armed: armed(), fenced: state.fenced, inFlight: inFlightActs.size, handlerCalls: { ...state.handlerCalls } }),
  })
}
