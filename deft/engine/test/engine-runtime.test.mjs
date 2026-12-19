import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createEngineRuntime } from '../engine-runtime.mjs'
import { createWorld, effect, runChaosExam } from '../replay/chaos-exam.mjs'
import { computeStatePin } from '../speculate.mjs'

const REQUEST = 'move cut to frame 192'

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  const rt = createEngineRuntime({ dbPath: join(dir, 'workspace.sqlite'), workspaceId: 'ws-test',
    objective: 'Runtime unit test', ...extra })
  t.after(() => { rt.close(); rmSync(dir, { recursive: true, force: true }) })
  const world = createWorld()
  const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 })
  return { dir, rt, world, leaseToken }
}

test('happy path commits once, versions the artifact and checkpoints', async t => {
  const { rt, world, leaseToken } = setup(t)
  assert.ok(leaseToken)
  const out = await rt.planAndCommit(effect(world, { effectId: 'e-1', request: REQUEST, leaseToken }))
  assert.equal(out.status, 'committed')
  assert.equal(out.journalStatus, 'verified')
  assert.equal(out.artifactVersion, 1)
  assert.equal(out.trajectoryRecorded, false)
  assert.equal(out.trajectoryReason, 'consent-not-granted')
  assert.deepEqual([out.decision.action, out.decision.delta, out.decision.nextSplit, out.decision.tier], ['preview', 12, 192, 0])
  assert.match(out.contentSha256, /^[0-9a-f]{64}$/)
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.decision))
  assert.equal(world.state.split, 192)
  const summary = rt.summary()
  assert.equal(summary.artifacts[0].latestVersion, 1)
  assert.equal(summary.latestCheckpoint.sequence, out.checkpointSequence)
  assert.equal(rt.effectStatus({ effectId: 'e-1', threadId: 'thread-main', artifactId: 'timeline-main', request: REQUEST }), 'verified')

  const again = await rt.planAndCommit(effect(world, { effectId: 'e-1', request: REQUEST, leaseToken }))
  assert.deepEqual([again.status, again.duplicatePrevented], ['already-committed', true])
  const next = await rt.planAndCommit(effect(world, { effectId: 'e-2', request: 'move cut to frame 204', leaseToken }))
  assert.deepEqual([next.status, next.artifactVersion], ['committed', 2])
  const stats = rt.stats()
  assert.deepEqual([stats.applyCalls, stats.committed, stats.duplicatesPrevented], [2, 2, 1])
  assert.equal(world.state.applies, 2)
})

test('all eight chaos scenarios pass', async () => {
  const summary = await runChaosExam()
  assert.equal(summary.totalScenarios, 8)
  assert.deepEqual(summary.failures, [])
  assert.equal(summary.passedScenarios, 8)
  assert.equal(summary.passed, true)
  assert.deepEqual(summary.scenarios.map(s => s.id), [
    'lease-expiry-mid-flight', 'crash-restart-idempotency', 'planner-429-and-500-quota-exhaustion',
    'planner-timeout-late-discard', 'competing-writers-conflict', 'dynamic-consent-revocation-and-pii',
    'speculative-misprediction-and-chunk-drift', 'forged-authority-and-locked-track'])
  assert.doesNotThrow(() => JSON.stringify(summary))
})

test('verification failure and apply errors stay uncertain and are never retried', async t => {
  const { rt, world, leaseToken } = setup(t)
  const failed = await rt.planAndCommit(effect(world, { effectId: 'e-bad-verify', request: REQUEST, leaseToken,
    verifyAfter: async () => false }))
  assert.deepEqual([failed.status, failed.reason, failed.journalStatus, failed.artifactVersion],
    ['uncertain', 'verification-failed', 'uncertain', null])
  const retried = await rt.planAndCommit(effect(world, { effectId: 'e-bad-verify', request: REQUEST, leaseToken }))
  assert.deepEqual([retried.status, retried.reason], ['refused', 'effect-uncertain'])
  assert.equal(world.state.applies, 1, 'uncertain effect not re-applied')

  const thrown = await rt.planAndCommit(effect(world, { effectId: 'e-throw', request: 'move cut to frame 204', leaseToken,
    applyEffect: async () => { throw new Error('device gone') } }))
  assert.deepEqual([thrown.status, thrown.reason], ['uncertain', 'apply-failed'])
  const verifyThrows = await rt.planAndCommit(effect(world, { effectId: 'e-verify-throw', request: 'move cut to frame 204',
    leaseToken, verifyAfter: async () => { throw new Error('boom') } }))
  assert.equal(verifyThrows.status, 'uncertain')
  assert.equal(rt.summary().artifacts.length, 0, 'nothing published without verification')
})

