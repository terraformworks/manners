import { propose } from './trim.mjs'

const OP = Object.freeze({ app: 'Cutroom', verb: 'trim', effect: 'edit-copy' })
const SURFACE = 'rough-cut'
const GEN_RE = /^[a-z0-9-]{12,64}$/i
const STATE_KEYS = ['generation', 'revision', 'split', 'total']
const OP_KEYS = ['app', 'effect', 'verb']

const fail = (status, reason) => ({ status, dispatched: false, reason })

function hasExactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === expected.length && expected.every(k => Object.hasOwn(value, k))
}

function normalizeState(state) {
  if (!hasExactKeys(state, STATE_KEYS)) return null
  const { generation, revision, split, total } = state
  if (typeof generation !== 'string' || !GEN_RE.test(generation) ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      !Number.isSafeInteger(split) || split < 120 || split > 240 ||
      total !== 360) return null
  return { generation, revision, split, total }
}

function validateScene(scene) {
  if (!scene || typeof scene !== 'object' || scene.app !== OP.app ||
      scene.surface !== SURFACE || scene.locked !== false) return null
  return normalizeState({
    generation: scene.generation, revision: scene.revision, split: scene.split, total: scene.total,
  })
}

const sameState = (a, b) => Boolean(
  a && b && a.generation === b.generation && a.revision === b.revision &&
  a.split === b.split && a.total === b.total,
)

const matchesOperation = r => Boolean(
  hasExactKeys(r.operation, OP_KEYS) && r.operation.app === OP.app &&
  r.operation.verb === OP.verb && r.operation.effect === OP.effect && r.surface === SURFACE,
)

const sameTask = (r, effectId, expected) =>
  r.effectId === effectId || r.key === expected.key || r.digest === expected.digest

const touchesGeneration = (r, gen) =>
  r.before?.generation === gen || r.after?.generation === gen

function hasReceiptIdentity(r) {
  const id = v => typeof v === 'string' && v.length <= 256 && v.trim().length > 0
  return [r.effectId, r.key, r.digest, r.surface].every(id) &&
    hasExactKeys(r.operation, OP_KEYS) && OP_KEYS.every(k => id(r.operation[k])) &&
    normalizeState(r.before) && normalizeState(r.after)
}

function verifyPlan(plan, effectId) {
  if (!plan || typeof plan !== 'object' || plan.route !== 'gui') return null
  const before = normalizeState(plan.before), after = normalizeState(plan.after)
  if (!before || !after) return null
  let expected
  try {
    expected = propose({ app: OP.app, surface: SURFACE, locked: false, ...before }, 'miss', effectId)
  } catch {
    return null
  }
  if (expected.route !== 'gui' || plan.key !== expected.key || plan.digest !== expected.digest ||
      !sameState(before, expected.before) || !sameState(after, expected.after)) return null
  return expected
}

function journalBlock(status) {
  if (status === 'missing') return fail('missing', 'no-prior-claim')
  if (status === 'conflict') return fail('conflict', 'journal-conflict')
  return fail('uncertain', 'invalid-journal-status')
}

