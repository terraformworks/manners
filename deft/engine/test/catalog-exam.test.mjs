import test from 'node:test'
import assert from 'node:assert/strict'
import { CATALOG_FIXTURES, gradeCatalog } from '../replay/catalog-exam.mjs'

test('grades all synthetic catalog fixtures including same-code wrong-revision near-misses', () => {
  for (const fx of CATALOG_FIXTURES) {
    const res = gradeCatalog(fx.expected, fx.observed)
    assert.equal(res.pass, fx.pass, `fixture ${fx.id}: ${JSON.stringify(res)}`)
    if (fx.pass) assert.deepEqual(res.failures, [])
    else assert.ok(res.failures.some(msg => msg.includes(fx.match)), `fixture ${fx.id} missing ${fx.match}`)
  }
})

test('supports string revisions strictly and rejects wrong string revision on same code', () => {
  const exp = { code: 'SKU-09', revision: 'rev-2', title: 'Brass Seal', quantity: 0 }
  assert.deepEqual(gradeCatalog(exp, { ...exp }), { pass: true, failures: [] })
  const stale = gradeCatalog(exp, { ...exp, revision: 'rev-1' })
  assert.equal(stale.pass, false)
  assert.ok(stale.failures.some(m => m.includes('revision mismatch')))
})

test('ignores agent-reported score or status fields', () => {
  const exp = { code: 'CAT-402', revision: 3, title: 'Copper Valve - 12mm', quantity: 24 }
  const fakePass = gradeCatalog(exp, { ...exp, revision: 2, score: 1, pass: true, status: 'verified' })
  assert.equal(fakePass.pass, false)
  const fakeFail = gradeCatalog(exp, { ...exp, score: 0, pass: false, status: 'failed' })
  assert.deepEqual(fakeFail, { pass: true, failures: [] })
})

test('rejects invalid containers, negative quantities, and invalid field types', () => {
  const valid = { code: 'CAT-1', revision: 1, title: 'Gasket', quantity: 5 }
  for (const bad of [null, undefined, [], 'bad', 1]) {
    assert.equal(gradeCatalog(bad, valid).pass, false)
    assert.equal(gradeCatalog(valid, bad).pass, false)
  }
  for (const badQty of [-1, NaN, Infinity, 1.5, '5', 5n, null]) {
    const res = gradeCatalog(valid, { ...valid, quantity: badQty })
    assert.equal(res.pass, false)
    assert.ok(res.failures.some(m => m.includes('observed.quantity')))
  }
  for (const badRev of ['', '  ', -1, NaN, 1.2, null]) {
    const res = gradeCatalog(valid, { ...valid, revision: badRev })
    assert.equal(res.pass, false)
    assert.ok(res.failures.some(m => m.includes('observed.revision')))
  }
  const blankTitle = gradeCatalog(valid, { ...valid, title: '   ' })
  assert.equal(blankTitle.pass, false)
  assert.ok(blankTitle.failures.some(m => m.includes('observed.title')))
})

import { generateCatalog, parseSeed, searchCatalog } from '../browser/catalog.mjs'
import { serve } from '../server.mjs'
import { checkHandoff } from '../replay/catalog-handoff.mjs'

test('requires an independently requested seed and the exact observed revision before transfer', () => {
  const {target,decoys} = generateCatalog(42)
  const report = {seed:42,observed:target,verified:true}
  const {code,revision,title,quantity} = target
  assert.deepEqual(checkHandoff(report,'42').observed,{code,revision,title,quantity})
  assert.throws(()=>checkHandoff(report,'1'))
  assert.throws(()=>checkHandoff({...report,seed:0},'0'))
  for (const observed of [...decoys,{...target,quantity:quantity+1},{...target,title:title+' '}])
    assert.throws(()=>checkHandoff({...report,observed},'42'))
})

test('binds a preview to both paragraphs and rejects revoked or ambiguous plans', () => {
  const {target} = generateCatalog(1)
  const paragraphs = [target.title, target.quantity+' units']
  const plan = {kind:'plan',paragraphs}
  const explanations = [{kind:'explain'},plan,{kind:'review'},{kind:'cleared-on-search'}]
  const run = steps => checkHandoff({seed:1,observed:target,explanations:steps},'1',{requirePreview:true})
  assert.deepEqual(run(explanations).expected,paragraphs)
  for(const steps of [undefined,null,[],[plan],[...explanations,plan],
    [...explanations,{kind:'stale-revision-refused'}]]) assert.throws(()=>run(steps))
  for(const wrong of [[target.title],[...paragraphs,''],[...paragraphs].reverse(),
    [target.title,target.quantity+1+' units'],[target.title+' ',paragraphs[1]]]){
    const steps = explanations.map(e=>e===plan?{...e,paragraphs:wrong}:e)
    assert.throws(()=>run(steps))
    assert.throws(()=>checkHandoff({seed:1,observed:target,explanations:steps},'1'))
  }
})

test('all 1000 seeds produce a unique active target and two same-code decoys', () => {
  for (let seed=1;seed<=1000;seed++) {
    const {target,decoys,records}=generateCatalog(seed)
    assert.equal(records.length,36)
    assert.equal(new Set(records.map(r=>r.key)).size,36)
    assert.equal(new Set(records.map(r=>r.code)).size,12)
    assert.equal(target.status,'Active')
    assert.equal(decoys.length,2)
    assert.equal(new Set([target,...decoys].map(r=>r.quantity)).size,3)
    assert.equal(searchCatalog(records,{code:target.code}).length,3)
    for(const revision of [target.revision.toLowerCase(),target.revision.slice(1),target.revision.slice(2)]) {
      assert.deepEqual(searchCatalog(records,{code:target.code,revision}),[target])
      for(const sep of [' ','@']) {
        assert.deepEqual(searchCatalog(records,{code:target.code+sep+revision}),[target])
      }
    }
    for(const other of decoys) assert.equal(gradeCatalog(target,other).pass,false)
  }
})

test('seed parsing is deterministic and rejects malformed values',()=>{
  assert.equal(parseSeed('?seed=0042'),42)
  assert.deepEqual(generateCatalog(42),generateCatalog(42))
  for(const input of ['','0','-1','1001','12x','3.4'])assert.equal(parseSeed('?seed='+input),1)
})

test('serve exposes seeded catalog pages but keeps exam and driver code private',async t=>{
  const server=await serve()
  t.after(server.close)
  for(const file of ['','catalog.html?seed=42','catalog.mjs?seed=4','catalog-help.mjs','catalog-explain.mjs','gesture.mjs']) {
    const response=await fetch(server.url+file)
    assert.equal(response.status,200)
    assert.match(response.headers.get('content-security-policy'),/default-src 'none'/)
    await response.text()
  }
  for(const file of ['catalog-driver.mjs','replay/catalog-exam.mjs','replay/catalog-handoff.mjs','catalog.html%3Fseed=2']) {
    assert.equal((await fetch(server.url+file)).status,404)
  }
})