test('lease guards: exclusive, renew, release, expiry and route ladder enforcement', async t => {
  let now = 5_000
  const { rt, world, leaseToken } = setup(t, { clock: () => now, leaseTtlMs: 1_000 })
  assert.ok(leaseToken)
  assert.equal(rt.acquireLease({ owner: 'agent-b', surface: 'cutroom', generation: 1 }), null, 'lease is exclusive')
  for (const bad of [{}, { owner: '', surface: 'x', generation: 1 }, { owner: 'a', surface: 'x', generation: 0 }])
    assert.equal(rt.acquireLease(bad), null)
  now += 900
  assert.equal(rt.renewLease(leaseToken), true)
  now += 900
  assert.equal(rt.leaseValid(leaseToken), true, 'renewal extended the lease')

  const task = { app: 'cutroom', verb: 'trim', effect: 'write', supportsRoutes: ['pointer'] }
  const capabilities = { os: 'linux', available: { pointer: true }, hasInteractiveLease: true }
  const policy = { allowSideEffects: true }
  assert.equal(rt.selectExecutionRoute({ task, capabilities, leaseToken }).reason, 'side-effects-disallowed', 'write requires explicit allowSideEffects')
  assert.equal(rt.selectExecutionRoute({ task, capabilities, policy }).reason, 'missing-lease', 'caller cannot claim a lease')
  assert.equal(rt.selectExecutionRoute({ task, capabilities, policy, leaseToken }).selected, 'pointer')

  now += 1_500
  assert.equal(rt.leaseValid(leaseToken), false)
  const out = await rt.planAndCommit(effect(world, { effectId: 'e-expired', request: REQUEST, leaseToken }))
  assert.deepEqual([out.status, out.reason, world.state.applies], ['refused', 'lease-invalid', 0])
  const fresh = rt.acquireLease({ owner: 'agent-b', surface: 'cutroom', generation: 2 })
  assert.ok(fresh, 'an explicit acquire re-arms after expiry')
  assert.equal(rt.releaseLease(fresh), true)
  assert.equal(rt.leaseValid(fresh), false)
  const none = await rt.planAndCommit(effect(world, { effectId: 'e-none', request: REQUEST, leaseToken: undefined }))
  assert.equal(none.reason, 'lease-invalid')
})

test('holds, keep, invalid input, skills and stale versions fail closed', async t => {
  const { rt, world, leaseToken } = setup(t)
  const locked = await rt.planAndCommit(effect(world, { effectId: 'e-locked', request: 'mute the soundtrack', leaseToken }))
  assert.deepEqual([locked.status, locked.reason], ['refused', 'locked-track'])
  const ambiguous = await rt.planAndCommit(effect(world, { effectId: 'e-vague', request: 'make it pop', leaseToken }))
  assert.deepEqual([ambiguous.status, ambiguous.reason], ['refused', 'ambiguous'])
  const keep = await rt.planAndCommit(effect(world, { effectId: 'e-keep', request: 'keep the cut where it is', leaseToken }))
  assert.equal(keep.status, 'no-change')
  for (const bad of [{ effectId: '' }, { effectId: 'e-x', artifactId: 'a@v1' }, { effectId: 'e-x', applyEffect: null },
    { effectId: 'e-x', request: 42 }, { effectId: 'e-x', kind: 'Bad Kind' }, { effectId: 'e-x', signal: {} }]) {
    const out = await rt.planAndCommit(effect(world, { request: REQUEST, leaseToken, ...bad }))
    assert.deepEqual([out.status, out.reason], ['refused', 'invalid-input'], JSON.stringify(Object.keys(bad)))
  }
  const skill = await rt.planAndCommit(effect(world, { effectId: 'e-skill', request: REQUEST, leaseToken, skill: { steps: [] } }))
  assert.deepEqual([skill.status, skill.reason], ['refused', 'skill-invalid-skill'])
  const aborted = await rt.planAndCommit(effect(world, { effectId: 'e-abort', request: REQUEST, leaseToken,
    signal: AbortSignal.abort() }))
  assert.equal(aborted.status, 'refused')
  const stale = await rt.planAndCommit(effect(world, { effectId: 'e-stale', request: REQUEST, leaseToken, parentVersion: 7 }))
  assert.deepEqual([stale.status, stale.reason, stale.journalStatus], ['verified-unpublished', 'VERSION_CONFLICT', 'verified'])
  assert.equal(world.state.applies, 1)
  assert.equal(rt.summary().artifacts.length, 0)
  assert.equal(rt.summary().activeThreads.length, 1)
})

