import test from 'node:test'
import assert from 'node:assert/strict'
import { pickDrag, gradeSelection, selectInvoice } from '../mac/textedit.mjs'
import { recordNoteFrame } from '../mac/preview-frames.mjs'

const lines = [[15, 80, 310, 99], [14, 130, 320, 150], [14, 180, 320, 200]]
const page = {width: 850, height: 600, lines}
const target = {line:2, invoice:'QN-331', amount:994}
const frame = { width:425, height:300 }
const items = [
  {invoice:'YT-317', amount:998, status:'PAID'},
  {invoice:'QN-331', amount:994, status:'DUE'},
  {invoice:'AT-824', amount:445, status:'DUE'}]

test('use the model-selected line in a freshly observed window at 2x',()=>{
  assert.deepEqual(pickDrag(page,page,target,frame), {point:[5,70],end:[164,70]})
  assert.equal(pickDrag(page,page,{...target,line:1},frame).point[1],44.75)
})
test('refuse a stale layout, a scale change, and invalid model choices',()=>{
  for (const line of [0, 1.5, 4, '1', null]) assert.equal(pickDrag(page,page,{...target,line},frame),null)
  for(const v of [{lines:lines.slice(1)},{width:360},{lines:[[14,100,320,200],...lines.slice(1)]}])
    assert.equal(pickDrag(page,{...page,...v},target,frame),null)
})
test('independent grader requires the correct row and only that row visibly selected',()=>{
  assert.ok(gradeSelection(items,target,[2]))
  for(const selection of [[],[1,2],[3]]) assert.ok(!gradeSelection(items,target,selection))
  assert.ok(!gradeSelection(items,{line:1,...items[0]},[1]))
  assert.ok(!gradeSelection(items,{...target,amount:998},[2]))
})
test('no recording of an unrelated window',async()=>{
  const broker={async call(m){ if(m==='observe')return {app:'com.apple.Preview'} }}
  await assert.rejects(recordNoteFrame({broker,guard(){},media:process.cwd(),task:{}}),/unconfirmed/)
})

const five = {...page,lines: [...lines, [14,235,320,255], [14,285,320,305]]}

test('bind one model choice to a fresh frame and verify the visible selection',async()=>{
  const inputs=[], captures=[]
  const io={
    capture:async()=>{ captures.push(1);return {frame,snapshot:String(captures.length),image:'picture'+captures.length} },
    locate:async (image,prepare)=>({...five, crop:prepare?'rows.png':undefined}),
    choose:async image=>{ assert.equal(image,'rows.png');return target },
    drag:async action=>{inputs.push(action);return 4},
    inspectChange:async (prev,next)=>{assert.deepEqual([prev,next],['picture2','picture3']);return [2]},
    guard() {}
  }
  const proof=await selectInvoice(io,items)
  assert.equal(proof.passed,true)
  assert.deepEqual(inputs,[{snapshot:'2',point:[5,70],end:[164,70]}])
  assert.equal(captures.length,3)
})

test('a moved window or repeated capture cancels a pending prediction',async()=>{
  for(const mode of ['moved','stale']){
    let calls=0
    let drags=0
    const io={
      capture:async()=>{calls++;return {frame:{...frame,x:mode==='moved'?calls:0},snapshot:mode==='moved'?String(calls):'old',image:'picture'+calls}},
      locate:async()=>({...five,crop:'rows.png'}),
      choose:async()=>target,
      drag:async()=>{ drags++ },
      guard() {}
    }
    await assert.rejects(selectInvoice(io,items),/stale/)
    assert.equal(drags,0)
  }
})
