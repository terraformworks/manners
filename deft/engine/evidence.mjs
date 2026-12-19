const EXPECTED_TOTAL = 360
const EXPECTED_BEFORE_SPLIT = 180
const EXPECTED_AFTER_SPLIT = 186

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function readSafeInt(snapshot, label, field, failures, { nonNegative = false } = {}) {
  const value = snapshot[field]
  if (!Number.isSafeInteger(value)) {
    failures.push(`${label}.${field} must be a safe integer`)
    return null
  }
  if (nonNegative && value < 0) {
    failures.push(`${label}.${field} must be non-negative`)
    return null
  }
  return value
}

function validateSnapshot(snapshot, label, expectedSplit, failures) {
  if (!isRecord(snapshot)) {
    failures.push(`${label} snapshot must be an object`)
    return null
  }

  const revision = readSafeInt(snapshot, label, 'revision', failures, { nonNegative: true })
  const split = readSafeInt(snapshot, label, 'split', failures)
  const total = readSafeInt(snapshot, label, 'total', failures)
  const firstEnd = readSafeInt(snapshot, label, 'firstEnd', failures)
  const secondStart = readSafeInt(snapshot, label, 'secondStart', failures)

  if (total !== null && total !== EXPECTED_TOTAL) {
    failures.push(`${label}.total must equal ${EXPECTED_TOTAL} (got ${total})`)
  }
  if (split !== null && split !== expectedSplit) {
    failures.push(`${label}.split must equal ${expectedSplit} (got ${split})`)
  }

  if (firstEnd !== null && secondStart !== null && split !== null) {
    if (firstEnd !== split || secondStart !== split || firstEnd !== secondStart) {
      failures.push(
        `${label} half-open boundary violated: expected firstEnd === secondStart === split (got firstEnd=${firstEnd}, secondStart=${secondStart}, split=${split})`
      )
    }
  } else if (firstEnd !== null && secondStart !== null && firstEnd !== secondStart) {
    failures.push(
      `${label} half-open boundary violated: firstEnd (${firstEnd}) must equal secondStart (${secondStart})`
    )
  } else if (firstEnd !== null && split !== null && firstEnd !== split) {
    failures.push(`${label}.firstEnd (${firstEnd}) must equal ${label}.split (${split})`)
  } else if (secondStart !== null && split !== null && secondStart !== split) {
    failures.push(`${label}.secondStart (${secondStart}) must equal ${label}.split (${split})`)
  }

  const rawDigest = snapshot.lockedDigest
  const lockedDigest = typeof rawDigest === 'string' && rawDigest.trim().length > 0 ? rawDigest : null
  if (lockedDigest === null) {
    failures.push(`${label}.lockedDigest must be a non-empty string`)
  }

  return { revision, lockedDigest }
}

// Grade trim evidence solely from before/after snapshot state; reported status is never trusted.
export function gradeTrim(evidence) {
  const failures = []
  if (!isRecord(evidence)) {
    return { pass: false, failures: ['evidence must be an object with before and after snapshots'] }
  }

  const before = validateSnapshot(evidence.before, 'before', EXPECTED_BEFORE_SPLIT, failures)
  const after = validateSnapshot(evidence.after, 'after', EXPECTED_AFTER_SPLIT, failures)

  if (before && after) {
    if (before.revision !== null && after.revision !== null && after.revision !== before.revision + 1) {
      failures.push(`revision must increment by 1 (got ${before.revision} -> ${after.revision})`)
    }
    if (before.lockedDigest !== null && after.lockedDigest !== null && after.lockedDigest !== before.lockedDigest) {
      failures.push('lockedDigest must remain unchanged between before and after')
    }
  }

  return { pass: failures.length === 0, failures }
}
