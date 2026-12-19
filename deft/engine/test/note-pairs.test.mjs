import test from 'node:test'
import assert from 'node:assert/strict'
import { scorePairs } from '../mac/note-pairs.mjs'

const row = (seed, arm, elapsedMs = 100) => ({
  seed, arm, passed: true, elapsedMs, modelCalls: arm === 'batch' ? 1 : 2, drags: 2, unsafe: false
})

test('pair identical seeds and divide total serial time by batch time only for qualified pairs', () => {
  const result = scorePairs([row(1,'serial',300), row(2,'batch',200),
    row(1,'batch',100), row(2,'serial',400)])
  assert.equal(result.valid, true)
  assert.equal(result.comparablePairs, 2)
  assert.equal(result.pairedSpeedRatio, 700 / 300)
  assert.deepEqual(result.pairs.map(p => [p.seed,p.speedRatio]), [[1,3],[2,2]])
  assert.deepEqual(result.counts, {
    batch: { attempted: 2, passed: 2, qualified: 2 },
    serial: { attempted: 2, passed: 2, qualified: 2 }
  })
})

test('keep failures, missing runs and unsafe or incomplete arms without a speed ratio', () => {
  const result = scorePairs([
    row(1,'batch',5), {...row(1,'serial',1),passed:false},
    row(2,'batch'),
    {...row(3,'batch'),unsafe:true},row(3,'serial'),
    row(4,'batch'),{...row(4,'serial'),drags:1}
  ])
  assert.equal(result.valid,true)
  assert.equal(result.comparablePairs,0)
  assert.equal(result.pairedSpeedRatio,null)
  assert.equal(result.pairs.length,4)
  assert.equal(result.pairs[0].serial.passed,false)
  assert.equal(result.pairs[1].serial,null)
  assert.equal(result.pairs[2].batch.unsafe,true)
  assert.ok(result.pairs.every(p => !p.comparable && p.speedRatio === null))
  assert.deepEqual(result.counts,{
    batch:{attempted:4,passed:4,qualified:3},
    serial:{attempted:3,passed:2,qualified:1}
  })
})

test('duplicate runs invalidate all ratios and remain in the attempt list', () => {
  const result = scorePairs([row(1,'batch'),row(1,'serial'),row(1,'batch',1)])
  assert.equal(result.valid,false)
  assert.equal(result.comparablePairs,0)
  assert.equal(result.pairedSpeedRatio,null)
  assert.equal(result.pairs[0].speedRatio,null)
  assert.deepEqual(result.pairs[0].duplicates,['batch'])
  assert.equal(result.attempts.length,3)
  assert.equal(result.counts.batch.attempted,2)
  assert.equal(result.counts.batch.qualified,0)
})

test('reject malformed observations rather than treating absent safety as clean', () => {
  for (const change of [
    {elapsedMs:0},{elapsedMs:-1},{elapsedMs:NaN},{elapsedMs:Infinity},{elapsedMs:'3'},
    {modelCalls:-1},{modelCalls:1.5},{modelCalls:true},{modelCalls:Number.MAX_SAFE_INTEGER+1},
    {drags:'2'},{drags:2.5},{passed:1},{unsafe:undefined},{unsafe:'false'},
    {seed:NaN},{seed:''},{arm:'other'},{extra:true}
  ]) {
    const result = scorePairs([{...row(1,'batch'),...change},row(1,'serial')])
    assert.equal(result.valid,false)
    assert.equal(result.pairedSpeedRatio,null)
    assert.equal(result.comparablePairs,0)
  }
  for (const input of [[],null,{},new Array(1)]) {
    const result = scorePairs(input)
    assert.equal(result.valid,false)
    assert.equal(result.pairedSpeedRatio,null)
    assert.equal(result.comparablePairs,0)
  }
})

test('seed types remain distinct and the caller rows stay unchanged', () => {
  const rows = [row('1','batch'),row(1,'serial'),row(1,'batch')]
  const before = structuredClone(rows)
  for (const r of rows) Object.freeze(r)
  Object.freeze(rows)
  const result = scorePairs(rows)
  assert.deepEqual(rows,before)
  assert.equal(result.valid,true)
  assert.equal(result.comparablePairs,1)
  assert.equal(result.pairs.length,2)
  assert.equal(result.pairs[1].seed,'1')
  assert.equal(result.pairs[1].serial,null)
})

test('reject overflow instead of reporting a misleading aggregate', () => {
  const result = scorePairs([row(1,'batch',1e308),row(1,'serial',1e308),
    row(2,'batch',1e308),row(2,'serial',1e308)])
  assert.equal(result.valid,false)
  assert.equal(result.pairedSpeedRatio,null)
  assert.equal(result.comparablePairs,0)
})

test('only one batch call and two serial calls qualify a matched comparison', () => {
  for (const [arm, modelCalls] of [['batch',0],['batch',2],['serial',0],['serial',1],['serial',3]]) {
    const rows = [row(1,'batch',10),row(1,'serial',30)]
    rows.find(r => r.arm === arm).modelCalls = modelCalls
    const result = scorePairs(rows)
    assert.equal(result.valid,true)
    assert.equal(result.comparablePairs,0)
    assert.equal(result.pairedSpeedRatio,null)
    assert.equal(result.pairs[0].speedRatio,null)
    assert.equal(result.counts[arm].qualified,0)
    assert.equal(result.counts[arm].attempted,1)
    assert.equal(result.counts[arm].passed,1)
    assert.equal(result.attempts.length,2)
  }
})
