import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../journal.mjs'
import { Lease } from '../lease.mjs'
import { SEAT_VERBS, createSeatAdapter, proposalDigest } from '../seat-adapter.mjs'
import { runMigrationDrill } from '../replay/migration-drill.mjs'

const CAPS = { observe: true, gate: true, act: true }
const move = nextSplit => ({ action: 'move-cut', nextSplit })

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-seat-'))
  const journalPath = join(dir, 'journal.sqlite')
  const journal = new Journal(journalPath)
  const lease = new Lease()
  const calls = { act: 0, interrupt: 0 }
  const handlers = {
    health: async () => ({ ready: true }),
    observe: async () => ({ split: 180 }),
    act: async ({ effectId, proposal }) => { calls.act += 1; return { effectId, verified: true, readback: proposal.nextSplit } },
    interrupt: async () => { calls.interrupt += 1 },
    ...extra.handlers,
  }
  const seat = createSeatAdapter({ seatId: 'seat-1', platform: 'linux', capabilities: CAPS, lease, journal, journalPath,
    handlers, ...extra, handlers })
  t.after(() => { try { journal.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  return { seat, lease, journal, journalPath, calls }
}

async function armed(seat) {
  const out = await seat.arm({ owner: 'agent-a' })
  assert.equal(out.ok, true, out.reason)
  return out
}

test('hello negotiates the 8 verbs and reports absent capabilities', async t => {
  assert.deepEqual([...SEAT_VERBS], ['hello', 'health', 'arm', 'observe', 'gate', 'act', 'interrupt', 'disarm'])
  assert.ok(Object.isFrozen(SEAT_VERBS))
  const { seat, lease, journal } = setup(t)
  const hello = await seat.hello()
  assert.deepEqual({ ...hello, supportedVerbs: [...hello.supportedVerbs], unsupportedCapabilities: [...hello.unsupportedCapabilities] }, {
    ok: true, protocolVersion: 2, seatId: 'seat-1', platform: 'linux', mode: 'shadow', capabilityFlag: false,
    supportedVerbs: [...SEAT_VERBS], unsupportedCapabilities: [] })
  assert.ok(Object.isFrozen(hello) && Object.isFrozen(hello.supportedVerbs))
  const bare = createSeatAdapter({ seatId: 'bare', platform: 'macos', lease, journal,
    capabilities: { observe: true }, handlers: {} })
  assert.deepEqual([...(await bare.hello()).unsupportedCapabilities], ['health', 'observe', 'gate', 'act'])
  for (const verb of ['health', 'observe', 'gate', 'act'])
    assert.deepEqual({ ...(await bare[verb]({})) }, { ok: false, reason: 'unsupported' }, verb)
})

test('constructor guards', async t => {
  const { lease, journal } = setup(t)
  const base = { seatId: 's', platform: 'linux', lease, journal }
  for (const bad of [{ seatId: 'bad id' }, { platform: 'amiga' }, { lease: {} }, { journal: {} }, { mode: 'live' },
    { capabilityFlag: 'yes' }, { handlers: null }, { clock: 1 }, { journalPath: '' }])
    assert.throws(() => createSeatAdapter({ ...base, ...bad }), TypeError, JSON.stringify(Object.keys(bad)))
})

test('health, arm, observe and disarm on the shared lease', async t => {
  const { seat, lease } = setup(t)
  const health = await seat.health()
  assert.deepEqual([health.ok, health.ready, health.armed, health.admissionOpen, health.disputedPendingCount, health.generation],
    [true, true, false, true, 0, 1])
  const legacy = lease.acquire('legacy-worker')
  assert.equal((await seat.arm({ owner: 'agent-a' })).reason, 'lease-busy', 'old and new paths share one lease')
  lease.release(legacy)
  assert.equal((await seat.arm({ owner: 'bad owner' })).reason, 'invalid-owner')
  assert.equal((await seat.arm({ owner: 'agent-a', generation: 0 })).reason, 'stale-generation')
  const arm = await armed(seat)
  assert.equal((await seat.arm({ owner: 'agent-b' })).reason, 'already-armed')
  assert.equal(lease.acquire('legacy-worker'), null)
  const observed = await seat.observe({ region: 'timeline' })
  assert.deepEqual([observed.ok, observed.readOnly, observed.generation, observed.armed, observed.observation.split],
    [true, true, arm.generation, true, 180])
  assert.equal(arm.generation, 2, 'every acquisition opens a new generation')
  assert.ok(Object.isFrozen(observed.observation))
  assert.equal((await seat.disarm({ token: 'nope' })).reason, 'lease-invalid')
  assert.equal((await seat.disarm({ token: arm.token })).ok, true)
  assert.equal(lease.valid(arm.token), false)
  const noHealth = createSeatAdapter({ seatId: 's2', platform: 'linux', lease, journal: setup(t).journal, capabilities: CAPS })
  assert.equal((await noHealth.health()).reason, 'unsupported')
})

test('gate validates without mutating anything', async t => {
  const { seat, calls, journal } = setup(t, { mode: 'active', capabilityFlag: true })
  const unarmed = await seat.gate({ effectId: 'e-1', proposal: move(186) })
  assert.deepEqual([unarmed.ok, unarmed.allowed, [...unarmed.reasons]], [true, false, ['lease-invalid']])
  const arm = await armed(seat)
  const ok = await seat.gate({ effectId: 'e-1', proposal: move(186), scene: { generation: arm.generation, controls: [] },
    approval: { effectId: 'e-1', generation: arm.generation, digest: proposalDigest(move(186)) } })
  assert.deepEqual([ok.allowed, ok.shadow, ok.wouldExecute, ok.journalStatus], [true, false, true, 'missing'])
  const bad = await seat.gate({ effectId: 'e-1', proposal: { ...move(186), targetId: 'del' },
    scene: { generation: 99, controls: [{ id: 'del', protected: true }] }, approval: { effectId: 'other' } })
  assert.deepEqual([...bad.reasons].sort(), ['approval-mismatch', 'generation-mismatch', 'protected-target'])
  assert.equal(calls.act, 0)
  assert.equal(journal.status('e-1', proposalDigest(move(186))), 'missing')
})

test('act fails closed in order and commits exactly once', async t => {
  const shadow = setup(t)
  const sArm = await armed(shadow.seat)
  assert.equal((await shadow.seat.act({ effectId: 'e', token: sArm.token, generation: 1, proposal: move(186) })).reason,
    'shadow-mode-only')
  const flagOff = setup(t, { mode: 'active', capabilityFlag: false })
  const fArm = await armed(flagOff.seat)
  assert.equal((await flagOff.seat.act({ effectId: 'e', token: fArm.token, generation: 1, proposal: move(186) })).reason,
    'shadow-mode-only')
  const noAct = setup(t, { capabilities: { observe: true, gate: true }, mode: 'active', capabilityFlag: true })
  assert.equal((await noAct.seat.act({ effectId: 'e' })).reason, 'unsupported')

  const { seat, calls, journal, lease } = setup(t, { mode: 'active', capabilityFlag: true })
  const arm = await armed(seat)
  const go = fields => seat.act({ effectId: 'e-1', token: arm.token, generation: arm.generation, proposal: move(186), ...fields })
  assert.equal((await go({ token: 'forged' })).reason, 'lease-invalid')
  assert.equal((await go({ generation: arm.generation + 1 })).reason, 'lease-invalid')
  assert.equal((await go({ digest: '0'.repeat(64) })).reason, 'digest-mismatch')
  assert.equal((await go({ proposal: { ...move(186), protected: true } })).reason, 'protected-target')
  assert.equal(calls.act, 0)
  const committed = await go({})
  assert.deepEqual([committed.ok, committed.status, committed.receipt.readback], [true, 'committed', 186])
  const replay = await go({})
  assert.deepEqual([replay.ok, replay.status, replay.duplicatePrevented], [true, 'already-committed', true])
  assert.equal(calls.act, 1)
  assert.equal(journal.status('e-1', proposalDigest(move(186))), 'verified')
  assert.equal((await go({ proposal: move(192) })).reason, 'effect-id-conflict')

  // Interrupt fences the shared lease and bumps the generation.
  const stopped = await seat.interrupt({ reason: 'owner takeover' })
  assert.deepEqual([stopped.fenced, stopped.generation, stopped.handlerOk, calls.interrupt], [true, arm.generation + 1, true, 1])
  assert.equal(lease.valid(arm.token), false)
  assert.equal((await go({ effectId: 'e-2' })).reason, 'lease-invalid')
})

test('unverified receipts and handler errors stay held and are never retried', async t => {
  let mode = 'lost'
  const { seat, calls, journal } = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId }) => {
      calls.act += 1
      if (mode === 'throw') throw new Error('device vanished')
      return mode === 'lost' ? { effectId, verified: false } : { effectId: 'someone-else', verified: true }
    } } })
  const arm = await armed(seat)
  const act = (effectId, nextSplit) => seat.act({ effectId, token: arm.token, generation: arm.generation, proposal: move(nextSplit) })
  assert.deepEqual([(await act('e-lost', 186)).reason, (await act('e-lost', 186)).reason], ['receipt-unverified', 'disputed-pending-held'])
  mode = 'throw'
  assert.equal((await act('e-throw', 192)).reason, 'act-failed-unverified')
  mode = 'wrong-id'
  assert.equal((await act('e-wrong', 198)).reason, 'receipt-unverified')
  assert.equal(calls.act, 3, 'held effects are never retried')
  assert.equal(journal.status('e-lost', proposalDigest(move(186))), 'uncertain')
  assert.deepEqual(seat.heldEffects().map(e => e.effectId), ['e-lost', 'e-throw', 'e-wrong'])
  assert.equal((await seat.health()).disputedPendingCount, 3)
})

