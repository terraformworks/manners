import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Journal} from '../journal.mjs'
import {pickTarget} from '../browser/point.mjs'

test('competing writers and restart cannot repeat a claim',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cutroom-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'proof.db')
  const first=new Journal(path),second=new Journal(path)
  assert.equal(second.status('a','d'),'missing')
  assert.equal(first.claim('a','d'),'claimed')
  assert.equal(second.status('a','d'),'uncertain')
  assert.equal(second.status('a','other'),'conflict')
  assert.equal(second.claim('a','d'),'uncertain')
  first.close();second.close()
  const restored=new Journal(path)
  assert.equal(restored.claim('a','d'),'uncertain')
  assert.equal(restored.claim('a','other'),'conflict')
  assert.throws(()=>restored.verify('a','other'))
  restored.verify('a','d')
  assert.equal(restored.status('a','d'),'verified')
  assert.equal(restored.claim('a','d'),'verified')
  restored.close()
})
test('one stroke, one target',()=>{
  const t={rect:[10,20,20,20]}
  const circle=[[0,0],[40,0],[40,50],[0,50],[0,0]]
  assert.equal(pickTarget([t],circle),t)
  assert.equal(pickTarget([t],[[11,20]]),t)
  assert.equal(pickTarget([t,t],circle),null)
  assert.equal(pickTarget([t],circle.slice(0,4)),null)
  assert.equal(pickTarget([t],[[NaN,0]]),null)
  assert.equal(pickTarget([t],Array(5)),null)
  assert.equal(pickTarget([{rect:[20,5,20,10]}],[[0,0],[100,10],[0,20],[100,30],[0,40],[0,0]]),null)
})
