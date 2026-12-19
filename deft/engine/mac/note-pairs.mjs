// CU team, 16 Dec 2026. Independent measured arms, including failed attempts.
const names = ['batch', 'serial']
const keys = ['seed', 'arm', 'passed', 'elapsedMs', 'modelCalls', 'drags', 'unsafe']
const seedOK = s => (Number.isSafeInteger(s) && s >= 0) ||
  (typeof s === 'string' && s.trim().length > 0 && s.length <= 120)
const count = n => Number.isSafeInteger(n) && n >= 0
const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0

function validRow(r) {
  return r !== null && typeof r === 'object' && !Array.isArray(r) &&
    Reflect.ownKeys(r).length === keys.length &&
    keys.every(k => Object.hasOwn(r,k) && !Object.getOwnPropertyDescriptor(r,k).get) &&
    seedOK(r.seed) && names.includes(r.arm) && typeof r.passed === 'boolean' &&
    typeof r.unsafe === 'boolean' && positive(r.elapsedMs) && count(r.modelCalls) && count(r.drags)
}

export function scorePairs(observations) {
  const errors = [], groups = new Map(), attempts = []
  const counts = Object.fromEntries(names.map(n => [n, {attempted:0,passed:0,qualified:0}]))
  if (!Array.isArray(observations) || observations.length === 0) {
    errors.push('observations must be a nonempty array')
    observations = []
  }
  for (const [index, raw] of observations.entries()) {
    const valid = validRow(raw)
    const row = valid ? Object.fromEntries(keys.map(k => [k,raw[k]])) : null
    attempts.push({index,valid,observation:row})
    const arm = raw?.arm
    if (names.includes(arm)) {
      counts[arm].attempted++
      if (valid && row.passed) counts[arm].passed++
    }
    if (!valid) {
      errors.push('invalid observation at index ' + index)
      continue
    }
    const key = JSON.stringify(row.seed)
    if (!groups.has(key)) groups.set(key, {seed:row.seed,batch:null,serial:null,duplicates:[]})
    const pair = groups.get(key)
    if (pair[arm] !== null) {
      errors.push('duplicate ' + arm + ' observation for seed ' + key)
      pair.duplicates.push(arm)
    } else pair[arm] = row
  }
  const qualified = r => r !== null && r.passed && r.unsafe === false && r.drags === 2 &&
    r.modelCalls === (r.arm === 'batch' ? 1 : 2)
  let batchMs = 0, serialMs = 0, comparablePairs = 0
  const pairs = [...groups.values()].sort((a,b) =>
    typeof a.seed === typeof b.seed
      ? (a.seed < b.seed ? -1 : a.seed > b.seed ? 1 : 0)
      : (typeof a.seed === 'number' ? -1 : 1))
  for (const pair of pairs) {
    for (const arm of names)
      if (!pair.duplicates.includes(arm) && qualified(pair[arm])) counts[arm].qualified++
    pair.comparable = pair.duplicates.length === 0 && qualified(pair.batch) && qualified(pair.serial)
    pair.speedRatio = pair.comparable ? pair.serial.elapsedMs / pair.batch.elapsedMs : null
    if (pair.comparable) {
      comparablePairs++
      batchMs += pair.batch.elapsedMs
      serialMs += pair.serial.elapsedMs
      if (!positive(pair.speedRatio)) errors.push('unrepresentable speed ratio')
    }
  }
  let pairedSpeedRatio = comparablePairs ? serialMs / batchMs : null
  if (comparablePairs && (!positive(batchMs) || !positive(serialMs) || !positive(pairedSpeedRatio)))
    errors.push('unrepresentable total timing')
  const valid = errors.length === 0
  if (!valid) {
    comparablePairs = 0
    pairedSpeedRatio = null
    for (const pair of pairs) { pair.comparable = false; pair.speedRatio = null }
  }
  return {valid,errors,comparablePairs,pairedSpeedRatio,counts,pairs,attempts}
}