test('rollback keeps disputed effects held and blocks re-arm on unreadable journal or receipts', async t => {
  const { seat, lease, calls } = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId }) => { calls.act += 1; return { effectId, verified: effectId === 'e-good' } } } })
  const arm = await armed(seat)
  await seat.act({ effectId: 'e-good', token: arm.token, generation: arm.generation, proposal: move(186) })
  await seat.act({ effectId: 'e-held', token: arm.token, generation: arm.generation, proposal: move(192) })
  await assert.rejects(seat.executeRollback({}), TypeError)

  let rearms = 0
  const blocked = await seat.executeRollback({
    verifyLegacyJournalReadable: () => { throw new Error('corrupt') }, verifyReceiptsReadable: () => true,
    rearmLegacyWorker: () => { rearms += 1 } })
  assert.deepEqual([blocked.ok, blocked.rearmedLegacy, blocked.reason, blocked.legacyJournalReadable, blocked.receiptsReadable],
    [false, false, 'journal-or-receipt-unreadable', false, true])
  assert.deepEqual([blocked.admissionStopped, blocked.generationFenced, blocked.newExecutionDisabled], [true, true, true])
  assert.deepEqual(blocked.heldDisputedEffects.map(e => e.effectId), ['e-held'])
  assert.equal(rearms, 0)
  assert.equal(lease.valid(arm.token), false)
  assert.equal((await seat.act({ effectId: 'e-new', token: arm.token, generation: arm.generation, proposal: move(198) })).reason,
    'admission-closed')
  assert.equal((await seat.configure({ mode: 'active', capabilityFlag: true })).reason, 'admission-closed')
  assert.equal((await seat.arm({ owner: 'agent-a' })).reason, 'admission-closed')

  const failedRearm = await seat.executeRollback({ verifyLegacyJournalReadable: () => true, verifyReceiptsReadable: () => true,
    rearmLegacyWorker: () => { throw new Error('legacy boot failed') } })
  assert.deepEqual([failedRearm.ok, failedRearm.reason], [false, 'legacy-rearm-failed'])
  assert.equal(lease.acquire('intruder'), null, 'a failed re-arm leaves the shared lease fenced (SA-4)')

  let seen
  const ok = await seat.executeRollback({ verifyLegacyJournalReadable: () => true, verifyReceiptsReadable: async () => true,
    rearmLegacyWorker: async ({ heldDisputedEffects, generation, lease: shared }) => {
      seen = { held: heldDisputedEffects.map(e => e.effectId), generation, token: shared.acquire('legacy-worker') } } })
  assert.deepEqual([ok.ok, ok.rearmedLegacy, ok.legacyJournalReadable, ok.receiptsReadable], [true, true, true, true])
  assert.deepEqual(seen.held, ['e-held'])
  assert.equal(seen.generation, ok.generation)
  assert.equal(lease.valid(seen.token), true, 'legacy worker holds the shared lease')
  const hello = await seat.hello()
  assert.deepEqual([hello.mode, hello.capabilityFlag], ['shadow', false])
  assert.equal(calls.act, 2)
})

