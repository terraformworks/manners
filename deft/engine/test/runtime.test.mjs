import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { routeOperation } from '../policy.mjs'
import * as runtime from '../trim.mjs'
const effectId = 'job-A.trim-1'
const propose = (scene, coverage) => runtime.propose(scene, coverage, effectId)
const execute = options => runtime.execute({effectId, ...options})

const basePolicy = Object.freeze({ apps: ['Cutroom'], verbs: ['trim'], localOnly: true })
const baseOp = Object.freeze({ app: 'Cutroom', verb: 'trim', effect: 'edit-copy' })

const makeScene = (overrides = {}) => ({
  app: 'Cutroom',
  surface: 'rough-cut',
  generation: 'timeline-gen-0001',
  revision: 0,
  split: 180,
  total: 360,
  locked: false,
  ...overrides,
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeJournal({ onClaim, onVerify } = {}) {
  const entries = new Map()
  const calls = []
  return {
    entries,
    calls,
    claim(key, digest) {
      calls.push({ op: 'claim', key, digest })
      const existing = entries.get(key)
      if (existing) return existing.digest === digest ? 'duplicate' : 'conflict'
      entries.set(key, { digest, verified: false })
      onClaim?.(key, digest)
      return 'claimed'
    },
    verify(key, digest) {
      calls.push({ op: 'verify', key, digest })
      const existing = entries.get(key)
      if (!existing || existing.digest !== digest) throw Error('Unknown claim')
      onVerify?.(key, digest)
      existing.verified = true
    },
  }
}

function makeSeat(opts = {}) {
  let scene = opts.rawScene !== undefined ? opts.rawScene : makeScene(opts.scene)
  let coverage = opts.coverage ?? 'miss'
  const calls = { observe: 0, coverage: 0, trim: 0, check: 0 }

  const seat = {
    calls,
    get scene() { return scene },
    setScene(next) { scene = typeof next === 'function' ? next(scene) : next },
    setCoverage(next) { coverage = next },
    async observe() {
      calls.observe += 1
      if (opts.observe) return opts.observe({ count: calls.observe, scene, seat })
      return scene && typeof scene === 'object' ? { ...scene } : scene
    },
    async coverage() {
      calls.coverage += 1
      if (opts.onCoverage) return opts.onCoverage({ count: calls.coverage, coverage, seat })
      return coverage
    },
    async trim(plan, signal) {
      calls.trim += 1
      if (opts.trim) return opts.trim({ count: calls.trim, plan, signal, scene, seat })
      signal?.throwIfAborted()
      if (opts.checkBinding && (
        !scene ||
        scene.app !== 'Cutroom' ||
        scene.surface !== 'rough-cut' ||
        scene.locked !== false ||
        scene.generation !== plan.before.generation ||
        scene.revision !== plan.before.revision ||
        scene.split !== plan.before.split ||
        scene.total !== plan.before.total
      )) {
        throw Error('Binding changed during input')
      }
      scene = { ...scene, split: scene.split + 6, revision: scene.revision + 1 }
    },
    async check(plan) {
      calls.check += 1
      if (opts.check) return opts.check({ count: calls.check, plan, scene, seat })
      return Boolean(
        scene &&
        scene.generation === plan.after.generation &&
        scene.revision === plan.after.revision &&
        scene.split === plan.after.split &&
        scene.total === plan.after.total
      )
    },
  }
  return seat
}

describe('policy.routeOperation', () => {
  it('routes known coverage values and holds on unknown or prototype keys', () => {
    const known = [
      ['covered', { route: 'connector', reason: 'covered' }],
      ['miss', { route: 'gui', reason: 'miss' }],
      ['denied', { route: 'hold', reason: 'denied' }],
      ['uncertain', { route: 'reconcile', reason: 'uncertain' }],
    ]
    for (const [coverage, expected] of known) {
      assert.deepEqual(routeOperation({ policy: basePolicy, operation: baseOp, coverage }), expected)
    }

    for (const bad of [undefined, null, '', 'bypass', 42, 'toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      assert.deepEqual(
        routeOperation({ policy: basePolicy, operation: baseOp, coverage: bad }),
        { route: 'hold', reason: 'unknown coverage' },
      )
    }
  })

  it('enforces scope, protected boundaries, and allowed effects', () => {
    assert.deepEqual(routeOperation(), { route: 'hold', reason: 'out of scope' })
    assert.deepEqual(
      routeOperation({ policy: { ...basePolicy, localOnly: 'yes' }, operation: baseOp, coverage: 'miss' }),
      { route: 'hold', reason: 'out of scope' },
    )
    assert.deepEqual(
      routeOperation({ policy: basePolicy, operation: { ...baseOp, app: 'Mail' }, coverage: 'miss' }),
      { route: 'hold', reason: 'out of scope' },
    )
    assert.deepEqual(
      routeOperation({ policy: basePolicy, operation: { ...baseOp, verb: 'export' }, coverage: 'miss' }),
      { route: 'hold', reason: 'out of scope' },
    )

    for (const op of [
      { ...baseOp, secure: true },
      { ...baseOp, secure: null },
      { ...baseOp, secure: 'false' },
      { ...baseOp, remote: true },
      { ...baseOp, remote: null },
      { ...baseOp, remote: 'false' },
    ]) {
      assert.deepEqual(
        routeOperation({ policy: basePolicy, operation: op, coverage: 'miss' }),
        { route: 'hold', reason: 'protected' },
      )
    }

    assert.deepEqual(
      routeOperation({
        policy: { ...basePolicy, localOnly: false },
        operation: { ...baseOp, remote: true, secure: false },
        coverage: 'miss',
      }),
      { route: 'gui', reason: 'miss' },
    )

    for (const effect of ['read', 'navigate', 'edit-copy']) {
      assert.deepEqual(
        routeOperation({ policy: basePolicy, operation: { ...baseOp, effect }, coverage: 'miss' }),
        { route: 'gui', reason: 'miss' },
      )
    }
    for (const effect of ['delete', 'submit', 'send', undefined, '']) {
      assert.deepEqual(
        routeOperation({ policy: basePolicy, operation: { ...baseOp, effect }, coverage: 'miss' }),
        { route: 'hold', reason: 'unsupported effect' },
      )
    }
  })
})

describe('trim.propose', () => {
  it('returns non-gui policy routes before inspecting the scene', () => {
    assert.deepEqual(propose(null, 'covered'), { route: 'connector', reason: 'covered' })
    assert.deepEqual(propose(null, 'denied'), { route: 'hold', reason: 'denied' })
    assert.deepEqual(propose(null, 'uncertain'), { route: 'reconcile', reason: 'uncertain' })
    assert.deepEqual(propose(null, 'unknown'), { route: 'hold', reason: 'unknown coverage' })
    assert.deepEqual(propose(null, undefined), { route: 'hold', reason: 'unknown coverage' })
  })

  it('produces a frozen deterministic gui plan and enforces handle bounds', () => {
    const plan = propose(makeScene({ split: 234, revision: 4 }), 'miss')
    assert.equal(plan.route, 'gui')
    assert.match(plan.key, /^[a-f0-9]{64}$/)
    assert.match(plan.digest, /^[a-f0-9]{64}$/)
    assert.deepEqual(plan.before, { generation: 'timeline-gen-0001', revision: 4, split: 234, total: 360 })
    assert.deepEqual(plan.after, { generation: 'timeline-gen-0001', revision: 5, split: 240, total: 360 })
    assert.equal(Object.isFrozen(plan), true)
    assert.equal(Object.isFrozen(plan.before), true)
    assert.equal(Object.isFrozen(plan.after), true)

    const same = propose(makeScene({ split: 234, revision: 4 }), 'miss')
    assert.equal(same.key, plan.key)
    assert.equal(same.digest, plan.digest)

    const diffSplit = propose(makeScene({ split: 228, revision: 4 }), 'miss')
    assert.equal(diffSplit.key, plan.key)
    assert.notEqual(diffSplit.digest, plan.digest)

    const diffRev = propose(makeScene({ split: 234, revision: 5 }), 'miss')
    assert.equal(diffRev.key, plan.key)
    assert.notEqual(diffRev.digest, plan.digest)

    assert.throws(() => propose(makeScene({ split: 235 }), 'miss'), /Trim exceeds available handles/)
    assert.throws(() => propose(makeScene({ split: 240 }), 'miss'), /Trim exceeds available handles/)
  })

  it('rejects wrong targets and malformed timelines', () => {
    const badScenes = [
      null,
      undefined,
      {},
      makeScene({ app: 'Mail' }),
      makeScene({ app: 'cutroom' }),
      makeScene({ surface: 'export' }),
      makeScene({ locked: true }),
      makeScene({ locked: undefined }),
      makeScene({ total: 359 }),
      makeScene({ total: '360' }),
      makeScene({ generation: 'short-12345' }),
      makeScene({ generation: 'a'.repeat(65) }),
      makeScene({ generation: 'bad_gen_000001' }),
      makeScene({ revision: -1 }),
      makeScene({ revision: 1.5 }),
      makeScene({ split: 119 }),
      makeScene({ split: 241 }),
      makeScene({ split: 180.5 }),
    ]
    for (const scene of badScenes) {
      assert.throws(() => propose(scene, 'miss'), /No eligible timeline/)
    }
  })
})

describe('trim.execute — coverage and happy path', () => {
  it('verifies and records a valid single trim', async () => {
    const seat = makeSeat()
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal })
    assert.deepEqual(res, { status: 'verified', dispatched: true, observed: plan.after })
    assert.deepEqual(seat.calls, { observe: 2, coverage: 1, trim: 1, check: 1 })
    assert.deepEqual(journal.entries.get(plan.key), { digest: plan.digest, verified: true })
  })

  it('returns stale without claiming or trimming when coverage flips away from miss', async () => {
    for (const nextCoverage of ['covered', 'denied', 'uncertain', 'bogus', undefined]) {
      const seat = makeSeat()
      const journal = makeJournal()
      const plan = propose(seat.scene, 'miss')
      seat.setCoverage(nextCoverage)

      const res = await execute({ plan, seat, journal })
      assert.deepEqual(res, { status: 'stale' })
      assert.equal(journal.entries.size, 0)
      assert.equal(seat.calls.trim, 0)
      assert.equal(seat.calls.check, 0)
    }
  })

  it('rejects non-gui or tampered plans as stale without claiming', async () => {
    const seat = makeSeat()
    const valid = propose(seat.scene, 'miss')
    const badPlans = [
      propose(seat.scene, 'covered'),
      { ...valid, key: '0'.repeat(64) },
      { ...valid, digest: '0'.repeat(64) },
    ]
    for (const badPlan of badPlans) {
      const journal = makeJournal()
      const testSeat = makeSeat()
      const res = await execute({ plan: badPlan, seat: testSeat, journal })
      assert.deepEqual(res, { status: 'stale' })
      assert.equal(journal.entries.size, 0)
      assert.equal(testSeat.calls.trim, 0)
    }
  })
})