test('constructor and lifecycle guards', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = { dbPath: join(dir, 'w.sqlite'), workspaceId: 'ws', objective: 'x' }
  for (const bad of [{ dbPath: ':memory:' }, { workspaceId: 'bad id' }, { objective: '' }, { trainingConsent: 'yes' },
    { leaseTtlMs: 60_000 }, { leaseTtlMs: 0 }, { clock: 1 }, { journalPath: join(dir, 'w.sqlite') }, { fastPlanner: 'x' }])
    assert.throws(() => createEngineRuntime({ ...base, ...bad }), JSON.stringify(bad))
  const rt = createEngineRuntime(base)
  assert.equal(rt.trainingConsent, false)
  assert.equal(rt.setTrainingConsent(true), true)
  assert.throws(() => rt.setTrainingConsent('no'), TypeError)
  rt.close()
  rt.close()
  return rt.planAndCommit({}).then(out => assert.deepEqual([out.status, out.reason], ['refused', 'runtime-closed']))
})

// ---- Wave 15 security regressions (cross-provider audit, 14 Dec 2026) ----

test('C1: an existing thread is reusable only by its owner for the resource it holds', async t => {
  const { rt, world, leaseToken } = setup(t)
  assert.equal((await rt.planAndCommit(effect(world, { effectId: 'c1-a', request: REQUEST, leaseToken }))).status, 'committed')
  // A second thread holds another resource.
  const other = createWorld()
  assert.equal((await rt.planAndCommit(effect(other, { effectId: 'c1-y', threadId: 'thread-y', artifactId: 'res-y',
    request: REQUEST, leaseToken }))).status, 'committed')
  // Owner A cannot point thread-main at the resource thread-y holds.
  const hijack = await rt.planAndCommit(effect(world, { effectId: 'c1-b', targetResource: 'res-y', artifactId: 'res-y',
    request: 'move cut to frame 204', leaseToken }))
  assert.deepEqual([hijack.status, hijack.reason], ['refused', 'writer-conflict'])
  // Another agent cannot borrow thread-main.
  assert.equal(rt.releaseLease(leaseToken), true)
  const tokenB = rt.acquireLease({ owner: 'agent-b', surface: 'cutroom', generation: 1 })
  const borrowed = await rt.planAndCommit(effect(world, { effectId: 'c1-c', request: 'move cut to frame 204', leaseToken: tokenB }))
  assert.deepEqual([borrowed.status, borrowed.reason], ['refused', 'thread-owner-mismatch'])
  assert.equal(world.state.applies + other.state.applies, 2, 'no refused effect ran')
  rt.finishThread('thread-main', 'done')
  rt.releaseLease(tokenB)
  const tokenA = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 })
  const finished = await rt.planAndCommit(effect(world, { effectId: 'c1-d', request: 'move cut to frame 204', leaseToken: tokenA }))
  assert.deepEqual([finished.status, finished.reason], ['refused', 'thread-not-working'])
})

test('H2: the lease authorizes only its own surface and never an older generation', async t => {
  const { rt, world, leaseToken } = setup(t)
  rt.releaseLease(leaseToken)
  const wrongSurface = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom-prod', generation: 1 })
  assert.equal(rt.leaseValidFor(wrongSurface, world.scene()), false)
  let out = await rt.planAndCommit(effect(world, { effectId: 'h2-a', request: REQUEST, leaseToken: wrongSurface }))
  assert.deepEqual([out.status, out.reason], ['refused', 'lease-invalid'])
  rt.releaseLease(wrongSurface)
  const future = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 5 })
  out = await rt.planAndCommit(effect(world, { effectId: 'h2-b', request: REQUEST, leaseToken: future }))
  assert.deepEqual([out.status, out.reason], ['refused', 'lease-invalid'], 'scene generation 1 predates the lease')
  assert.equal(world.state.applies, 0)
  assert.equal(rt.summary().activeThreads.length, 0)
})