test('migration drill passes all six steps', async () => {
  const out = await runMigrationDrill()
  assert.deepEqual(out.failures, [])
  assert.equal(out.passed, true)
  assert.deepEqual(out.checks.map(c => c.id), ['capability-matrix', 'shadow-observe-and-gate', 'flagged-commit-once',
    'disputed-pending-held', 'rollback-refuses-unreadable-receipts', 'rollback-rearms-legacy-after-reopen'])
  assert.deepEqual(out.heldDisputedEffects.map(e => e.effectId), ['e-2'])
  assert.equal(Object.keys(out.timingsMs).length, 6)
  assert.doesNotThrow(() => JSON.stringify(out))
})

// ---- Wave 17 security regressions (cross-provider audit SA-1..SA-7, 14 Dec 2026) ----

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const okProbes = { verifyLegacyJournalReadable: () => true, verifyReceiptsReadable: () => true }

test('SA-1: rollback aborts and drains in-flight acts; a late receipt never verifies a fenced effect', async t => {
  // Handler that ignores the abort signal and reports success after rollback has begun.
  let release
  let sawSignal = null
  const { seat, journal, lease } = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId, signal }) => {
      sawSignal = signal
      await new Promise(resolve => { release = resolve })
      return { effectId, verified: true }
    } } })
  const arm = await armed(seat)
  const pendingAct = seat.act({ effectId: 'e-late', token: arm.token, generation: arm.generation, proposal: move(186) })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(seat.status().inFlight, 1)
  let legacyCalls = 0
  const rollback = seat.executeRollback({ ...okProbes, drainTimeoutMs: 500, rearmLegacyWorker: () => { legacyCalls += 1 } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sawSignal.aborted, true, 'rollback aborts the in-flight handler')
  assert.equal(legacyCalls, 0, 'the legacy worker waits for the drain')
  release()
  const late = await pendingAct
  assert.deepEqual([late.ok, late.status, late.reason], [false, 'held', 'generation-fenced'])
  const out = await rollback
  assert.deepEqual([out.ok, out.rearmedLegacy, legacyCalls], [true, true, 1])
  assert.deepEqual(out.heldDisputedEffects.map(e => e.effectId), ['e-late'])
  assert.equal(journal.status('e-late', proposalDigest(move(186))), 'uncertain')
  assert.ok(lease.acquire('legacy-worker'), 'the legacy worker gets the lease only after the drain')
})

