// Independent strict grader for synthetic catalog UI -> Writer transfers.
// Compares state fields only; ignores any agent-reported score or status.
const isRec = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNonEmptyStr = v => typeof v === 'string' && v.trim().length > 0
const isValidRev = v => (Number.isSafeInteger(v) && v >= 0) || isNonEmptyStr(v)
const isValidQty = v => Number.isSafeInteger(v) && v >= 0

function validateRecord(rec, label, failures) {
  if (!isRec(rec)) { failures.push(`${label} must be an object`); return false }
  if (!isNonEmptyStr(rec.code)) failures.push(`${label}.code must be a non-empty string`)
  if (!isValidRev(rec.revision)) failures.push(`${label}.revision must be a non-negative integer or non-empty string`)
  if (!isNonEmptyStr(rec.title)) failures.push(`${label}.title must be a non-empty string`)
  if (!isValidQty(rec.quantity)) failures.push(`${label}.quantity must be a non-negative safe integer`)
  return true
}

export function gradeCatalog(expected, observed) {
  const failures = []
  const okExp = validateRecord(expected, 'expected', failures)
  const okObs = validateRecord(observed, 'observed', failures)
  if (okExp && okObs) {
    if (isNonEmptyStr(expected.code) && isNonEmptyStr(observed.code) && observed.code !== expected.code)
      failures.push(`code mismatch: expected ${JSON.stringify(expected.code)}, got ${JSON.stringify(observed.code)}`)
    if (isValidRev(expected.revision) && isValidRev(observed.revision) && observed.revision !== expected.revision)
      failures.push(`revision mismatch: expected ${JSON.stringify(expected.revision)}, got ${JSON.stringify(observed.revision)}`)
    if (isNonEmptyStr(expected.title) && isNonEmptyStr(observed.title) && observed.title !== expected.title)
      failures.push(`title mismatch: expected ${JSON.stringify(expected.title)}, got ${JSON.stringify(observed.title)}`)
    if (isValidQty(expected.quantity) && isValidQty(observed.quantity) && observed.quantity !== expected.quantity)
      failures.push(`quantity mismatch: expected ${expected.quantity}, got ${observed.quantity}`)
  }
  return { pass: failures.length === 0, failures }
}

const BASE = Object.freeze({ code: 'CAT-402', revision: 3, title: 'Copper Valve - 12mm', quantity: 24 })
export const CATALOG_FIXTURES = Object.freeze([
  { id: 'exact-match', pass: true, expected: BASE, observed: { ...BASE } },
  { id: 'same-code-wrong-revision', pass: false, match: 'revision', expected: BASE, observed: { ...BASE, revision: 2 } },
  { id: 'revision-type-mismatch', pass: false, match: 'revision', expected: BASE, observed: { ...BASE, revision: '3' } },
  { id: 'title-trailing-space', pass: false, match: 'title', expected: BASE, observed: { ...BASE, title: BASE.title + ' ' } },
  { id: 'title-case-drift', pass: false, match: 'title', expected: BASE, observed: { ...BASE, title: BASE.title.toLowerCase() } },
  { id: 'title-endash-lookalike', pass: false, match: 'title', expected: BASE, observed: { ...BASE, title: 'Copper Valve – 12mm' } },
  { id: 'code-near-miss', pass: false, match: 'code', expected: BASE, observed: { ...BASE, code: 'CAT-403' } },
  { id: 'quantity-off-by-one', pass: false, match: 'quantity', expected: BASE, observed: { ...BASE, quantity: 25 } },
  { id: 'quantity-float', pass: false, match: 'quantity', expected: BASE, observed: { ...BASE, quantity: 24.5 } },
  { id: 'quantity-string', pass: false, match: 'quantity', expected: BASE, observed: { ...BASE, quantity: '24' } }
])
