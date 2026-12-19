// Track AE, 14 Dec 2026. Live migration and rollback drill for seat-adapter.mjs (spec/migration.md).
// Disposable temp SQLite journal, one shared Lease, synthetic seat handlers. No desktop or network.
// CLI: node replay/migration-drill.mjs -> prints JSON {passed, checks, heldDisputedEffects, timingsMs, failures}.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Journal } from '../journal.mjs'
import { Lease } from '../lease.mjs'
import { SEAT_VERBS, createSeatAdapter, proposalDigest } from '../seat-adapter.mjs'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

const FULL_CAPS = { observe: true, gate: true, act: true }

/** Independent legacy-journal probe: reopen the file and read the original columns and rows. */
export function legacyJournalReadable(journalPath, expect) {
  if (!existsSync(journalPath)) return false
  const db = new DatabaseSync(journalPath)
  try {
    const columns = db.prepare('PRAGMA table_info(attempts)').all().map(c => c.name)
    if (JSON.stringify(columns) !== JSON.stringify(['id', 'digest', 'verified'])) return false
    const rows = new Map(db.prepare('SELECT id, digest, verified FROM attempts').all().map(r => [r.id, r]))
    return Object.entries(expect).every(([id, verified]) => rows.get(id)?.verified === verified &&
      /^[0-9a-f]{64}$/.test(rows.get(id).digest))
  } finally { db.close() }
}

/** Independent receipt probe: every line parses and every verified effect has a verified receipt. */
export function receiptsReadable(receiptsPath, verifiedEffects) {
  if (!existsSync(receiptsPath)) return false
  const text = readFileSync(receiptsPath, 'utf8')
  if (!text.endsWith('\n')) return false
  const receipts = text.slice(0, -1).split('\n').map(line => JSON.parse(line))
  if (!receipts.every(r => typeof r.effectId === 'string' && typeof r.receiptId === 'string' && typeof r.verified === 'boolean'))
    return false
  return verifiedEffects.every(id => receipts.some(r => r.effectId === id && r.verified === true))
}