test('SA-1: an act that never settles blocks re-arm and leaves the lease fenced', async t => {
  let release
  const { seat, lease } = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId }) => { await new Promise(resolve => { release = resolve }); return { effectId, verified: true } } } })
  const arm = await armed(seat)
  const stuck = seat.act({ effectId: 'e-stuck', token: arm.token, generation: arm.generation, proposal: move(186) })
  await new Promise(resolve => setImmediate(resolve))
  let legacyCalls = 0
  const out = await seat.executeRollback({ ...okProbes, drainTimeoutMs: 30, rearmLegacyWorker: () => { legacyCalls += 1 } })
  assert.deepEqual([out.ok, out.rearmedLegacy, out.reason, legacyCalls], [false, false, 'in-flight-drain-timeout', 0])
  assert.equal(lease.acquire('legacy-worker'), null, 'lease stays fenced')
  release()
  assert.equal((await stuck).reason, 'generation-fenced')
})

test('SA-1: interrupt during an act aborts it and keeps the effect held', async t => {
  let release, signalSeen
  const { seat, journal } = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId, signal }) => {
      signalSeen = signal
      await new Promise(resolve => { release = resolve })
      return { effectId, verified: true }
    } } })
  const arm = await armed(seat)
  const running = seat.act({ effectId: 'e-int', token: arm.token, generation: arm.generation, proposal: move(186) })
  await new Promise(resolve => setImmediate(resolve))
  await seat.interrupt({ reason: 'owner takeover' })
  assert.equal(signalSeen.aborted, true)
  release()
  assert.deepEqual([(await running).status, (await running).reason], ['held', 'generation-fenced'])
  assert.equal(journal.status('e-int', proposalDigest(move(186))), 'uncertain')
})

