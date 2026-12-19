// A copy-only pilot. No arbitrary action, script, credential or approval paths.
export function routeOperation(input) {
  const {policy, operation: op, coverage} = input ?? {}
  const hold = reason => ({route:'hold',reason})
  if (!policy || !op || !Array.isArray(policy.apps) || !Array.isArray(policy.verbs) ||
      typeof policy.localOnly !== 'boolean' || typeof op.app !== 'string' || !op.app ||
      typeof op.verb !== 'string' || !op.verb || !policy.apps.includes(op.app) ||
      !policy.verbs.includes(op.verb)) return hold('out of scope')
  if (![undefined,false].includes(op.secure) || ![undefined,true,false].includes(op.remote) ||
      (policy.localOnly && op.remote)) return hold('protected')
  if (!['read','navigate','edit-copy'].includes(op.effect)) return hold('unsupported effect')
  const route = { covered:'connector', miss:'gui', denied:'hold', uncertain:'reconcile' }
  return typeof coverage === 'string' && Object.hasOwn(route,coverage)
    ? {route:route[coverage],reason:coverage} : hold('unknown coverage')
}
