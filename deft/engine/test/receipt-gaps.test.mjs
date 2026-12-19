import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../journal.mjs'
import { propose, execute } from '../trim.mjs'
import { reconcile } from '../recovery.mjs'

const EFFECT_ID = 'gap-trim-001'
const OP = Object.freeze({ app: 'Cutroom', verb: 'trim', effect: 'edit-copy' })

const makeScene = (overrides = {}) => ({
  app: 'Cutroom', surface: 'rough-cut', generation: 'timeline-gen-0001',
  revision: 0, split: 180, total: 360, locked: false, ...overrides,
})

const makeReceipt = (plan, overrides = {}) => ({
  cursor: 5, operation: { ...OP }, surface: 'rough-cut', effectId: EFFECT_ID,
  key: plan.key, digest: plan.digest, before: { ...plan.before }, after: { ...plan.after },
  ...overrides,
})

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function openTempJournal(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-receipt-gaps-'))
  const dbPath = join(dir, 'proof.db')
  const handles = []
  const reopen = () => { const j = new Journal(dbPath); handles.push(j); return j }
  t.after(() => {
    for (const j of handles) { try { j.close() } catch {} }
    rmSync(dir, { recursive: true, force: true })
  })
  return { dbPath, journal: reopen(), reopen }
}

function makeSeat(scene, { observe, check, checkResult = true, initialWrites = 1 } = {}) {
  const calls = { observe: 0, check: 0, trim: 0 }
  let writes = initialWrites
  return {
    calls,
    get writes() { return writes },
    async coverage() { return 'miss' },
    async observe(signal) {
      calls.observe += 1
      return observe ? observe(signal) : { ...scene }
    },
    async check(plan, initial, signal) {
      calls.check += 1
      return check ? check(plan, initial, signal) : checkResult
    },
    async trim() {
      calls.trim += 1
      writes += 1
      throw Error('must not perform a second write')
    },
  }
}

describe('recovery.reconcile — sparse and malformed receipt entries', () => {
  it('rejects sparse arrays, non-arrays, and invalid-cursor or primitive entries without verifying', async t => {
    const { journal, reopen } = openTempJournal(t)
    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')

    const trailHole = [makeReceipt(plan)]
    trailHole.length = 2
    const deletedHole = [
      makeReceipt(plan, {
        cursor: 3, effectId: 'prev-0', key: 'prev-k', digest: 'prev-d',
        before: { ...plan.before, generation: 'timeline-gen-0000' },
        after: { ...plan.after, generation: 'timeline-gen-0000' },
      }),
      makeReceipt(plan),
    ]
    delete deletedHole[0]

    const malformedLists = [
      [, makeReceipt(plan)],
      trailHole,
      deletedHole,
      new Array(2),
      null,
      undefined,
      {},
      '[]',
      new Set([makeReceipt(plan)]),
      [null, makeReceipt(plan)],
      [undefined, makeReceipt(plan)],
      [[makeReceipt(plan)]],
      ['corrupt-entry', makeReceipt(plan)],
      [makeReceipt(plan, { cursor: -1 })],
      [makeReceipt(plan, { cursor: 1.5 })],
      [makeReceipt(plan, { cursor: NaN })],
      [makeReceipt(plan, { cursor: Infinity })],
      [makeReceipt(plan, { cursor: '5' })],
      [makeReceipt(plan, { cursor: Number.MAX_SAFE_INTEGER + 1 })],
      [makeReceipt(plan, { cursor: undefined })],
    ]

    const seat = makeSeat(makeScene({ revision: 1, split: 186 }))
    for (const entries of malformedLists) {
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => entries, seat, initial: beforeScene,
      })
      assert.deepEqual(res, { status: 'uncertain', dispatched: false, reason: 'invalid-receipts' })
    }
    assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
    assert.equal(seat.writes, 1)
  })

  it('rejects malformed operation, surface, and state payloads on matching-cursor receipts', async t => {
    const { journal, reopen } = openTempJournal(t)
    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
    const seat = makeSeat(makeScene({ revision: 1, split: 186 }))

    const badPayloads = [
      { operation: null },
      { operation: { ...OP, extra: true } },
      { surface: 'final-cut' },
      { before: null },
      { after: { ...plan.after, extra: 1 } },
    ]
    for (const override of badPayloads) {
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => [makeReceipt(plan, override)], seat, initial: beforeScene,
      })
      assert.equal(res.status, 'uncertain')
      assert.equal(res.dispatched, false)
    }
    assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
    assert.equal(seat.writes, 1)
  })

  it('refuses verification when a malformed sibling entry has a valid cursor but missing or corrupt identity/state fields', async t => {
    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)

    const siblingCases = [
      [makeReceipt(plan, { cursor: 5 }), { cursor: 6 }],
      [
        makeReceipt(plan, { cursor: 5 }),
        {
          cursor: 6, operation: { ...OP }, surface: 'rough-cut',
          effectId: 'other-job', key: 'other-key', digest: 'other-digest',
          before: 'corrupt', after: null,
        },
      ],
      [{ cursor: 3 }, makeReceipt(plan, { cursor: 5 })],
    ]

    for (const entries of siblingCases) {
      const { journal, reopen } = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const seat = makeSeat(makeScene({ revision: 1, split: 186 }))
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => entries, seat, initial: beforeScene,
      })
      assert.equal(res.status, 'uncertain')
      assert.equal(res.dispatched, false)
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      assert.equal(seat.calls.trim, 0)
      assert.equal(seat.writes, 1)
    }
  })
})

