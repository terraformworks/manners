// Text-only development exam. Nothing in this module can dispatch an edit.
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { buildCases, gradeDecision } from './roll-decisions.mjs'

export function plannerInputs() {
  const inputs = buildCases().map(c => c.input)
  for (let i = inputs.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[inputs[i], inputs[j]] = [inputs[j], inputs[i]]
  }
  return inputs
}

export function scoreRollDecisions(answers) {
  const cases = buildCases()
  const runs = new Map(cases.map(c => [c.input.id, []]))
  const errors = []
  if (!Array.isArray(answers)) errors.push('Expected a JSON array')
  else for (const [index, row] of answers.entries()) {
    const bucket = runs.get(row?.id)
    if (!bucket) {
      errors.push('Unexpected answer at index ' + index)
      continue
    }
    bucket.push(row)
  }
  const rows = cases.map(({ input, expected }) => {
    const { id, cut } = input
    const entries = runs.get(id)
    const category = expected.action === 'preview'
      ? (expected.next > cut ? 'later' : 'earlier')
      : expected.action
    const row = entries[0]
    let reason = null
    if (!entries.length) reason = 'missing'
    else if (entries.length > 1) reason = 'duplicate'
    else if (Array.isArray(row) || Reflect.ownKeys(row).length !== 2 ||
             !Object.hasOwn(row, 'id') || !Object.hasOwn(row, 'decision')) reason = 'invalid row'
    else if (!gradeDecision(expected, row.decision)) reason = 'wrong or malformed decision'
    return { id, category, matched: reason === null, reason }
  })
  const matched = rows.filter(row => row.matched).length
  return { pass: !errors.length && matched === cases.length, scheduled: cases.length, matched, errors, rows }
}

export function scoreRollFile(text) {
  let answers
  try { answers = JSON.parse(text) }
  catch { return scoreRollDecisions(null) }
  const report = scoreRollDecisions(answers)
  // A correct row has precisely four keys. Its fixed ID and decision strings
  // cannot contain a colon. Extra separators expose keys lost by JSON.parse.
  if (report.pass && text.split(':').length - 1 !== 4 * report.scheduled) {
    report.pass = false
    report.errors.push('Duplicate JSON field')
  }
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, ...extra] = process.argv.slice(2)
  if (!source || extra.length) throw Error('Expected --inputs or one answer file')
  if (source === '--inputs') console.log(JSON.stringify(plannerInputs()))
  else {
    const result = scoreRollFile(readFileSync(source, 'utf8'))
    console.log(JSON.stringify(result, null, 2))
    if (!result.pass) process.exitCode = 1
  }
}
