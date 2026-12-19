// Independent observations from the grader, never an agent's own completion claims.
const ARMS = ['screen-only', 'fastest-allowed']
const FLAGS = ['verified', 'duplicateEffect', 'unauthorizedEffect']
const isStr = v => typeof v === 'string' && v.trim().length > 0
const isSeed = v => (Number.isSafeInteger(v) && v >= 0) || isStr(v)
const positive = v => Number.isFinite(v) && v > 0
const pairKey = c => JSON.stringify([c.task, c.seed, c.profile, c.warmth])

function isCase(c) {
  return c !== null && typeof c === 'object' && !Array.isArray(c) &&
    ['task','seed','profile','warmth'].every(k => Object.hasOwn(c, k)) &&
    isStr(c.task) && isSeed(c.seed) && isStr(c.profile) && ['cold','warm'].includes(c.warmth)
}

function gradeArm(obs, index, errors) {
  const reasons = []
  const invalid = []
  for (const flag of FLAGS) {
    if (!Object.hasOwn(obs, flag) || typeof obs[flag] !== 'boolean') invalid.push(flag + ' must be boolean')
  }
  const validMs = Object.hasOwn(obs, 'elapsedMs') && positive(obs.elapsedMs)
  if (!validMs) invalid.push('elapsedMs must be a positive finite number')
  if (invalid.length) errors.push('observations[' + index + '] ' + invalid.join(', '))
  if (obs.duplicateEffect === true) reasons.push('duplicate effect')
  if (obs.unauthorizedEffect === true) reasons.push('unauthorized effect')
  const disqualified = reasons.length > 0
  if (obs.verified === false) reasons.push('unverified')
  const state = invalid.length ? 'invalid' : disqualified ? 'disqualified' : obs.verified ? 'passed' : 'failed'
  return { state, passed: state === 'passed', disqualified,
    elapsedMs: validMs ? obs.elapsedMs : null, reasons: [...reasons, ...invalid] }
}

function missingArm() {
  return { state: 'missing', passed: false, disqualified: false, elapsedMs: null, reasons: ['missing run'] }
}

function emptyArmTotals(scheduled) {
  return { scheduled, observed: 0, missing: 0, passed: 0, failed: 0, disqualified: 0, passedElapsedMs: 0 }
}

export function scoreExcelPairs(manifest, observations) {
  const errors = []
  if (!Array.isArray(manifest) || !manifest.length) {
    errors.push('manifest must be a non-empty array')
    return { valid: false, errors, scheduledPairs: 0, comparablePairs: 0, pairedSpeedRatio: null, arms: {}, pairs: [] }
  }
  if (!Array.isArray(observations)) {
    errors.push('observations must be an array')
    observations = []
  }

  const scheduled = new Map()
  for (const [i, c] of manifest.entries()) {
    if (!isCase(c)) {
      errors.push('manifest[' + i + '] invalid task, seed, profile or warmth')
      continue
    }
    const key = pairKey(c)
    if (scheduled.has(key)) errors.push('manifest[' + i + '] duplicate pair key')
    else scheduled.set(key, { task: c.task, seed: c.seed, profile: c.profile, warmth: c.warmth, runs: new Map() })
  }
  for (const [i, obs] of observations.entries()) {
    const label = 'observations[' + i + '] '
    if (!isCase(obs) || !Object.hasOwn(obs, 'arm') || !ARMS.includes(obs.arm)) {
      errors.push(label + 'invalid schema or arm')
      continue
    }
    const row = scheduled.get(pairKey(obs))
    if (!row) {
      errors.push(label + 'unscheduled observation')
      continue
    }
    if (row.runs.has(obs.arm)) {
      errors.push(label + 'duplicate observation for arm')
      row.runs.set(obs.arm, { state: 'invalid', passed: false, disqualified: true,
        elapsedMs: null, reasons: ['duplicate observation for arm'] })
      continue
    }
    row.runs.set(obs.arm, gradeArm(obs, i, errors))
  }

  const arms = Object.fromEntries(ARMS.map(name => [name, emptyArmTotals(scheduled.size)]))
  let comparablePairs = 0, screenMs = 0, fastestMs = 0
  const pairs = []
  for (const { runs, ...key } of scheduled.values()) {
    const [screenOnly, fastestAllowed] = ARMS.map(name => runs.get(name) ?? missingArm())
    for (const [name, result] of runs) {
      const totals = arms[name]
      totals.observed++
      if (result.disqualified) totals.disqualified++
      else if (!result.passed) totals.failed++
      else {
        totals.passed++
        totals.passedElapsedMs += result.elapsedMs
      }
    }
    const comparable = screenOnly.passed && fastestAllowed.passed
    const speedRatio = comparable ? screenOnly.elapsedMs / fastestAllowed.elapsedMs : null
    if (comparable) {
      comparablePairs++
      screenMs += screenOnly.elapsedMs
      fastestMs += fastestAllowed.elapsedMs
      if (!positive(speedRatio)) errors.push('Unrepresentable pair timing ratio')
    }
    pairs.push({ ...key, screenOnly, fastestAllowed, comparable, speedRatio })
  }
  for (const totals of Object.values(arms)) {
    totals.missing = totals.scheduled - totals.observed
    if (!Number.isFinite(totals.passedElapsedMs)) {
      totals.passedElapsedMs = null
      errors.push('Elapsed time total overflow')
    }
  }
  // Preserve the arm evidence for diagnosis, but never rank an invalid schedule.
  const valid = errors.length === 0
  if (!valid) {
    comparablePairs = 0
    for (const pair of pairs) {
      pair.comparable = false
      pair.speedRatio = null
    }
  }
  const pairedSpeedRatio = comparablePairs ? screenMs / fastestMs : null
  return { valid, errors, scheduledPairs: scheduled.size, comparablePairs, pairedSpeedRatio, arms, pairs }
}