describe('recovery.reconcile — stale cursor', () => {
  it('rejects invalid beforeCursor values before receipt lookup or journal verification', async t => {
    const { journal, reopen } = openTempJournal(t)
    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
    const seat = makeSeat(makeScene({ revision: 1, split: 186 }))
    let lookups = 0

    for (const badCursor of [-1, 1.5, NaN, Infinity, '4', null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: badCursor, journal,
        receipts: async () => { lookups += 1; return [makeReceipt(plan)] }, seat, initial: beforeScene,
      })
      assert.deepEqual(res, { status: 'invalid', dispatched: false, reason: 'invalid-cursor' })
    }
    assert.equal(lookups, 0)
    assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
    assert.equal(seat.calls.trim, 0)
    assert.equal(seat.writes, 1)
  })

  it('rejects receipts at or before beforeCursor including zero boundary and stale task overlap', async t => {
    const { journal, reopen } = openTempJournal(t)
    const beforeScene = makeScene()
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
    const seat = makeSeat(makeScene({ revision: 1, split: 186 }))

    const unrelatedNewer = makeReceipt(plan, {
      cursor: 5, effectId: 'other-job', key: 'other-k', digest: 'other-d',
      before: { ...plan.before, generation: 'timeline-gen-0002' },
      after: { ...plan.after, generation: 'timeline-gen-0002' },
    })

    const cases = [
      [0, 'stale-or-missing-receipt', [makeReceipt(plan, { cursor: 0 })]],
      [4, 'stale-or-missing-receipt', [makeReceipt(plan, { cursor: 4 })]],
      [4, 'stale-or-missing-receipt', [makeReceipt(plan, { cursor: 2 })]],
      [4, 'ambiguous-receipts', [makeReceipt(plan, { cursor: 3 }), unrelatedNewer]],
      [4, 'ambiguous-receipts', [makeReceipt(plan, { cursor: 3, key: 'k-other', digest: 'd-other' }), makeReceipt(plan, { cursor: 5 })]],
      [4, 'ambiguous-receipts', [makeReceipt(plan, { cursor: 3, effectId: 'e-other', digest: 'd-other' }), makeReceipt(plan, { cursor: 5 })]],
      [4, 'ambiguous-receipts', [makeReceipt(plan, { cursor: 3, effectId: 'e-other', key: 'k-other' }), makeReceipt(plan, { cursor: 5 })]],
    ]

    for (const [beforeCursor, reason, entries] of cases) {
      let seenCursor
      const res = await reconcile({
        effectId: EFFECT_ID, plan, beforeCursor, journal,
        receipts: async query => { seenCursor = query.beforeCursor; return entries },
        seat, initial: beforeScene,
      })
      assert.equal(seenCursor, beforeCursor)
      assert.deepEqual(res, { status: 'uncertain', dispatched: false, reason })
    }
    assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
    assert.equal(seat.writes, 1)
  })
})