test('H3/H4/M7: speculation never verifies an aborted or failed effect and observes once', async t => {
  const { rt, world, leaseToken } = setup(t)
  const predicted = { split: 192, total: 360 }
  const prefetchNext = async state => ({ action: 'preview', scenePin: computeStatePin(state) })
  let verifyCalls = 0
  const verifyAfter = async (o, d) => { verifyCalls += 1; return o.split === d.nextSplit }

  const abortDuring = new AbortController()
  const thrown = await rt.planAndCommit(effect(world, { effectId: 'h3-throw', request: REQUEST, leaseToken, verifyAfter,
    predictedNextState: predicted, prefetchNext, signal: abortDuring.signal,
    applyEffect: async () => { abortDuring.abort(); throw new Error('aborted mid-apply') } }))
  assert.deepEqual([thrown.status, thrown.reason, thrown.journalStatus], ['uncertain', 'aborted', 'uncertain'])

  const abortAfter = new AbortController()
  const late = await rt.planAndCommit(effect(world, { effectId: 'h3-late', request: REQUEST, leaseToken, verifyAfter,
    predictedNextState: predicted, prefetchNext, signal: abortAfter.signal, threadId: 'thread-late', artifactId: 'late',
    applyEffect: async d => { await world.applyEffect(d); abortAfter.abort() } }))
  assert.deepEqual([late.status, late.reason], ['uncertain', 'aborted'])
  assert.equal(verifyCalls, 0, 'aborted effects never reach verifyAfter')

  const fresh = createWorld()
  const observeFails = await rt.planAndCommit(effect(fresh, { effectId: 'h4', request: REQUEST, leaseToken,
    threadId: 'thread-h4', artifactId: 'h4', predictedNextState: predicted, prefetchNext,
    observeAfter: async () => { throw new Error('AX disconnected') } }))
  assert.deepEqual([observeFails.status, observeFails.reason], ['uncertain', 'verification-failed'])

  const once = createWorld()
  let observeCalls = 0
  const hit = await rt.planAndCommit(effect(once, { effectId: 'm7', request: REQUEST, leaseToken, threadId: 'thread-m7',
    artifactId: 'm7', predictedNextState: predicted, prefetchNext,
    observeAfter: async () => { observeCalls += 1; return once.observeAfter() } }))
  assert.deepEqual([hit.status, hit.speculation.status, observeCalls], ['committed', 'speculative-hit', 1])
  assert.equal(hit.contentSha256, computeStatePin(predicted))
  assert.equal(rt.summary().artifacts.map(a => a.artifactId).join(), 'm7', 'only the verified effect published')
})

test('M1: a verified Tier 1 decision is reused from the Tier 0a cache', async t => {
  let plannerCalls = 0
  const fastPlanner = async () => { plannerCalls += 1; return { action: 'preview', delta: 12, confidence: 0.95 } }
  const { rt, world, leaseToken } = setup(t, { fastPlanner })
  const request = 'give the opening a touch more breathing room'
  const first = await rt.planAndCommit(effect(world, { effectId: 'm1-a', request, leaseToken }))
  assert.deepEqual([first.status, first.decision.tier, first.decision.route], ['committed', 1, 'fast'])
  world.state.split = 180  // The same request on the same cut again.
  const second = await rt.planAndCommit(effect(world, { effectId: 'm1-b', request, leaseToken }))
  assert.deepEqual([second.status, second.decision.tier, second.decision.route, second.decision.delta], ['committed', 0, 'cache', 12])
  assert.equal(plannerCalls, 1)
  assert.equal(rt.stats().router.cacheHits, 1)
})

test('M2: a lock taken for an effect refused before apply is released', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  const paths = { dbPath: join(dir, 'w.sqlite'), journalPath: join(dir, 'j.sqlite'), workspaceId: 'ws-test', objective: 'race' }
  const a = createEngineRuntime(paths), b = createEngineRuntime(paths)
  t.after(() => { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }) })
  const worldA = createWorld(), worldB = createWorld()
  const tokenA = a.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 })
  const tokenB = b.acquireLease({ owner: 'agent-b', surface: 'cutroom', generation: 1 })
  // Same effectId, different intent: both pass the status check, only one can claim.
  const outs = await Promise.all([
    a.planAndCommit(effect(worldA, { effectId: 'race', threadId: 't-a', artifactId: 'res-a', request: REQUEST, leaseToken: tokenA })),
    b.planAndCommit(effect(worldB, { effectId: 'race', threadId: 't-b', artifactId: 'res-b', request: REQUEST, leaseToken: tokenB })),
  ])
  const loserIndex = outs.findIndex(o => o.status === 'refused')
  assert.notEqual(loserIndex, -1)
  assert.equal(outs[loserIndex].reason, 'effect-conflict')
  assert.equal(outs[1 - loserIndex].status, 'committed')
  const [loser, loserToken, loserResource] = loserIndex === 0 ? [a, tokenA, 'res-a'] : [b, tokenB, 'res-b']
  const summary = loser.summary()
  assert.equal(summary.activeThreads.length, 1, 'the refused thread no longer holds its lock')
  const retry = await loser.planAndCommit(effect(createWorld(), { effectId: 'race-2', threadId: 't-retry', artifactId: loserResource,
    request: REQUEST, leaseToken: loserToken }))
  assert.equal(retry.status, 'committed', 'the released resource accepts a new writer')
  loser.failThread('t-retry', 'operator stop')
  assert.ok(!loser.summary().activeThreads.some(th => th.threadId === 't-retry'), 'failThread releases the lock')
})

