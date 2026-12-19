// Validate synthetic browser evidence before either document runner starts.
// The requested seed comes from the examiner, independently of the page.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { generateCatalog } from '../browser/catalog.mjs'
import { gradeCatalog } from './catalog-exam.mjs'

export function checkHandoff(report, requestedSeed, { requirePreview = false } = {}) {
  const { seed, observed, explanations = [] } = report
  assert(Number.isSafeInteger(seed) && seed >= 1 && seed <= 1000)
  assert.equal(String(seed), requestedSeed, 'Handoff does not belong to this request')
  const { target, decoys } = generateCatalog(seed)
  const grade = gradeCatalog(target, observed)
  assert(grade.pass, grade.failures.join(', '))
  assert.equal(decoys.length, 2)
  assert(decoys.every(d => !gradeCatalog(d, observed).pass))
  const { code, revision, title, quantity } = observed
  const expected = [target.title, target.quantity === 1 ? '1 unit' : target.quantity + ' units']
  assert(Array.isArray(explanations))
  if (requirePreview || explanations.length) {
    // Only a clean walkthrough can be replayed. A revoked preview is a negative control.
    assert.deepEqual(explanations.map(e => e.kind), ['explain', 'plan', 'review', 'cleared-on-search'])
    assert.deepEqual(explanations[1].paragraphs, expected, 'Preview differs from requested record')
  }
  return { seed, selectedKey: target.key, observed: { code, revision, title, quantity }, expected }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, seed] = process.argv
  const report = JSON.parse(readFileSync(input === '-' ? 0 : input, 'utf8'))
  console.log(JSON.stringify(checkHandoff(report, seed, { requirePreview: true }).observed))
}