describe('recovery.reconcile — prior verified before-state restoration', () => {
  it('refuses false completion and second write when live scene restores to before-state after prior verification', async t => {
    const { journal, reopen } = openTempJournal(t)
    const beforeScene = makeScene()
    const afterScene = makeScene({ revision: 1, split: 186 })
    const plan = propose(beforeScene, 'miss', EFFECT_ID)
    assert.equal(journal.claim(plan.key, plan.digest), 'claimed')

    const afterSeat = makeSeat(afterScene)
    const verified = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
      receipts: async () => [makeReceipt(plan)], seat: afterSeat, initial: beforeScene,
    })
    assert.deepEqual(verified, { status: 'verified', dispatched: false, cursor: 5, observed: plan.after })
    assert.equal(reopen().status(plan.key, plan.digest), 'verified')

    const restoredJournal = reopen()
    const beforeSeat = makeSeat(beforeScene)
    const recRes = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal: restoredJournal,
      receipts: async () => [makeReceipt(plan)], seat: beforeSeat, initial: beforeScene,
    })
    assert.deepEqual(recRes, { status: 'uncertain', dispatched: false, reason: 'readback-mismatch' })
    assert.equal(beforeSeat.calls.check, 0)

    const execRes = await execute({ effectId: EFFECT_ID, plan, seat: beforeSeat, journal: restoredJournal })
    assert.deepEqual(execRes, { status: 'regressed', dispatched: false })
    assert.equal(beforeSeat.calls.trim, 0)
    assert.equal(beforeSeat.writes, 1)

    const missingProof = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal: restoredJournal,
      receipts: async () => [], seat: makeSeat(afterScene), initial: beforeScene,
    })
    assert.deepEqual(missingProof, { status: 'uncertain', dispatched: false, reason: 'stale-or-missing-receipt' })

    const failedCheck = await reconcile({
      effectId: EFFECT_ID, plan, beforeCursor: 4, journal: restoredJournal,
      receipts: async () => [makeReceipt(plan)], seat: makeSeat(afterScene, { checkResult: false }), initial: beforeScene,
    })
    assert.deepEqual(failedCheck, { status: 'uncertain', dispatched: false, reason: 'readback-failed' })
  })
})