describe('trim.execute — duplicates and no-retry after claim', () => {
  it('blocks replay of an already-verified plan even if an adversarial seat re-presents before state', async () => {
    const seat = makeSeat()
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const first = await execute({ plan, seat, journal })
    assert.equal(first.status, 'verified')

    seat.setScene(makeScene())
    const second = await execute({ plan, seat, journal })
    assert.deepEqual(second, { status: 'duplicate', dispatched: false })
    assert.equal(seat.calls.trim, 1)
    assert.equal(journal.calls.filter(c => c.op === 'verify').length, 1)
  })

  it('blocks retry after an uncertain claim so trim is never dispatched twice', async () => {
    const failingSeat = makeSeat({
      async trim() { throw Error('seat crashed mid-input') },
    })
    const journal = makeJournal()
    const plan = propose(failingSeat.scene, 'miss')

    const first = await execute({ plan, seat: failingSeat, journal })
    assert.deepEqual(first, { status: 'uncertain' })
    assert.equal(failingSeat.calls.trim, 1)
    assert.equal(journal.entries.get(plan.key).verified, false)

    const retrySeat = makeSeat()
    const second = await execute({ plan, seat: retrySeat, journal })
    assert.deepEqual(second, { status: 'duplicate', dispatched: false })
    assert.equal(retrySeat.calls.trim, 0)
  })

  it('blocks conflicting digest under the same claim key', async () => {
    const journal = makeJournal()
    const planA = propose(makeScene({ split: 180, revision: 0 }), 'miss')
    const planB = propose(makeScene({ split: 186, revision: 0 }), 'miss')
    assert.equal(planA.key, planB.key)
    assert.notEqual(planA.digest, planB.digest)

    assert.equal(journal.claim(planA.key, planA.digest), 'claimed')

    const seatB = makeSeat({ scene: { split: 186, revision: 0 } })
    const res = await execute({ plan: planB, seat: seatB, journal })
    assert.deepEqual(res, { status: 'conflict', dispatched: false })
    assert.equal(seatB.calls.trim, 0)
  })
})