test('SA-2: act enforces proposal shape, scene generation, scene-level protection and approval binding', async t => {
  const { seat, calls } = setup(t, { mode: 'active', capabilityFlag: true })
  const arm = await armed(seat)
  const go = fields => seat.act({ effectId: 'e-sa2', token: arm.token, generation: arm.generation, proposal: move(186), ...fields })
  for (const proposal of [undefined, null, [move(186)], 'move-cut'])
    assert.equal((await go({ proposal })).reason, 'invalid-proposal', JSON.stringify(proposal))
  const scene = { generation: arm.generation, controls: [{ id: 'delete-soundtrack', protected: true }] }
  assert.equal((await go({ proposal: { targetId: 'delete-soundtrack', action: 'click' }, scene })).reason, 'protected-target')
  assert.equal((await go({ scene: { generation: arm.generation - 1, controls: [] } })).reason, 'stale-scene')
  assert.equal((await go({ approval: { effectId: 'e-sa2', generation: arm.generation, digest: '0'.repeat(64) } })).reason,
    'approval-mismatch')
  assert.equal(calls.act, 0)
  const ok = await go({ scene: { generation: arm.generation, controls: [] },
    approval: { effectId: 'e-sa2', generation: arm.generation, digest: proposalDigest(move(186)) } })
  assert.equal(ok.status, 'committed')
})

test('SA-3: fences need an explicit re-arm and every lease epoch is a new generation', async t => {
  let now = 1_000
  const lease = new Lease({ now: () => now })
  const { seat, calls } = setup(t, { mode: 'active', capabilityFlag: true, lease })
  const first = await armed(seat)
  const oldScene = { generation: first.generation, controls: [] }
  await seat.interrupt({ reason: 'stop' })
  assert.equal((await seat.arm({ owner: 'agent-a' })).reason, 'lease-fenced', 'arm never clears a fence by itself')
  const second = await seat.arm({ owner: 'agent-a', rearm: true })
  assert.ok(second.ok && second.generation > first.generation)
  const stale = await seat.act({ effectId: 'e-old', token: second.token, generation: second.generation, proposal: move(186),
    scene: oldScene })
  assert.equal(stale.reason, 'stale-scene', 'a scene from an earlier epoch cannot be replayed')

  const disarmed = await seat.disarm({ token: second.token })
  assert.equal(disarmed.generation, second.generation + 1)
  const third = await armed(seat)
  assert.equal(third.generation, disarmed.generation + 1)
  // TTL expiry is detected, bumps the generation and requires an explicit re-arm.
  now += 31_000
  const health = await seat.health()
  assert.deepEqual([health.armed, health.fenced, health.generation], [false, true, third.generation + 1])
  assert.equal((await seat.act({ effectId: 'e-exp', token: third.token, generation: third.generation, proposal: move(186) })).reason,
    'lease-invalid')
  assert.equal((await seat.arm({ owner: 'agent-a' })).reason, 'lease-fenced')
  assert.ok((await seat.arm({ owner: 'agent-a', rearm: true })).ok)
  assert.equal(calls.act, 0)
})

