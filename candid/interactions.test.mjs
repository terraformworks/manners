import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordInteractions } from './interactions.mjs'

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'candid-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('records what changed for each action in order', async t => {
  const dir = await directory(t)
  let selection = 'A'
  const steps = ['B', 'C'].map(expected => ({
    action: 'Next',
    perform() { selection = expected },
    expected
  }))
  const report = await recordInteractions({
    dir, steps,
    observe: () => selection,
    capture: () => Buffer.from('frame ' + selection)
  })
  assert.deepEqual(report.map(({before, after}) => [before, after]), [['A', 'B'], ['B', 'C']])
  assert.equal(await readFile(join(dir, report[0].frames.before), 'utf8'), 'frame A')
  assert.equal(await readFile(join(dir, report[1].frames.after), 'utf8'), 'frame C')
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'interactions.json'), 'utf8')), report)
})

test('keeps evidence and stops at a mismatched result', async t => {
  const dir = await directory(t)
  let actions = 0
  const step = { action: 'Next', perform() { actions++ }, expected: 'B' }
  await assert.rejects(recordInteractions({
    dir, steps: [step, step], observe: () => 'A', capture: () => Buffer.from('still')
  }), /Next/)
  const [failed] = JSON.parse(await readFile(join(dir, 'interactions.json'), 'utf8'))
  assert.equal(failed.passed, false)
  assert.equal(failed.after, 'A')
  assert.equal(actions, 1)
})

test('an empty run or missing expectation cannot pass', async t => {
  const dir = await directory(t)
  for (const steps of [[], [{action: 'Next', perform() {}}]]) {
    await assert.rejects(recordInteractions({dir, steps}), /expected state/)
  }
})

test('records a thrown interaction without copying private error text', async t => {
  const dir = await directory(t)
  const step = { action: 'Open', expected: 'open', perform() { throw Error('private') } }
  await assert.rejects(recordInteractions({
    dir, steps: [step], observe: () => 'closed', capture: () => Buffer.from('frame')
  }), /private/)
  const json = await readFile(join(dir, 'interactions.json'), 'utf8')
  assert.equal(json.includes('private'), false)
  assert.equal(JSON.parse(json)[0].passed, false)
})
