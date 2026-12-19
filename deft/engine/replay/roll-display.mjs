// Recorded answers or fresh deterministic previews on the practice timeline only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCases } from './roll-decisions.mjs'
import { scoreRollFile } from './roll-exam.mjs'

function inspectCard() {
  const $ = id => document.getElementById(id)
  const root = document.querySelector('[data-cu-annotation]')?.shadowRoot
  const card = root?.querySelector('.cu-card')
  const rect = el => el.getBoundingClientRect()
  const shown = el => el?.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    rect(el).width > 0 && rect(el).height > 0
  const track = rect($('video'))
  const asFrame = x => Math.round(360 * (x - track.left) / track.width)
  const bar = $('preview')
  const mark = root?.querySelector('.cu-highlight')
  return {
    cardVisible: !!shown(card),
    markVisible: !!mark && !!shown(mark.ownerSVGElement) && rect(mark).width>0 &&
      rect(mark).height>0 && getComputedStyle(mark).visibility==='visible',
    requestVisible: !!shown($('decision-request')),
    text: card?.textContent ?? '',
    request: $('decision-request')?.textContent ?? null,
    kind: card?.dataset.cuKind ?? null,
    stills: Array.from(document.querySelectorAll('#decision-frames canvas'), canvas => {
      if (!shown(canvas)) return null
      const [r,,b] = canvas.getContext('2d').getImageData(640, 80, 1, 1).data
      return { label:canvas.getAttribute('aria-label'), cool:b>r }
    }),
    anchor: mark ? asFrame(rect(mark).left + rect(mark).width / 2) : null,
    span: shown(bar) ? [asFrame(rect(bar).left), asFrame(rect(bar).right)] : null,
    applyHidden: $('apply').hidden
  }
}

function interpret(requests) {
  const path = fileURLToPath(new URL('../media/preview_requests.py',import.meta.url))
  const raw=execFileSync('python3',['-B',path],{input:JSON.stringify(requests),
    timeout:3000,maxBuffer:2048,encoding:'utf8'})
  const deltas=JSON.parse(raw)
  assert(Array.isArray(deltas) && deltas.length===requests.length &&
    deltas.every(value=>[6,-6,null].includes(value)))
  return deltas
}

export async function replayDecisions({file,requests=[],out,url,call,read,paint,click,snapshot,capture,
                                      recording,linger,finishRecording,renew}) {
  let cases, replies, interpretationMs
  if(requests.length){
    assert(!file)
    const start=performance.now()
    const deltas=interpret(requests)
    interpretationMs=performance.now()-start
    cases=requests.map((request,i)=>({input:{id:'preview-'+(i+1),request,delta:deltas[i]}}))
  }else{
    const stat = lstatSync(file)
    assert(stat.isFile() && stat.size <= 65536)
    const raw = readFileSync(file,'utf8')
    assert(scoreRollFile(raw).pass,'Expected a complete, previously graded answer set')
    replies = new Map(JSON.parse(raw).map(row=>[row.id,row.decision]))
    cases=buildCases()
  }
  await call('Page.navigate',{url})
  const deadline = performance.now()+6000
  while (!await read("document.documentElement?.dataset.ready==='true'")) {
    assert(performance.now()<deadline,'Editor not ready')
    await paint()
  }

  const show = (scene,answer) => read("import('/assistant.mjs').then(m=>m.presentDecision("+
    JSON.stringify(scene)+","+JSON.stringify(answer)+"))")
  const inspect = () => read('('+inspectCard.toString()+')()')
  const rows = []
  if (recording) await call('Page.startScreencast',{format:'jpeg',quality:92,everyNthFrame:1})
  for (const {input} of cases) {
    renew()
    // Only setup changes the practice cut, using the fixture's input, never the answer.
    const {id,request,delta} = input
    const previous = await snapshot(false)
    const cut = requests.length ? previous.split : input.cut
    const diff = cut - previous.split
    assert.equal(Math.abs(diff) % 6,0)
    for (let i=0; i<Math.abs(diff)/6; i++) await click(diff<0?'earlier':'later')
    const initial = await snapshot()
    assert.equal(initial.split,cut)
    const scene = {generation:initial.generation, revision:initial.revision, cut, request}
    const decision = replies ? replies.get(id) :
      delta && cut+delta>=120 && cut+delta<=240 ? {action:'preview',next:cut+delta} : {action:'hold',next:null}
    assert.equal(await show({...scene,revision:initial.revision+1},decision),false)
    assert.equal(await show(scene,{action:'apply',next:cut+6}),false)
    const start = performance.now()
    assert.equal(await show(scene,decision),true,id)
    let view
    do {
      await paint()
      view = await inspect()
    } while (!view.cardVisible && performance.now()-start < 1000)
    const elapsedMs = performance.now()-start
    assert(view.cardVisible && view.markVisible && view.requestVisible && view.applyHidden,
      id+' display mismatch '+JSON.stringify(view))
    assert.equal(view.request,request)
    assert.equal(view.anchor,cut)
    const {action,next} = decision
    assert.equal(view.kind, {preview:'plan',keep:'review',hold:'explain'}[action])
    if(action==='preview'){
      const first=Math.min(cut,next)
      assert.deepEqual(view.stills,[cut,next].map(boundary=>({
        label:(first<boundary?'Ridge':'Afterglow')+' at frame '+first, cool:first<boundary
      })))
      assert.deepEqual(view.span,[Math.min(cut,next),Math.max(cut,next)])
      assert(view.text.includes('frame '+cut+' to '+next))
      assert(view.text.includes(next<cut?'earlier':'later'))
    }else{
      assert.deepEqual(view.stills,[])
      assert.equal(view.span,null)
      assert(view.text.includes('frame '+cut))
      if(action==='hold'){
        assert(view.text.includes('?'))
        assert.equal(view.text.includes('earlier'),cut>=126)
        assert.equal(view.text.includes('later'),cut<=234)
      }
    }
    // The first visible frame can still be translucent. Capture only when
    // the actual entrance animation has settled, including reduced motion.
    await read(`Promise.all(document.querySelector('[data-cu-annotation]').shadowRoot
      .querySelector('.cu-card').getAnimations().map(a=>a.finished)).then(()=>true)`)
    await capture(id)
    await linger(2450)
    assert.deepEqual(await snapshot(),initial)
    rows.push({id,action,cut,next,elapsedMs,unchanged:true})
    if (!requests.length && rows.length===cases.length) {
      // After all 12 read-only observations, simulate an owner moving the
      // practice cut. Returning to the old position must not revive the card.
      await click('earlier')
      assert.equal((await inspect()).kind,null)
      await click('later')
      const restored=await snapshot()
      assert.equal(restored.split,cut)
      assert.equal(restored.revision,initial.revision+2)
      assert.equal(await show(scene,decision),false)
    } else {
      await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'})
      await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'})
    }
    const cleared = await inspect()
    assert(cleared.request===null && cleared.kind===null && cleared.span===null &&
      !cleared.stills.length && cleared.applyHidden)
  }
  await finishRecording()
  const report={fixture:'Cutroom',replay:!requests.length,recording,displayed:rows.length,
    ...(requests.length ? {interpretationMs,previewOnly:true} : {staleAfterRestoreRefused:true}),rows}
  writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
  console.log(JSON.stringify({displayed:rows.length,recording}))
}