describe('recovery.reconcile — cancellation during receipt lookup and readback', () => {
  it('aborts cleanly before start or while receipt lookup is in progress without verifying', async t => {
    const beforeScene = makeScene()
    const afterScene = makeScene({ revision: 1, split: 186 })
    const plan = propose(beforeScene, 'miss', EFFECT_ID)

    // Pre-aborted signal
    {
      const { journal, reopen } = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const ac = new AbortController()
      ac.abort(new Error('pre-aborted'))
      let lookups = 0
      const seat = makeSeat(afterScene)
      await assert.rejects(
        () => reconcile({
          effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
          receipts: async () => { lookups += 1; return [makeReceipt(plan)] },
          seat, initial: beforeScene, signal: ac.signal,
        }),
        /pre-aborted/,
      )
      assert.equal(lookups, 0)
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
    }

    // Abort while receipt lookup rejects on signal
    {
      const { journal, reopen } = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const ac = new AbortController()
      const started = deferred()
      let receivedSignal
      const seat = makeSeat(afterScene)
      const pending = reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: (_query, signal) => new Promise((_res, rej) => {
          receivedSignal = signal
          started.resolve()
          signal.addEventListener('abort', () => rej(signal.reason), { once: true })
        }),
        seat, initial: beforeScene, signal: ac.signal,
      })
      await started.promise
      ac.abort(new Error('cancel-receipt-reject'))
      await assert.rejects(pending, /cancel-receipt-reject/)
      assert.equal(receivedSignal, ac.signal)
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
    }

    // Abort while receipt lookup ignores signal and resolves with valid receipt
    {
      const { journal, reopen } = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const ac = new AbortController()
      const started = deferred()
      const gate = deferred()
      const seat = makeSeat(afterScene)
      const pending = reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => { started.resolve(); return gate.promise },
        seat, initial: beforeScene, signal: ac.signal,
      })
      await started.promise
      ac.abort(new Error('cancel-receipt-resolve'))
      gate.resolve([makeReceipt(plan)])
      await assert.rejects(pending, /cancel-receipt-resolve/)
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      assert.deepEqual(seat.calls, { observe: 0, check: 0, trim: 0 })
      assert.equal(seat.writes, 1)
    }
  })

  it('forwards the same abort signal to each pending readback hook', {timeout: 5000}, async t => {
    const initial = makeScene()
    const plan = propose(initial, 'miss', EFFECT_ID)
    for (const phase of ['observe', 'check']) {
      const {journal, reopen} = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const ac = new AbortController()
      const started = deferred()
      const block = signal => new Promise((_, reject) => {
        started.resolve(signal)
        signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
      })
      const seat = makeSeat(makeScene(plan.after), phase === 'observe'
        ? {observe: block}
        : {check: (_, __, signal) => block(signal)})
      const pending = reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal, initial, seat,
        receipts: async () => [makeReceipt(plan)], signal: ac.signal,
      })
      assert.equal(await started.promise, ac.signal)
      ac.abort(new Error('readback cancelled'))
      await assert.rejects(pending, /readback cancelled/)
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      assert.equal(seat.calls.trim, 0)
      assert.equal(seat.writes, 1)
    }
  })

  it('aborts cleanly while observe or check readback is in progress without marking verified', async t => {
    const beforeScene = makeScene()
    const afterScene = makeScene({ revision: 1, split: 186 })
    const plan = propose(beforeScene, 'miss', EFFECT_ID)

    for (const [phase, settle] of [
      ['observe', 'resolve'],
      ['observe', 'reject'],
      ['check', 'resolve'],
      ['check', 'reject'],
    ]) {
      const { journal, reopen } = openTempJournal(t)
      assert.equal(journal.claim(plan.key, plan.digest), 'claimed')
      const ac = new AbortController()
      const started = deferred()
      const gate = deferred()

      const seat = makeSeat(afterScene, {
        observe: phase === 'observe' ? async () => { started.resolve(); return gate.promise } : undefined,
        check: phase === 'check' ? async () => { started.resolve(); return gate.promise } : undefined,
      })

      const pending = reconcile({
        effectId: EFFECT_ID, plan, beforeCursor: 4, journal,
        receipts: async () => [makeReceipt(plan)],
        seat, initial: beforeScene, signal: ac.signal,
      })
      await started.promise
      ac.abort(new Error(`cancel-${phase}-${settle}`))
      if (settle === 'resolve') gate.resolve(phase === 'observe' ? afterScene : true)
      else gate.reject(new Error(`err-${phase}`))

      await assert.rejects(pending, settle === 'resolve' ? new RegExp(`cancel-${phase}-resolve`) : new RegExp(`err-${phase}`))
      assert.equal(reopen().status(plan.key, plan.digest), 'uncertain')
      if (phase === 'observe') assert.equal(seat.calls.check, 0)
      assert.equal(seat.calls.trim, 0)
      assert.equal(seat.writes, 1)
    }
  })
})