describe('trim.execute — adversarial races', () => {
  it('allows only one dispatch when two executions race on the same plan', async () => {
    const bothObserved = deferred()
    const seat = makeSeat({
      async observe({ count, scene }) {
        if (count === 1) await bothObserved.promise
        if (count === 2) bothObserved.resolve()
        return { ...scene }
      },
      async trim({ plan, seat: s }) {
        await Promise.resolve()
        s.setScene({ ...s.scene, split: plan.after.split, revision: plan.after.revision })
      },
    })
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const results = await Promise.all([
      execute({ plan, seat, journal }),
      execute({ plan, seat, journal }),
    ])

    const verified = results.filter(r => r.status === 'verified')
    const duplicates = results.filter(r => r.status === 'duplicate')
    assert.equal(verified.length, 1)
    assert.equal(duplicates.length, 1)
    assert.deepEqual(verified[0], { status: 'verified', dispatched: true, observed: plan.after })
    assert.deepEqual(duplicates[0], { status: 'duplicate', dispatched: false })
    assert.equal(seat.calls.trim, 1)
    assert.equal(journal.entries.get(plan.key).verified, true)
  })

  it('returns stale when timeline drifts before execute observes', async () => {
    const plan = propose(makeScene(), 'miss')
    for (const drift of [{ revision: 1 }, { split: 186 }, { generation: 'timeline-gen-0002' }]) {
      const seat = makeSeat({ scene: drift })
      const journal = makeJournal()
      const res = await execute({ plan, seat, journal })
      assert.deepEqual(res, { status: 'stale' })
      assert.equal(journal.entries.size, 0)
      assert.equal(seat.calls.trim, 0)
    }
  })

  it('returns uncertain without mutating when binding drifts before atomic seat trim', async () => {
    const seat = makeSeat({
      checkBinding: true,
      onCoverage({ coverage, seat: s }) {
        s.setScene({ ...s.scene, revision: s.scene.revision + 1 })
        return coverage
      },
    })
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(seat.calls.trim, 1)
    assert.equal(seat.scene.split, 180)
    assert.equal(seat.scene.revision, 1)
    assert.equal(journal.entries.get(plan.key).verified, false)

    const retrySeat = makeSeat()
    const retry = await execute({ plan, seat: retrySeat, journal })
    assert.deepEqual(retry, { status: 'duplicate', dispatched: false })
    assert.equal(retrySeat.calls.trim, 0)
  })

  it('returns uncertain when adversarial seat ignores drift and trims wrong state', async () => {
    const seat = makeSeat({
      onCoverage({ coverage, seat: s }) {
        s.setScene({ ...s.scene, split: 186 })
        return coverage
      },
    })
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(seat.calls.trim, 1)
    assert.equal(seat.calls.observe, 2)
    assert.equal(seat.calls.check, 0)
    assert.equal(journal.entries.get(plan.key).verified, false)
  })

  it('returns uncertain when external mutation races between trim and post-observe', async () => {
    const seat = makeSeat({
      observe({ count, scene }) {
        if (count === 2) return { ...scene, revision: scene.revision + 1 }
        return { ...scene }
      },
    })
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(seat.calls.trim, 1)
    assert.equal(seat.calls.observe, 2)
    assert.equal(seat.calls.check, 0)
    assert.equal(journal.entries.get(plan.key).verified, false)
  })
})