test('SA-4: rollback is single-flight and a failed legacy re-arm re-fences the lease', async t => {
  const { seat, lease } = setup(t, { mode: 'active', capabilityFlag: true })
  await armed(seat)
  const gateProbe = deferred()
  const first = seat.executeRollback({ verifyLegacyJournalReadable: () => true, verifyReceiptsReadable: () => gateProbe.promise,
    rearmLegacyWorker: () => {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await seat.executeRollback({ ...okProbes, rearmLegacyWorker: () => {} })).reason, 'rollback-in-progress')
  gateProbe.resolve(true)
  assert.equal((await first).ok, true)
  lease.fence()
  const failed = await seat.executeRollback({ ...okProbes, rearmLegacyWorker: async () => { throw new Error('boot failed') } })
  assert.deepEqual([failed.ok, failed.reason], [false, 'legacy-rearm-failed'])
  assert.equal(lease.acquire('anyone'), null, 'the shared lease is fenced after the failed re-arm')
  assert.equal(seat.status().rollbackInProgress, false)
  assert.equal(seat.status().admissionOpen, false)
})

test('SA-5: held-effect inspection is read-only and never creates a journal at a typo path', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-seat-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const journal = new Journal(join(dir, 'journal.sqlite'))
  t.after(() => journal.close())
  const typo = join(dir, 'jouranl.sqlite')
  const seat = createSeatAdapter({ seatId: 'seat-typo', platform: 'linux', capabilities: CAPS, lease: new Lease(), journal,
    journalPath: typo, handlers: { health: async () => ({ ready: true }) } })
  assert.equal((await seat.health()).reason, 'journal-unreadable')
  assert.equal(existsSync(typo), false, 'no empty database was created')
})

test('SA-6: proposals with non-plain objects or sparse arrays cannot share a digest', async t => {
  class Target { constructor() { this.id = 'x' } }
  for (const bad of [{ at: new Date(1000) }, { at: new Map([['k', 'v']]) }, { at: new Set([1]) }, { at: /x/ },
    { at: new Target() }, { list: [1, , 3] }]) {
    assert.throws(() => proposalDigest(bad), TypeError)
  }
  assert.notEqual(proposalDigest({ at: 1000 }), proposalDigest({ at: 2000 }))
  assert.equal(proposalDigest({ b: 1, a: [1, 2] }), proposalDigest({ a: [1, 2], b: 1 }))
  const { seat, calls } = setup(t, { mode: 'active', capabilityFlag: true })
  const arm = await armed(seat)
  assert.equal((await seat.act({ effectId: 'e-date', token: arm.token, generation: arm.generation,
    proposal: { action: 'move-cut', at: new Date() } })).reason, 'invalid-proposal')
  assert.equal(calls.act, 0)
})

test('SA-7: journal failures and mismatched receipts fail closed instead of throwing', async t => {
  let receipt = (effectId, generation, digest) => ({ effectId, verified: true, digest: '0'.repeat(64), generation })
  const ctx = setup(t, { mode: 'active', capabilityFlag: true, handlers: {
    act: async ({ effectId, generation, digest }) => receipt(effectId, generation, digest) } })
  const { seat, journal } = ctx
  const arm = await armed(seat)
  const act = (effectId, nextSplit) => seat.act({ effectId, token: arm.token, generation: arm.generation, proposal: move(nextSplit) })
  assert.equal((await act('e-digest', 186)).reason, 'receipt-unverified', 'receipt digest must match')
  receipt = (effectId, generation, digest) => ({ effectId, verified: true, digest, generation: generation + 1 })
  assert.equal((await act('e-gen', 192)).reason, 'receipt-unverified', 'receipt generation must match')
  receipt = (effectId, generation, digest) => { journal.close(); return { effectId, verified: true, digest, generation } }
  const closedMidway = await act('e-closed', 198)
  assert.deepEqual([closedMidway.ok, closedMidway.status, closedMidway.reason], [false, 'held', 'journal-error'])
  const afterClose = await act('e-after', 204)
  assert.deepEqual([afterClose.ok, afterClose.reason], [false, 'journal-unreadable'])
  const gated = await seat.gate({ effectId: 'e-gate', proposal: move(210) })
  assert.ok(gated.reasons.includes('journal-unreadable'))
})