// Read-only post-dispatch reconciliation for trim.mjs and journal.mjs.
// Never calls seat.trim or journal.claim; verifies only on a unique newer matching
// receipt plus independent live readback.
export async function reconcile({
  effectId, plan, beforeCursor, journal, receipts, seat, initial, signal,
} = {}) {
  signal?.throwIfAborted()
  const expected = verifyPlan(plan, effectId)
  if (!expected) return fail('invalid', 'invalid-plan')
  if (!Number.isSafeInteger(beforeCursor) || beforeCursor < 0) return fail('invalid', 'invalid-cursor')
  if (initial !== undefined && !sameState(validateScene(initial), expected.before)) {
    return fail('invalid', 'invalid-initial')
  }
  if (typeof journal?.status !== 'function' || typeof journal?.verify !== 'function' ||
      typeof receipts !== 'function' || typeof seat?.observe !== 'function' ||
      typeof seat?.check !== 'function') return fail('invalid', 'invalid-dependencies')

  const prior = journal.status(expected.key, expected.digest)
  // Repeat callers must still present attributable evidence and a live readback.
  if (prior !== 'uncertain' && prior !== 'verified') return journalBlock(prior)

  let list
  try {
    list = await receipts(Object.freeze({
      effectId, key: expected.key, digest: expected.digest, operation: OP,
      surface: SURFACE, generation: expected.before.generation, beforeCursor,
    }), signal)
  } catch (err) {
    if (signal?.aborted) throw err
    return fail('uncertain', 'receipt-lookup-failed')
  }
  signal?.throwIfAborted()

  if (!Array.isArray(list)) return fail('uncertain', 'invalid-receipts')
  // Array.some/filter skip holes. An incomplete lookup cannot establish uniqueness.
  for (const r of list) {
    if (!r || typeof r !== 'object' || Array.isArray(r) ||
        !Number.isSafeInteger(r.cursor) || r.cursor < 0) {
      return fail('uncertain', 'invalid-receipts')
    }
  }
  const stale = list.filter(r => r.cursor <= beforeCursor)
  const newer = list.filter(r => r.cursor > beforeCursor)
  if (newer.length === 0) return fail('uncertain', 'stale-or-missing-receipt')
  if (new Set(newer.map(r => r.cursor)).size !== newer.length) return fail('uncertain', 'ambiguous-cursor')
  if (stale.some(r => sameTask(r, effectId, expected))) return fail('uncertain', 'ambiguous-receipts')

  const correlated = newer.filter(r => sameTask(r, effectId, expected))
  const sameGen = newer.filter(r => touchesGeneration(r, expected.before.generation))
  if (correlated.length > 1 || sameGen.length > 1) return fail('uncertain', 'ambiguous-receipts')

  const matches = newer.filter(r =>
    matchesOperation(r) &&
    r.effectId === effectId && r.key === expected.key && r.digest === expected.digest &&
    sameState(normalizeState(r.before), expected.before) &&
    sameState(normalizeState(r.after), expected.after),
  )
  if (matches.length !== 1) {
    const wrongGen = correlated.length === 1 && (
      correlated[0].before?.generation !== expected.before.generation ||
      correlated[0].after?.generation !== expected.after.generation
    )
    return fail('uncertain', wrongGen ? 'wrong-generation' : 'receipt-mismatch')
  }
  const match = matches[0]
  // An unidentifiable sibling cannot be ruled out as a competing submission.
  if (!list.every(hasReceiptIdentity)) return fail('uncertain', 'invalid-receipts')

  let rawObserved
  try {
    rawObserved = await seat.observe(signal)
  } catch (err) {
    if (signal?.aborted) throw err
    return fail('uncertain', 'readback-error')
  }
  signal?.throwIfAborted()

  const observed = validateScene(rawObserved)
  if (!observed) return fail('uncertain', 'invalid-readback')
  if (observed.generation !== expected.after.generation) return fail('uncertain', 'wrong-generation')
  if (!sameState(observed, expected.after)) return fail('uncertain', 'readback-mismatch')

  const initialScene = initial ?? Object.freeze({ app: OP.app, surface: SURFACE, locked: false, ...expected.before })
  let checked
  try {
    checked = await seat.check(expected, initialScene, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    return fail('uncertain', 'readback-error')
  }
  signal?.throwIfAborted()
  if (checked !== true) return fail('uncertain', 'readback-failed')

  const latest = journal.status(expected.key, expected.digest)
  if (latest === 'verified') {
    return { status: 'verified', dispatched: false, alreadyVerified: true, cursor: match.cursor, observed }
  }
  if (latest !== 'uncertain') return journalBlock(latest)

  journal.verify(expected.key, expected.digest)
  return { status: 'verified', dispatched: false, cursor: match.cursor, observed }
}