describe('trim.execute — cancellation', () => {
  it('rejects before observe or claim when signal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort(new Error('pre-aborted'))
    const seat = makeSeat()
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    await assert.rejects(() => execute({ plan, seat, journal, signal: ac.signal }), /pre-aborted/)
    assert.deepEqual(seat.calls, { observe: 0, coverage: 0, trim: 0, check: 0 })
    assert.equal(journal.entries.size, 0)
  })

  it('rejects before claim when aborted during pre-claim observe or coverage', async () => {
    for (const phase of ['observe', 'coverage']) {
      const ac = new AbortController()
      const seat = makeSeat({
        observe: phase === 'observe'
          ? ({ scene }) => { ac.abort(new Error('abort-observe')); return { ...scene } }
          : undefined,
        onCoverage: phase === 'coverage'
          ? ({ coverage }) => { ac.abort(new Error('abort-coverage')); return coverage }
          : undefined,
      })
      const journal = makeJournal()
      const plan = propose(seat.scene, 'miss')

      await assert.rejects(
        () => execute({ plan, seat, journal, signal: ac.signal }),
        new RegExp(`abort-${phase}`),
      )
      assert.equal(journal.entries.size, 0)
      assert.equal(seat.calls.trim, 0)
    }
  })

  it('returns uncertain without trimming when aborted right as claim commits', async () => {
    const ac = new AbortController()
    const seat = makeSeat()
    const journal = makeJournal({
      onClaim: () => ac.abort(new Error('abort-after-claim')),
    })
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal, signal: ac.signal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(seat.calls.trim, 0)
    assert.equal(seat.calls.check, 0)
    assert.equal(journal.entries.get(plan.key).verified, false)

    const retry = await execute({ plan, seat, journal })
    assert.deepEqual(retry, { status: 'duplicate', dispatched: false })
    assert.equal(seat.calls.trim, 0)
  })

  it('forwards signal to seat.trim and returns uncertain when aborted mid-trim', async () => {
    const ac = new AbortController()
    let receivedSignal
    const seat = makeSeat({
      async trim({ signal }) {
        receivedSignal = signal
        ac.abort(new Error('abort-mid-trim'))
        signal.throwIfAborted()
      },
    })
    const journal = makeJournal()
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal, signal: ac.signal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(receivedSignal, ac.signal)
    assert.equal(seat.calls.trim, 1)
    assert.equal(seat.calls.observe, 1)
    assert.equal(seat.calls.check, 0)
    assert.equal(journal.entries.get(plan.key).verified, false)

    const retrySeat = makeSeat()
    const retry = await execute({ plan, seat: retrySeat, journal })
    assert.deepEqual(retry, { status: 'duplicate', dispatched: false })
    assert.equal(retrySeat.calls.trim, 0)
  })
})