test('M3: a clock fault during acquire or renew never orphans the lease', t => {
  let calls = 0, throwAt = null
  const clock = () => { calls += 1; if (calls === throwAt) throw new Error('clock fault'); return 10_000 + calls }
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  const rt = createEngineRuntime({ dbPath: join(dir, 'w.sqlite'), workspaceId: 'ws', objective: 'clock', clock })
  t.after(() => { rt.close(); rmSync(dir, { recursive: true, force: true }) })
  throwAt = calls + 2  // Lease reads the clock once, then our expiry bookkeeping faults.
  assert.equal(rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 }), null)
  throwAt = null
  const token = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 })
  assert.ok(token, 'the next acquire succeeds instead of deadlocking for 30 s')
  throwAt = calls + 4  // leaseValid, Lease.valid, Lease.renew, then our bookkeeping.
  assert.equal(rt.renewLease(token), false)
  throwAt = null
  assert.equal(rt.leaseValid(token), false)
  assert.ok(rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 }))
})

test('M5: close() mid-flight, mutated caller input and consent after close are all safe', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const trajectoryPath = join(dir, 'trajectory.jsonl')
  const rt = createEngineRuntime({ dbPath: join(dir, 'w.sqlite'), workspaceId: 'ws', objective: 'm5', trajectoryPath,
    trainingConsent: true })
  const world = createWorld()
  const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: 'cutroom', generation: 1 })
  const input = effect(world, { effectId: 'm5-a', request: REQUEST, leaseToken })
  const mutated = await rt.planAndCommit({ ...input,
    applyEffect: async (d, ctx) => { await world.applyEffect(d); input.timeline.split = 999; input.scene.surface = 'other' } })
  assert.equal(mutated.status, 'committed')
  const line = JSON.parse(readFileSync(trajectoryPath, 'utf8').trim().split('\n')[0])
  assert.equal(line.payload.beforeScene.split, 180, 'beforeScene comes from the pre-apply snapshot')
  assert.equal(line.payload.beforeScene.scenePin, mutated.decision.boundTo.scenePin)

  const closing = await rt.planAndCommit(effect(world, { effectId: 'm5-b', request: 'move cut to frame 204', leaseToken,
    applyEffect: async d => { await world.applyEffect(d); rt.close() } }))
  assert.deepEqual([closing.status, closing.reason], ['uncertain', 'runtime-closed'])
  assert.throws(() => rt.setTrainingConsent(true), /closed/)
  assert.throws(() => rt.summary(), /closed/)
})

test('M6: journalPath may not be in-memory or alias dbPath', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = { dbPath: join(dir, 'w.sqlite'), workspaceId: 'ws', objective: 'm6' }
  assert.throws(() => createEngineRuntime({ ...base, journalPath: ':memory:' }), TypeError)
  // A relative spelling of the same file is still the same file.
  assert.throws(() => createEngineRuntime({ ...base, journalPath: relative(process.cwd(), base.dbPath) }), TypeError)
  const rt = createEngineRuntime({ ...base, journalPath: join(dir, 'j.sqlite') })
  rt.close()
})

test('M4: the idempotency digest covers resource, kind and skill fields', async t => {
  const { rt } = setup(t)
  const base = { threadId: 'thread-main', artifactId: 'timeline-main', request: REQUEST }
  const digests = new Set([base, { ...base, targetResource: 'other' }, { ...base, kind: 'audio-edit' },
    { ...base, skill: { sha256: 'a'.repeat(64) } }, { ...base, skill: { sha256: 'a'.repeat(64) }, skillStepIndex: 1 },
    { ...base, skill: { sha256: 'a'.repeat(64) }, skillParams: { n: 1 } }].map(rt.effectDigest))
  assert.equal(digests.size, 6)
  assert.equal(rt.effectDigest(base), rt.effectDigest({ ...base, kind: 'timeline-edit', targetResource: 'timeline-main' }))
  assert.equal(rt.effectStatus('missing-effect', rt.effectDigest(base)), 'missing')
})
