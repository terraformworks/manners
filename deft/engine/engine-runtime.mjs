// Track Y, 14 Dec 2026. Unified Computer Use Engine runtime.
// One call = one effect: lease -> durable idempotency check -> tiered decision (+ optional skill) ->
// freshness and lease re-check -> writer lock -> durable claim -> apply -> observe -> verify ->
// journal proof -> artifact version -> checkpoint -> consented, sanitized trajectory step.
// Every refusal before the writer lock writes nothing; a lock taken for a refused, never-applied
// effect is released by failing that new thread. An applied but unverified effect stays
// "uncertain" in the journal and is never retried or reported as committed.
// Wave 15 hardening (14 Dec 2026): C1, H2, H3, H4, M1-M7 and L5 from the cross-provider audit.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { Journal } from './journal.mjs'
import { Lease } from './lease.mjs'
import { selectRoute } from './route-ladder.mjs'
import { computeScenePin, createTieredRouter, verifyFreshness } from './router.mjs'
import { replaySkillStep } from './skill-compiler.mjs'
import { computeStatePin, runWithSpeculation } from './speculate.mjs'
import { TrajectoryCollector } from './trajectory-log.mjs'
import { LedgerError, WorkspaceLedger } from './workspace-ledger.mjs'

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/
const KIND_RE = /^[a-z][a-z0-9-]{0,63}$/
const MAX_LEASE_TTL_MS = 30_000  // lease.mjs enforces its own fixed 30 s ceiling.

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value)) deepFreeze(inner)
  }
  return value
}

const sha256 = text => createHash('sha256').update(text).digest('hex')
const isId = value => typeof value === 'string' && ID_RE.test(value)