describe('trim.execute — wrong target', () => {
  it('blocks wrong app, wrong surface, locked timeline, and exhausted handles before claim', async () => {
    const plan = propose(makeScene(), 'miss')
    const cases = [
      [{ app: 'Terminal' }, /No eligible timeline/],
      [{ surface: 'settings' }, /No eligible timeline/],
      [{ locked: true }, /No eligible timeline/],
      [{ split: 235 }, /Trim exceeds available handles/],
    ]
    for (const [override, pattern] of cases) {
      const seat = makeSeat({ scene: override })
      const journal = makeJournal()
      await assert.rejects(() => execute({ plan, seat, journal }), pattern)
      assert.equal(journal.entries.size, 0)
      assert.equal(seat.calls.trim, 0)
    }
  })

  it('returns uncertain when adversarial seat switches focus to a wrong target during trim', async () => {
    const postStates = [
      makeScene({ app: 'Notes', split: 186, revision: 1 }),
      makeScene({ surface: 'export', split: 186, revision: 1 }),
      makeScene({ locked: true, split: 186, revision: 1 }),
      makeScene({ generation: 'wrong-timeline-0009', split: 186, revision: 1 }),
    ]
    for (const wrongAfter of postStates) {
      const seat = makeSeat({
        async trim({ seat: s }) { s.setScene(wrongAfter) },
      })
      const journal = makeJournal()
      const plan = propose(seat.scene, 'miss')

      const res = await execute({ plan, seat, journal })
      assert.deepEqual(res, { status: 'uncertain' })
      assert.equal(seat.calls.check, 0)
      assert.equal(journal.entries.get(plan.key).verified, false)
    }
  })
})