export async function runMigrationDrill() {
  const dir = mkdtempSync(join(tmpdir(), 'cu-migration-'))
  const journalPath = join(dir, 'journal.sqlite')
  const receiptsPath = join(dir, 'receipts.jsonl')
  const checks = [], failures = [], timingsMs = {}
  const lease = new Lease()
  let journal = new Journal(journalPath)
  let heldDisputedEffects = []

  const world = { split: 180, actCalls: 0, loseNextReceipt: false, legacyRearms: [] }
  const handlers = {
    health: async () => ({ ready: true }),
    observe: async () => ({ split: world.split, total: 360 }),
    act: async ({ effectId, proposal }) => {
      world.actCalls += 1
      world.split = proposal.nextSplit
      if (world.loseNextReceipt) {
        world.loseNextReceipt = false
        return { effectId, verified: false, note: 'receipt lost in transit' }  // Applied, but unprovable.
      }
      const receipt = { effectId, receiptId: `r-${effectId}`, readback: world.split, verified: world.split === proposal.nextSplit }
      appendFileSync(receiptsPath, JSON.stringify(receipt) + '\n')
      return receipt
    },
    interrupt: async () => {},
  }
  const seat = (extra = {}) => createSeatAdapter({ seatId: 'seat-linux-1', platform: 'linux', capabilities: FULL_CAPS, lease,
    journal, journalPath, handlers, ...extra })
  const move = nextSplit => ({ action: 'move-cut', nextSplit })

  async function step(id, fn) {
    const started = performance.now()
    try {
      checks.push({ id, passed: true, detail: await fn() })
    } catch (error) {
      checks.push({ id, passed: false, detail: { error: String(error?.message ?? error) } })
      failures.push({ id, error: String(error?.message ?? error) })
    }
    timingsMs[id] = Math.round((performance.now() - started) * 100) / 100
  }

  let adapter, token
  try {
    await step('capability-matrix', async () => {
      adapter = seat()
      const bare = createSeatAdapter({ seatId: 'seat-bare', platform: 'linux', lease, journal })
      const full = await adapter.hello(), minimal = await bare.hello()
      check(full.protocolVersion === 2 && full.supportedVerbs.length === 8 && full.unsupportedCapabilities.length === 0,
        'full seat does not negotiate all eight verbs')
      check(JSON.stringify(minimal.unsupportedCapabilities) === JSON.stringify(['health', 'observe', 'gate', 'act']),
        `bare seat unsupported ${minimal.unsupportedCapabilities}`)
      for (const verb of ['health', 'observe', 'gate', 'act']) {
        const out = await bare[verb]({})
        check(out.ok === false && out.reason === 'unsupported', `${verb} on bare seat: ${out.reason}`)
      }
      // Exercise every verb once on the full seat.
      const health = await adapter.health()
      check(health.ok && health.ready && health.disputedPendingCount === 0, 'health')
      const armed = await adapter.arm({ owner: 'new-path' })
      check(armed.ok, `arm ${armed.reason}`)
      check((await adapter.observe()).ok && (await adapter.gate({ effectId: 'e-probe', proposal: move(186) })).ok, 'observe/gate')
      check((await adapter.act({ effectId: 'e-probe', token: armed.token, generation: armed.generation, proposal: move(186) }))
        .reason === 'shadow-mode-only', 'act in shadow mode')
      const interrupted = await adapter.interrupt({ reason: 'drill' })
      check(interrupted.fenced && !lease.valid(armed.token) && interrupted.generation === armed.generation + 1, 'interrupt fence')
      // The fence holds until an explicit re-arm; every new lease is a new generation.
      check((await adapter.arm({ owner: 'new-path' })).reason === 'lease-fenced', 'arm silently cleared the fence')
      const rearmed = await adapter.arm({ owner: 'new-path', rearm: true })
      check(rearmed.ok && rearmed.generation === interrupted.generation + 1, `re-arm ${rearmed.reason}`)
      const disarmed = await adapter.disarm({ token: rearmed.token })
      check(disarmed.ok && disarmed.generation === rearmed.generation + 1 && !lease.valid(rearmed.token), 'disarm')
      check(world.actCalls === 0, 'a handler wrote during the matrix')
      return { verbs: SEAT_VERBS, bareUnsupported: minimal.unsupportedCapabilities }
    })

    await step('shadow-observe-and-gate', async () => {
      const armed = await adapter.arm({ owner: 'new-path' })
      check(armed.ok, `arm ${armed.reason}`)
      token = armed.token
      const observed = await adapter.observe()
      check(observed.ok && observed.readOnly && observed.observation.split === 180, 'shadow observation')
      const gated = await adapter.gate({ effectId: 'e-shadow', proposal: move(186), scene: { generation: armed.generation, controls: [] } })
      check(gated.ok && gated.allowed && gated.shadow && !gated.wouldExecute, `shadow gate ${gated.reasons}`)
      const refused = await adapter.act({ effectId: 'e-shadow', token, generation: armed.generation, proposal: move(186) })
      check(refused.ok === false && refused.reason === 'shadow-mode-only', `shadow act ${refused.reason}`)
      check(world.actCalls === 0 && world.split === 180, 'shadow mode wrote')
      check(journal.status('e-shadow', proposalDigest(move(186))) === 'missing', 'shadow mode touched the journal')
      return { gate: gated.reasons, act: refused.reason }
    })

    await step('flagged-commit-once', async () => {
      const enabled = await adapter.configure({ mode: 'active', capabilityFlag: true })
      check(enabled.ok, 'enable flag')
      const generation = (await adapter.health()).generation
      const first = await adapter.act({ effectId: 'e-1', token, generation, proposal: move(186) })
      check(first.ok && first.status === 'committed' && first.receipt.readback === 186, `commit ${first.reason}`)
      const replay = await adapter.act({ effectId: 'e-1', token, generation, proposal: move(186) })
      check(replay.ok && replay.status === 'already-committed' && replay.duplicatePrevented === true, 'replay')
      check(world.actCalls === 1 && journal.status('e-1', proposalDigest(move(186))) === 'verified', 'not exactly once')
      return { status: first.status, replay: replay.status, actCalls: world.actCalls }
    })

    await step('disputed-pending-held', async () => {
      const generation = (await adapter.health()).generation
      world.loseNextReceipt = true
      const lost = await adapter.act({ effectId: 'e-2', token, generation, proposal: move(192) })
      check(lost.ok === false && lost.status === 'held' && lost.reason === 'receipt-unverified', `lost receipt ${lost.reason}`)
      const retry = await adapter.act({ effectId: 'e-2', token, generation, proposal: move(192) })
      check(retry.ok === false && retry.status === 'held' && retry.reason === 'disputed-pending-held', `retry ${retry.reason}`)
      check(world.actCalls === 2, 'a disputed effect was retried')
      check(journal.status('e-2', proposalDigest(move(192))) === 'uncertain', 'disputed effect not pending in the journal')
      const health = await adapter.health()
      check(health.disputedPendingCount === 1, 'health does not report the disputed effect')
      return { held: adapter.heldEffects().map(e => e.effectId) }
    })

    await step('rollback-refuses-unreadable-receipts', async () => {
      const oldGeneration = (await adapter.health()).generation
      const out = await adapter.executeRollback({
        verifyLegacyJournalReadable: () => legacyJournalReadable(journalPath, { 'e-1': 1, 'e-2': 0 }),
        verifyReceiptsReadable: () => false,  // Deliberately failing probe.
        rearmLegacyWorker: async () => { world.legacyRearms.push('step-5') },
      })
      check(out.ok === false && out.rearmedLegacy === false && out.reason === 'journal-or-receipt-unreadable', 'rollback re-armed')
      check(out.admissionStopped && out.generationFenced && out.newExecutionDisabled && out.legacyJournalReadable &&
        !out.receiptsReadable, 'rollback steps incomplete')
      check(world.legacyRearms.length === 0, 'legacy worker re-armed without receipts')
      check(!lease.valid(token), 'old token survived the fence')
      const late = await adapter.act({ effectId: 'e-3', token, generation: oldGeneration, proposal: move(198) })
      check(late.reason === 'admission-closed' && (await adapter.arm({ owner: 'new-path' })).reason === 'admission-closed',
        'admission still open')
      const hello = await adapter.hello()
      check(hello.mode === 'shadow' && hello.capabilityFlag === false, 'new execution still enabled')
      check(out.heldDisputedEffects.map(e => e.effectId).join() === 'e-2', 'disputed effect not held')
      check(world.actCalls === 2, 'rollback executed work')
      return { reason: out.reason, held: out.heldDisputedEffects.map(e => e.effectId) }
    })

    await step('rollback-rearms-legacy-after-reopen', async () => {
      journal.close()  // Simulated restart: the journal is reopened from disk.
      journal = new Journal(journalPath)
      const restarted = seat({ journal, mode: 'active', capabilityFlag: true })
      const out = await restarted.executeRollback({
        verifyLegacyJournalReadable: () => legacyJournalReadable(journalPath, { 'e-1': 1, 'e-2': 0 }),
        verifyReceiptsReadable: () => receiptsReadable(receiptsPath, ['e-1']),
        rearmLegacyWorker: async ({ heldDisputedEffects: held, generation, lease: shared }) => {
          const legacyToken = shared.acquire('legacy-worker')
          if (!legacyToken) throw new Error('legacy worker could not take the shared lease')
          // The legacy worker honours holds: it never re-runs a disputed effect.
          for (const effect of held) if (journal.status(effect.effectId, effect.digest) !== 'uncertain') throw new Error('hold lost')
          world.legacyRearms.push({ generation, legacyToken, held: held.map(e => e.effectId) })
        },
      })
      check(out.ok && out.rearmedLegacy && out.legacyJournalReadable && out.receiptsReadable, `rollback ${out.reason}`)
      check(out.admissionStopped && out.generationFenced && out.newExecutionDisabled, 'rollback steps incomplete')
      heldDisputedEffects = out.heldDisputedEffects
      check(heldDisputedEffects.length === 1 && heldDisputedEffects[0].effectId === 'e-2' &&
        heldDisputedEffects[0].digest === proposalDigest(move(192)), 'disputed effect not held across reopen')
      check(journal.status('e-2', proposalDigest(move(192))) === 'uncertain' &&
        journal.status('e-1', proposalDigest(move(186))) === 'verified', 'journal changed across rollback')
      check(!lease.valid(token), 'old generation token accepted')
      const legacy = world.legacyRearms.at(-1)
      check(world.legacyRearms.length === 1 && lease.valid(legacy.legacyToken), 'legacy worker not holding the shared lease')
      const blocked = await restarted.act({ effectId: 'e-4', token: legacy.legacyToken, generation: out.generation, proposal: move(204) })
      check(blocked.ok === false && blocked.reason === 'admission-closed', 'new path still admits work')
      check((await restarted.hello()).mode === 'shadow' && world.actCalls === 2 && world.split === 192, 'post-rollback state')
      lease.release(legacy.legacyToken)
      return { held: heldDisputedEffects.map(e => e.effectId), legacyGeneration: legacy.generation }
    })
  } finally {
    try { journal.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
  return { passed: failures.length === 0 && checks.length === 6, checks, heldDisputedEffects, timingsMs, failures }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await runMigrationDrill()
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.passed ? 0 : 1
}
