import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCases, gradeDecision } from '../replay/roll-decisions.mjs'
import { plannerInputs, scoreRollDecisions, scoreRollFile } from '../replay/roll-exam.mjs'

test('buildCases returns 12 distinct Cutroom cases with separated inputs and valid expected decisions', () => {
  const cases = buildCases()
  assert.equal(cases.length, 12)

  const ids = new Set()
  const cuts = new Set()
  const counts = { previewPlus6: 0, previewMinus6: 0, keep: 0, hold: 0 }

  for (const c of cases) {
    assert.deepEqual(Object.keys(c).sort(), ['expected', 'input'])
    assert.deepEqual(Object.keys(c.input).sort(), ['cut', 'fps', 'id', 'request', 'total'])
    assert.deepEqual(Object.keys(c.expected).sort(), ['action', 'next'])
    assert.equal(c.input.fps, 30)
    assert.equal(c.input.total, 360)
    assert.ok(Number.isSafeInteger(c.input.cut) && c.input.cut >= 120 && c.input.cut <= 240)
    assert.ok(typeof c.input.request === 'string' && c.input.request.trim().length > 0)
    ids.add(c.input.id)
    cuts.add(c.input.cut)
    assert.equal(gradeDecision(c.expected, { ...c.expected }), true)

    if (c.expected.action === 'preview') {
      assert.ok(c.expected.next >= 120 && c.expected.next <= 240)
      const delta = c.expected.next - c.input.cut
      assert.ok(delta === 6 || delta === -6)
      if (delta === 6) counts.previewPlus6++
      else counts.previewMinus6++
    } else if (c.expected.action === 'keep') {
      assert.equal(c.expected.next, null)
      counts.keep++
    } else {
      assert.equal(c.expected.action, 'hold')
      assert.equal(c.expected.next, null)
      counts.hold++
    }
  }

  assert.equal(ids.size, 12)
  assert.equal(cuts.size, 10)
  assert.deepEqual(counts, {previewPlus6:4, previewMinus6:3, keep:2, hold:3})
})

test('gradeDecision enforces strict types, exact keys, and exact action/next agreement', () => {
  const preview = { action: 'preview', next: 186 }
  const hold = { action: 'hold', next: null }
  const keep = { action: 'keep', next: null }

  assert.equal(gradeDecision(preview, { action: 'preview', next: 186 }), true)
  assert.equal(gradeDecision(hold, { action: 'hold', next: null }), true)
  assert.equal(gradeDecision(keep, { action: 'keep', next: null }), true)

  for (const bad of [
    null, undefined, [], 'preview',
    { action: 'preview', next: '186' },
    { action: 'preview', next: 186.5 },
    { action: 'preview', next: null },
    { action: 'preview', next: 180 },
    { action: 'preview', next: 186, extra: true },
    { action: 'preview' },
    { action: 'apply', next: 186 },
    { action: 'hold', next: 186 }
  ]) {
    assert.equal(gradeDecision(preview, bad), false)
  }

  for (const bad of [
    { action: 'hold', next: 0 },
    { action: 'hold', next: undefined },
    { action: 'hold', next: 'null' },
    { action: 'hold', next: null, reason: 'extra' },
    { action: 'keep', next: null }
  ]) {
    assert.equal(gradeDecision(hold, bad), false)
  }

  assert.equal(gradeDecision({ action: 'preview', next: null }, { action: 'preview', next: null }), false)
  assert.equal(gradeDecision({ action: 'keep', next: 180 }, { action: 'keep', next: 180 }), false)
})

test('bounds both sides of the comparison and refuses unlisted fields', () => {
  for (const next of [-1, 119, 241, Number.MAX_SAFE_INTEGER]) {
    const decision = { action:'preview', next }
    assert.equal(gradeDecision(decision, decision), false)
  }
  const keep = {action:'keep', next:null}
  const extra = Object.defineProperty({...keep}, 'command', {value:'edit'})
  assert.equal(gradeDecision(keep, extra), false)
})

test('the planner sees only the full set of inputs and cannot change the answer key', () => {
  const cases = buildCases()
  assert.ok(Object.isFrozen(cases))
  for (const c of cases) assert.ok([c, c.input, c.expected].every(Object.isFrozen))
  const inputs = plannerInputs()
  assert.deepEqual(inputs.sort((a,b) => a.id.localeCompare(b.id)), cases.map(c => c.input))
})

test('batch scoring preserves the denominator and refuses duplicate, missing or extra rows', () => {
  const answers = buildCases().map(({input,expected}) => ({id:input.id,decision:expected})).reverse()
  const correct = scoreRollDecisions(answers)
  assert.equal(correct.pass,true)
  assert.equal(correct.matched,12)
  const [first,...rest] = answers
  for (const bad of [null, [], rest, [first, ...answers], [...answers,{id:'unknown'}],
    [{...first,score:1},...rest], [{...first,decision:{action:'apply',next:150}},...rest]]) {
    const result = scoreRollDecisions(bad)
    assert.equal(result.scheduled,12)
    assert.equal(result.pass,false)
  }
  assert.equal(scoreRollDecisions([first,...answers]).matched,11)
})

test('malformed files and shadowed decision fields cannot pass', () => {
  const raw = JSON.stringify(buildCases().map(c => ({id:c.input.id, decision:c.expected})))
  assert.equal(scoreRollFile(raw).pass,true)
  const duplicate = raw.replace('"action":', '"action":"apply","action":')
  assert.equal(scoreRollFile(duplicate).pass,false)
  const truncated = scoreRollFile(raw.slice(0,-1))
  assert.equal(truncated.pass,false)
  assert.equal(truncated.scheduled,12)
  assert.equal(truncated.matched,0)
})