describe('trim.execute — no independent proof', () => {
  it('requires an explicit boolean proof', async () => {
    for (const verdict of [false, undefined, null, 0, '', 'false', {}, 1]) {
      const seat = makeSeat({ check: async () => verdict })
      const journal = makeJournal()
      const plan = propose(seat.scene, 'miss')

      const res = await execute({ plan, seat, journal })
      assert.deepEqual(res, { status: 'uncertain' })
      assert.equal(seat.calls.trim, 1)
      assert.equal(seat.calls.observe, 2)
      assert.equal(seat.calls.check, 1)
      assert.equal(journal.entries.get(plan.key).verified, false)
    }
  })

  it('returns uncertain when seat.check throws or is missing', async () => {
    const throwingSeat = makeSeat({
      async check() { throw Error('verifier offline') },
    })
    const journalA = makeJournal()
    const plan = propose(throwingSeat.scene, 'miss')

    assert.deepEqual(await execute({ plan, seat: throwingSeat, journal: journalA }), { status: 'uncertain' })
    assert.equal(journalA.entries.get(plan.key).verified, false)

    const missingCheckSeat = makeSeat()
    delete missingCheckSeat.check
    const journalB = makeJournal()

    assert.deepEqual(await execute({ plan, seat: missingCheckSeat, journal: journalB }), { status: 'uncertain' })
    assert.equal(journalB.entries.get(plan.key).verified, false)
  })

  it('returns uncertain when seat.check claims true but post-trim observe does not prove after state', async () => {
    const cases = [
      makeSeat({
        async trim() {},
        async check() { return true },
      }),
      makeSeat({
        async trim({ seat: s }) { s.setScene({ ...s.scene, split: s.scene.split + 5, revision: s.scene.revision + 1 }) },
        async check() { return true },
      }),
      makeSeat({
        observe({ count, scene }) {
          if (count === 2) throw Error('observe unavailable')
          return { ...scene }
        },
        async check() { return true },
      }),
    ]
    for (const seat of cases) {
      const journal = makeJournal()
      const plan = propose(seat.scene, 'miss')

      const res = await execute({ plan, seat, journal })
      assert.deepEqual(res, { status: 'uncertain' })
      assert.equal(seat.calls.check, 0)
      assert.equal(journal.entries.get(plan.key).verified, false)
    }
  })

  it('returns uncertain if journal.verify throws after trim and proof', async () => {
    const seat = makeSeat()
    const journal = makeJournal({
      onVerify() { throw Error('journal write failed') },
    })
    const plan = propose(seat.scene, 'miss')

    const res = await execute({ plan, seat, journal })
    assert.deepEqual(res, { status: 'uncertain' })
    assert.equal(journal.entries.get(plan.key).verified, false)
  })
})

  describe('one claim per logical request', () => {
    it('rejects a fresh plan after an acknowledged input with no independent proof', async () => {
      const seat = makeSeat({check: () => false})
      const journal = makeJournal()
      const initial = propose(seat.scene,'miss')
      assert.equal((await execute({plan:initial,seat,journal})).status,'uncertain')
      seat.setScene({...initial.after,generation:'timeline-gen-0002',app:'Cutroom',surface:'rough-cut',locked:false})
      const replanned = propose(seat.scene,'miss')
      assert.equal(replanned.key,initial.key)
      assert.equal((await execute({plan:replanned,seat,journal})).status,'conflict')
      assert.equal(seat.calls.trim,1)
    })
    it('holds null proposals and refuses an unstated operation ID', async () => {
      assert.equal(routeOperation(null).route,'hold')
      assert.equal((await execute({plan:null})).status,'stale')
      assert.throws(()=>runtime.propose(makeScene(),'miss'),/effect ID/)
    })
    it('keeps the journal unresolved if cancelled during grading', async()=>{
      const controller=new AbortController()
      const journal=makeJournal()
      const seat=makeSeat({check:()=>{controller.abort();return true}})
      const plan=propose(seat.scene,'miss')
      assert.equal((await execute({plan,seat,journal,signal:controller.signal})).status,'uncertain')
      assert.equal(journal.entries.get(plan.key).verified,false)
    })
  })