export function createEngineRuntime({ dbPath, journalPath, workspaceId, objective, trajectoryPath,
  trainingConsent = false, fastPlanner, deepPlanner, leaseTtlMs = 30_000, clock = () => Date.now(),
  routerOptions = {} } = {}) {
  if (typeof dbPath !== 'string' || !dbPath || dbPath === ':memory:') throw new TypeError('dbPath must be a file path')
  if (journalPath !== undefined && (typeof journalPath !== 'string' || !journalPath || journalPath === ':memory:'))
    throw new TypeError('journalPath must be a durable file path')
  const resolvedJournalPath = journalPath ?? `${dbPath}.journal.sqlite`
  // Compare resolved paths so './x.sqlite' and 'x.sqlite' cannot alias one file for both stores (M6).
  if (resolve(resolvedJournalPath) === resolve(dbPath)) throw new TypeError('journalPath must be a separate file path')
  if (!isId(workspaceId)) throw new TypeError('workspaceId is invalid')
  if (typeof objective !== 'string' || !objective.trim()) throw new TypeError('objective is required')
  if (trajectoryPath !== undefined && (typeof trajectoryPath !== 'string' || !trajectoryPath))
    throw new TypeError('trajectoryPath must be a path string')
  if (typeof trainingConsent !== 'boolean') throw new TypeError('trainingConsent must be a boolean')
  if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs < 1 || leaseTtlMs > MAX_LEASE_TTL_MS)
    throw new RangeError(`leaseTtlMs must be an integer in 1..${MAX_LEASE_TTL_MS}`)
  if (typeof clock !== 'function') throw new TypeError('clock must be a function')
  if (routerOptions === null || typeof routerOptions !== 'object') throw new TypeError('routerOptions must be an object')

  const router = createTieredRouter({ ...routerOptions, fastPlanner, deepPlanner })
  const journal = new Journal(resolvedJournalPath)
  let ledger
  try {
    ledger = new WorkspaceLedger(dbPath)
    try { ledger.createWorkspace({ id: workspaceId, objective }) } catch (error) {
      if (!(error instanceof LedgerError && error.code === 'DUPLICATE')) throw error  // Reopen after restart.
    }
  } catch (error) {
    ledger?.close()
    journal.close()
    throw error
  }
  const lease = new Lease({ now: clock })
  const leases = new Map()  // token -> {owner, surface, generation, expiresAt}
  let consent = trainingConsent
  let collector = null
  let closed = false
  const counters = { applyCalls: 0, committed: 0, refused: 0, uncertain: 0, duplicatesPrevented: 0,
    trajectorySteps: 0 }

  const openCollector = () => {
    collector = consent && trajectoryPath ? new TrajectoryCollector(trajectoryPath, { trainingConsent: true }) : null
  }
  openCollector()

  function now() {
    const t = clock()
    if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError('clock returned an invalid time')
    return t
  }

  /** True only for the live, unexpired lease token. Expiry fences the lease. */
  function leaseValid(token) {
    const entry = typeof token === 'string' ? leases.get(token) : undefined
    if (!entry || closed) return false
    let t
    try { t = now() } catch { lease.fence(); leases.clear(); return false }
    if (t >= entry.expiresAt || !lease.valid(token)) {
      lease.fence()
      leases.delete(token)
      return false
    }
    return true
  }

  /** Lease check bound to the scene it authorizes: same surface, never an older generation (H2). */
  function leaseValidFor(token, scene) {
    if (!leaseValid(token)) return false
    const entry = leases.get(token)
    return scene !== null && typeof scene === 'object' && entry.surface === scene.surface &&
      Number.isSafeInteger(scene.generation) && scene.generation >= entry.generation
  }

  // A clock fault between lease.acquire/renew and our own expiry bookkeeping must not orphan a
  // token inside Lease (M3): fence and forget every token instead.
  function clockFault() {
    lease.fence()
    leases.clear()
  }

  function acquireLease({ owner, surface, generation } = {}) {
    if (closed || !isId(owner) || typeof surface !== 'string' || !surface.trim() ||
        !Number.isSafeInteger(generation) || generation < 1) return null
    for (const token of [...leases.keys()]) leaseValid(token)  // Expire stale holders first.
    if (leases.size > 0) return null
    try {
      lease.rearm()  // An explicit acquire is the operator's re-arm after a fenced expiry.
      const token = lease.acquire(owner)
      if (!token) return null
      leases.set(token, { owner, surface, generation, expiresAt: now() + leaseTtlMs })
      return token
    } catch {
      clockFault()
      return null
    }
  }

  function renewLease(token) {
    if (!leaseValid(token)) return false
    try {
      if (!lease.renew(token)) return false
      leases.get(token).expiresAt = now() + leaseTtlMs
      return true
    } catch {
      clockFault()
      return false
    }
  }

  function releaseLease(token) {
    const ok = leases.has(token) && lease.release(token)
    leases.delete(token)
    return ok
  }

  function setTrainingConsent(value) {
    if (closed) throw new Error('runtime is closed')
    if (typeof value !== 'boolean') throw new TypeError('consent must be a boolean')
    consent = value
    openCollector()
    return consent
  }

  /** route-ladder selection with lease presence taken from the live lease, never from the caller. */
  function selectExecutionRoute({ task, capabilities, policy = {}, leaseToken } = {}) {
    if (capabilities === null || typeof capabilities !== 'object' || Array.isArray(capabilities))
      return deepFreeze(selectRoute({ task, capabilities, policy }))
    return deepFreeze(selectRoute({ task, capabilities: { ...capabilities, hasInteractiveLease: leaseValid(leaseToken) },
      policy }))
  }

  function result(status, fields = {}) {
    if (status === 'refused') counters.refused += 1
    if (status === 'uncertain') counters.uncertain += 1
    return deepFreeze({ status, decision: null, journalStatus: 'missing', artifactVersion: null,
      trajectoryRecorded: false, ...fields })
  }

  /** Idempotency digest: every field that changes what the effect does (M4). */
  function effectDigest({ threadId, artifactId, request, targetResource, kind = 'timeline-edit', skill,
    skillStepIndex, skillParams } = {}) {
    const resource = targetResource ?? artifactId
    const skillSha = skill === undefined ? null : (skill?.sha256 ?? null)
    const stepIndex = skill === undefined ? null : (skillStepIndex ?? 0)
    const paramsPin = skill === undefined ? null : computeStatePin(skillParams ?? {})
    return sha256(JSON.stringify(['engine-effect-v2', workspaceId, threadId, artifactId, resource, kind, request,
      skillSha, stepIndex, paramsPin]))
  }

  async function planAndCommit(input = {}) {
    const started = now()
    const { effectId, threadId, targetResource, artifactId, title, kind = 'timeline-edit', request, scene, timeline,
      leaseToken, applyEffect, observeAfter, verifyAfter, skill, skillStepIndex = 0, skillParams = {},
      predictedNextState, prefetchNext, signal, parentVersion, containsPersonalData = false } = input
    if (closed) return result('refused', { reason: 'runtime-closed' })
    const resource = targetResource ?? artifactId
    if (!isId(effectId) || !isId(threadId) || !isId(artifactId) || artifactId.includes('@') || !isId(resource) ||
        typeof title !== 'string' || !title.trim() || typeof kind !== 'string' || !KIND_RE.test(kind) ||
        typeof request !== 'string' || ![applyEffect, observeAfter, verifyAfter].every(f => typeof f === 'function') ||
        (signal !== undefined && !(signal instanceof AbortSignal)) ||
        (prefetchNext !== undefined && typeof prefetchNext !== 'function'))
      return result('refused', { reason: 'invalid-input' })
    let digest
    try {
      digest = effectDigest({ threadId, artifactId, request, targetResource: resource, kind, skill, skillStepIndex,
        skillParams })
    } catch { return result('refused', { reason: 'invalid-input' }) }

    // 1. Lease, bound to this scene's surface and generation.
    if (!leaseValidFor(leaseToken, scene)) return result('refused', { reason: 'lease-invalid' })
    const owner = leases.get(leaseToken).owner

    // 2. Durable idempotency: the digest names the intent, not the (changing) screen.
    const prior = journal.status(effectId, digest)
    if (prior === 'verified') {
      counters.duplicatesPrevented += 1
      return result('already-committed', { duplicatePrevented: true, journalStatus: 'verified' })
    }
    if (prior === 'uncertain') return result('refused', { reason: 'effect-uncertain', journalStatus: 'uncertain' })
    if (prior === 'conflict') return result('refused', { reason: 'effect-id-conflict', journalStatus: 'conflict' })

    // 3. Decision (router tiers) and optional compiled-skill grounding. No side effects.
    if (signal?.aborted) return result('refused', { reason: 'aborted' })
    const decision = await router.decide({ scene, timeline, request, signal })
    if (closed) return result('refused', { decision, reason: 'runtime-closed' })
    if (decision.action === 'keep') return result('no-change', { decision, reason: 'keep' })
    if (decision.action !== 'preview') return result('refused', { decision, reason: decision.reason ?? 'hold' })
    let skillStep = null
    if (skill !== undefined) {
      skillStep = replaySkillStep(skill, skillStepIndex, scene, skillParams, { now: Math.floor(now()) })
      if (skillStep.status !== 'ready') return result('refused', { decision, reason: `skill-${skillStep.reason}` })
    }

    // 4. Freshness and lease, immediately before any write.
    const fresh = verifyFreshness(decision, scene, timeline)
    if (!fresh.fresh) return result('refused', { decision, reason: fresh.reason })
    if (signal?.aborted) return result('refused', { decision, reason: 'aborted' })
    if (!leaseValidFor(leaseToken, scene)) return result('refused', { decision, reason: 'lease-invalid' })
    // Immutable pre-apply snapshot; the caller's objects may change once the effect runs (M5).
    const context = deepFreeze({ scene: structuredClone(scene), timeline: structuredClone(timeline),
      skillTargetId: skillStep?.targetId ?? null })

    // Single-writer lock on the target resource (first ledger write).
    let createdThread = false
    try {
      ledger.openThread({ workspaceId, threadId, title, ownerAgent: owner, targetResource: resource })
      createdThread = true
    } catch (error) {
      if (!(error instanceof LedgerError)) return result('refused', { decision, reason: 'ledger-io' })
      if (error.code === 'WRITER_CONFLICT') return result('refused', { decision, reason: 'writer-conflict' })
      if (error.code !== 'DUPLICATE') return result('refused', { decision, reason: `ledger-${error.code}` })
      // An existing thread may only be reused by its owner, for the resource it already holds (C1).
      const existing = ledger.renderSummary(workspaceId).activeThreads.find(t => t.threadId === threadId)
      if (!existing) return result('refused', { decision, reason: 'thread-not-working' })
      if (existing.ownerAgent !== owner) return result('refused', { decision, reason: 'thread-owner-mismatch' })
      if (existing.targetResource !== resource) return result('refused', { decision, reason: 'writer-conflict' })
    }
    // A refused effect that never ran must not keep the lock it just took (M2).
    const releaseNewLock = reason => {
      if (!createdThread || closed) return
      try { ledger.updateThreadStatus(workspaceId, threadId, 'failed', `Refused before apply: ${reason}`) } catch {}
    }

    const claim = journal.claim(effectId, digest)
    if (claim !== 'claimed') {
      releaseNewLock(`effect-${claim}`)
      if (claim === 'verified') {
        counters.duplicatesPrevented += 1
        return result('already-committed', { duplicatePrevented: true, decision, journalStatus: 'verified' })
      }
      return result('refused', { decision, reason: `effect-${claim}`, journalStatus: claim })
    }

    // 5. Apply exactly once, then observe and verify independently.
    const uncertain = (reason, extra = {}) =>
      result('uncertain', { decision, reason, journalStatus: 'uncertain', ...extra })
    if (!leaseValidFor(leaseToken, context.scene)) {
      releaseNewLock('lease-lost-after-claim')
      return uncertain('lease-lost-after-claim')
    }
    const current = async stepSignal => {
      counters.applyCalls += 1
      await applyEffect(decision, { ...context, signal: stepSignal })
    }
    let speculation = null, observed, observedOnce = false
    if (predictedNextState !== undefined && prefetchNext !== undefined) {
      // applySucceeded flips only after the effect resolves (H3). The single observation taken inside
      // runWithSpeculation is the one we verify and pin (M7).
      let applySucceeded = false, outcome
      const observeOnce = async () => {
        observed = await observeAfter()
        observedOnce = true
        return observed
      }
      try {
        outcome = await runWithSpeculation({
          currentStep: async s => { await current(s); applySucceeded = true }, predictedNextState, prefetchNext,
          observeAfter: observeOnce,
          // One effect per call: a speculative hit only hands back the prefetched plan, it never executes it.
          executeNext: async plan => ({ prefetchedPlan: plan }), signal,
        })
      } catch {
        // observeAfter (or prefetch plumbing) threw after the claim (H4).
        return uncertain(applySucceeded ? 'verification-failed' : 'apply-failed',
          { speculation: { status: 'error', reason: 'speculation-threw', savedPlanningMs: 0, prefetchedPlan: null } })
      }
      speculation = { status: outcome.status, reason: outcome.reason ?? null, savedPlanningMs: outcome.savedPlanningMs ?? 0,
        prefetchedPlan: outcome.result?.prefetchedPlan ?? null }
      if (!applySucceeded) return uncertain(outcome.reason === 'aborted' ? 'aborted' : 'apply-failed', { speculation })
      if (outcome.reason === 'aborted') return uncertain('aborted', { speculation })
    } else {
      try { await current(signal) } catch { return uncertain('apply-failed') }
    }
    let verified = false
    try {
      if (!observedOnce) observed = await observeAfter()
      verified = (await verifyAfter(observed, decision)) === true
    } catch { verified = false }
    if (!verified) return uncertain('verification-failed', { speculation })
    let contentSha256
    try { contentSha256 = computeStatePin(observed) } catch { return uncertain('unpinnable-observation', { speculation }) }

    // 6. Durable proof, artifact version, checkpoint, consented trajectory.
    if (closed) return uncertain('runtime-closed', { speculation })  // close() raced the effect (M5).
    try { journal.verify(effectId, digest) } catch { return uncertain('journal-verify-failed', { speculation }) }
    counters.committed += 1
    try { router.recordVerified(decision) } catch {}  // Enables the Tier 0a verified repeat cache (M1).
    let artifactVersion = null, publishError = null
    try {
      const latest = ledger.renderSummary(workspaceId).artifacts.find(a => a.artifactId === artifactId)?.latestVersion ?? null
      artifactVersion = ledger.publishArtifactVersion({ workspaceId, artifactId, title, kind, contentSha256,
        authorThreadId: threadId, parentVersion: parentVersion === undefined ? latest : parentVersion }).version
    } catch (error) {
      publishError = error instanceof LedgerError ? error.code : 'LEDGER_IO'  // L5: busy/IO never crashes a verified effect.
    }
    let checkpointSequence = null
    try {
      checkpointSequence = ledger.saveCheckpoint(workspaceId, {
        summary: `Effect ${effectId} verified on ${artifactId}` +
          (artifactVersion ? ` as v${artifactVersion}` : ` but not published (${publishError})`) }).sequence
    } catch {}

    let trajectoryRecorded = false, trajectoryReason = consent ? null : 'consent-not-granted'
    if (consent && collector) {
      // Sanitized summary only, from the immutable pre-apply snapshot: pins and numbers, never labels.
      const step = collector.recordStep({
        taskId: effectId, request,
        beforeScene: { scenePin: decision.boundTo.scenePin, split: context.timeline.split, total: context.timeline.total },
        afterScene: { statePin: contentSha256 },
        action: { kind: 'move-cut', delta: decision.delta, nextSplit: decision.nextSplit, tier: decision.tier },
        expectedOutcome: { nextSplit: decision.nextSplit }, observedOutcome: { verified: true },
        verified: true, timingMs: Math.max(0, now() - started), containsPersonalData: containsPersonalData === true,
      })
      trajectoryRecorded = step.recorded === true
      trajectoryReason = step.recorded ? null : step.reason
      if (trajectoryRecorded) counters.trajectorySteps += 1
    } else if (consent && !trajectoryPath) trajectoryReason = 'no-trajectory-path'

    // 7. Frozen receipt.
    return deepFreeze({
      status: artifactVersion ? 'committed' : 'verified-unpublished', decision, journalStatus: 'verified',
      artifactVersion, trajectoryRecorded, ...(trajectoryReason ? { trajectoryReason } : {}),
      ...(publishError ? { reason: publishError } : {}), checkpointSequence, contentSha256,
      speculation, skillTargetId: skillStep?.targetId ?? null, elapsedMs: Math.max(0, now() - started),
    })
  }

  const open = () => { if (closed) throw new Error('runtime is closed') }

  /** effectStatus({effectId, threadId, artifactId, request, ...digest fields}) or effectStatus(effectId, digest). */
  function effectStatus(input, expectedDigest) {
    open()
    if (typeof input === 'string') return journal.status(input, expectedDigest)
    return journal.status(input.effectId, effectDigest(input))
  }

  function close() {
    if (closed) return
    closed = true
    leases.clear()
    lease.fence()
    collector = null
    try { journal.close() } finally { ledger.close() }
  }

  return Object.freeze({
    acquireLease, renewLease, releaseLease, leaseValid, leaseValidFor, setTrainingConsent, selectExecutionRoute,
    planAndCommit, effectStatus, effectDigest: input => { open(); return effectDigest(input) }, close,
    get trainingConsent() { return consent },
    get closed() { return closed },
    summary: () => { open(); return ledger.renderSummary(workspaceId) },
    artifactHistory: id => { open(); return ledger.artifactHistory(workspaceId, id) },
    finishThread: (threadId, summary) => { open(); return ledger.updateThreadStatus(workspaceId, threadId, 'done', summary) },
    failThread: (threadId, summary) => { open(); return ledger.updateThreadStatus(workspaceId, threadId, 'failed', summary) },
    stats: () => ({ ...counters, router: router.metrics() }),
  })
}
