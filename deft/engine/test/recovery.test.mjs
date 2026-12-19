import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../journal.mjs'
import { propose } from '../trim.mjs'
import { reconcile } from '../recovery.mjs'

const EFFECT_ID = 'job-A.trim-1'
const OP = { app: 'Cutroom', verb: 'trim', effect: 'edit-copy' }

const makeScene = (overrides = {}) => ({
  app: 'Cutroom', surface: 'rough-cut', generation: 'timeline-gen-0001',
  revision: 0, split: 180, total: 360, locked: false, ...overrides,
})

const makeReceipt = (plan, overrides = {}) => ({
  cursor: 5, operation: { ...OP }, surface: 'rough-cut', effectId: EFFECT_ID,
  key: plan.key, digest: plan.digest, before: { ...plan.before }, after: { ...plan.after },
  ...overrides,
})

function makeReadOnlySeat(scene, checkResult = true) {
  const calls = { observe: 0, check: 0, trim: 0 }
  return {
    calls,
    async observe() { calls.observe += 1; return { ...scene } },
    async check() { calls.check += 1; return checkResult },
    async trim() { calls.trim += 1; throw Error('reconcile must never re-dispatch') },
  }
}

describe('recovery.reconcile', () => {
  it('verifies a claimed attempt after restart on a unique newer matching receipt and readback without re-dispatching', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'cutroom-recovery-'))
    let restored
    t.after(() => { restored?.close(); rmSync(dir, { recursive: true, force: true }) })
    const dbPath = join(dir, 'proof.db')

    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    const first = new Journal(dbPath)
    assert.equal(first.claim(plan.key, plan.digest), 'claimed')
    first.close()

    restored = new Journal(dbPath)
    const seat = makeReadOnlySeat(makeScene({ revision: 1, split: 186 }), true)
    let lookupCalls = 0
    const receipts = async () => {
      lookupCalls += 1
      return [
        makeReceipt(plan, { cursor: 4, effectId: 'job-prev.trim-0', key: 'prev-key', digest: 'prev-digest' }),
        makeReceipt(plan, { cursor: 5 }),
      ]
    }

    const res = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal: restored, receipts, seat, initial: beforeScene,
    })
    assert.deepEqual(res, { status: 'verified', dispatched: false, cursor: 5, observed: plan.after })
    assert.equal(restored.status(plan.key, plan.digest), 'verified')
    assert.deepEqual(seat.calls, { observe: 1, check: 1, trim: 0 })

    const again = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal: restored, receipts, seat,
    })
    assert.deepEqual(again, { status: 'verified', dispatched: false, alreadyVerified: true, cursor:5, observed:plan.after })
    assert.equal(lookupCalls, 2)
    const reverted = makeReadOnlySeat(beforeScene)
    const regression = await reconcile({
      effectId:EFFECT_ID, plan, beforeCursor:4, journal:restored, receipts, seat:reverted,
    })
    assert.equal(regression.status,'uncertain')
    assert.equal(reverted.calls.trim,0)
    assert.equal(seat.calls.trim, 0)
  })

  it('refuses reconciliation when there is no prior claim or a journal conflict', async t => {
    const journal = new Journal(':memory:')
    t.after(() => journal.close())
    const plan = propose(makeScene(), 'miss', EFFECT_ID)
    const seat = makeReadOnlySeat(makeScene({ revision: 1, split: 186 }))
    let lookupCalls = 0
    const receipts = async () => { lookupCalls += 1; return [makeReceipt(plan)] }

    const missing = await reconcile({ effectId: EFFECT_ID, plan, beforeCursor: 4, journal, receipts, seat })
    assert.deepEqual(missing, { status: 'missing', dispatched: false, reason: 'no-prior-claim' })
    assert.equal(journal.status(plan.key, plan.digest), 'missing')
    assert.equal(lookupCalls, 0)
    assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })

    assert.equal(journal.claim(plan.key, 'different-digest'), 'claimed')
    const conflict = await reconcile({ effectId: EFFECT_ID, plan, beforeCursor: 4, journal, receipts, seat })
    assert.deepEqual(conflict, { status: 'conflict', dispatched: false, reason: 'journal-conflict' })
    assert.equal(journal.status(plan.key, plan.digest), 'conflict')
    assert.equal(lookupCalls, 0)
  })

  it('fails closed on stale or ambiguous receipts and keeps journal uncertain', async t => {
    const journal = new Journal(':memory:')
    t.after(() => journal.close())
    const plan = propose(makeScene(), 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
    const seat = makeReadOnlySeat(makeScene({ revision: 1, split: 186 }))

    const cases = [
      ['invalid-receipts', [, makeReceipt(plan)]],
      ['invalid-receipts', [makeReceipt(plan), {cursor: -1}]],
      ['stale-or-missing-receipt', []],
      ['stale-or-missing-receipt', [makeReceipt(plan, { cursor: 4 })]],
      ['stale-or-missing-receipt', [makeReceipt(plan, { cursor: 2 })]],
      ['ambiguous-cursor', [
        makeReceipt(plan, { cursor: 5 }),
        makeReceipt(plan, {
          cursor: 5, effectId: 'other', key: 'k2', digest: 'd2',
          before: { ...plan.before, generation: 'timeline-gen-0002' },
          after: { ...plan.after, generation: 'timeline-gen-0002' },
        }),
      ]],
      ['ambiguous-receipts', [makeReceipt(plan, { cursor: 5 }), makeReceipt(plan, { cursor: 6 })]],
      ['ambiguous-receipts', [
        makeReceipt(plan, { cursor: 5 }),
        makeReceipt(plan, { cursor: 6, effectId: 'other-job', key: 'k2', digest: 'd2' }),
      ]],
      ['ambiguous-receipts', [makeReceipt(plan, { cursor: 3 }), makeReceipt(plan, { cursor: 5 })]],
    ]

    for (const [reason, entries] of cases) {
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal, receipts: async () => entries, seat,
      })
      assert.deepEqual(res, { status: 'uncertain', dispatched: false, reason })
    }
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
  })

  it('fails closed on wrong generation in receipt or independent readback', async t => {
    const journal = new Journal(':memory:')
    t.after(() => journal.close())
    const plan = propose(makeScene(), 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')

    const wrongReceiptGen = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan, {
        before: { ...plan.before, generation: 'timeline-gen-9999' },
        after: { ...plan.after, generation: 'timeline-gen-9999' },
      })],
      seat: makeReadOnlySeat(makeScene({ revision: 1, split: 186 })),
    })
    assert.deepEqual(wrongReceiptGen, { status: 'uncertain', dispatched: false, reason: 'wrong-generation' })

    const wrongLiveGen = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan)],
      seat: makeReadOnlySeat(makeScene({ generation: 'timeline-gen-9999', revision: 1, split: 186 })),
    })
    assert.deepEqual(wrongLiveGen, { status: 'uncertain', dispatched: false, reason: 'wrong-generation' })
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
  })

  it('fails closed on identity/state mismatch, failed readback, or tampered plan', async t => {
    const journal = new Journal(':memory:')
    t.after(() => journal.close())
    const plan = propose(makeScene(), 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')

    for (const override of [
      { effectId: 'wrong-effect' }, { key: 'wrong-key' }, { digest: 'wrong-digest' },
      { operation: { ...OP, verb: 'export' } },
      { before: { ...plan.before, split: 174 } }, { after: { ...plan.after, split: 192 } },
    ]) {
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => [makeReceipt(plan, override)],
        seat: makeReadOnlySeat(makeScene({ revision: 1, split: 186 })),
      })
      assert.deepEqual(res, { status: 'uncertain', dispatched: false, reason: 'receipt-mismatch' })
    }

    const staleObserved = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan)],
      seat: makeReadOnlySeat(makeScene({ revision: 0, split: 180 })),
    })
    assert.deepEqual(staleObserved, { status: 'uncertain', dispatched: false, reason: 'readback-mismatch' })

    const failedCheck = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan)],
      seat: makeReadOnlySeat(makeScene({ revision: 1, split: 186 }), false),
    })
    assert.deepEqual(failedCheck, { status: 'uncertain', dispatched: false, reason: 'readback-failed' })

    const badPlan = await reconcile({
      effectId: EFFECT_ID, plan: { ...plan, digest: 'tampered' }, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan)],
      seat: makeReadOnlySeat(makeScene({ revision: 1, split: 186 })),
    })
    assert.deepEqual(badPlan, { status: 'invalid', dispatched: false, reason: 'invalid-plan' })
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
  })
})
