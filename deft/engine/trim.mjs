import { createHash } from 'node:crypto'
import { routeOperation } from './policy.mjs'

const policy = {apps:['Cutroom'],verbs:['trim'],localOnly:true}
const operation = {app:'Cutroom',verb:'trim',effect:'edit-copy'}
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function validate(scene) {
  if (!scene || scene.app !== operation.app || scene.total !== 360 ||
      !Number.isSafeInteger(scene.revision) || scene.revision < 0 ||
      !Number.isSafeInteger(scene.split) || scene.split < 120 || scene.split > 240 ||
      typeof scene.generation !== 'string' || !/^[a-z0-9-]{12,64}$/i.test(scene.generation) ||
      scene.surface !== 'rough-cut' || scene.locked !== false)
    throw Error('No eligible timeline')
  return { generation: scene.generation, revision: scene.revision, split: scene.split, total: scene.total }
}

export function propose(scene, coverage, effectId) {
  const route = routeOperation({policy, operation, coverage})
  if (route.route !== 'gui') return route
  if (typeof effectId !== 'string'|| !/^[a-zA-Z0-9._-]{1,128}$/.test(effectId))
    throw Error('Missing stable effect ID')
  const before = validate(scene)
  if (!Number.isSafeInteger(before.revision+1)) throw Error('Invalid revision')
  if (before.split > 234) throw Error('Trim exceeds available handles')
  const after = { ...before, split: before.split + 6, revision: before.revision + 1 }
  // Same logical user request across restarts, even if the UI has advanced.
  const key = hash([operation, scene.surface, effectId])
  return Object.freeze({route: 'gui', key, digest: hash([key, before, after]),
    before: Object.freeze(before), after: Object.freeze(after)})
}

// The seat must also recheck the binding in the same event as input.
// No fallback or retry is allowed after the durable claim.
export async function execute({effectId, plan, seat, journal, signal}) {
  signal?.throwIfAborted()
  if (plan?.route !== 'gui') return {status:'stale'}
  const initial = await seat.observe()
  const current = propose(initial, await seat.coverage(), effectId)
  if (current.route !== 'gui' || current.key !== plan.key || current.digest !== plan.digest)
    return {status: 'stale'}
  signal?.throwIfAborted()
  const claim = journal.claim(current.key, current.digest)
  // The live observation was the before-state. Prior proof cannot certify it now.
  if (claim === 'verified') return {status:'regressed', dispatched:false}
  if (claim !== 'claimed') return {status: claim, dispatched: false}
  try {
    signal?.throwIfAborted()
    await seat.trim(current, signal)
    signal?.throwIfAborted()
    const observed = validate(await seat.observe())
    if (hash(observed) !== hash(current.after) || (await seat.check(current, initial)) !== true) return {status: 'uncertain'}
    signal?.throwIfAborted()
    journal.verify(current.key, current.digest)
    return {status: 'verified', dispatched: true, observed}
  } catch {
    return {status: 'uncertain'}
  }
}
