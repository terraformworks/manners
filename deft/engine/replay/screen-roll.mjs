// Synthetic review only. The examiner pins the packet over a separate trusted channel.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describeRollHistory } from '../browser/roll-history.mjs'
import { describeRollReceipt } from '../browser/roll-receipt.mjs'

function decodePacket(raw, pin, field) {
  assert(raw instanceof Uint8Array && raw.length > 0 && raw.length <= 2_000_000)
  assert.equal(createHash('sha256').update(raw).digest('hex'),pin,'Unrecognized preview packet')
  const packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  const keys=['frames',field]
  if(field==='request' && Object.hasOwn(packet,'proposal'))keys.push('proposal')
  if(field==='receipt' && Object.hasOwn(packet,'packetSha256')){
    assert.match(packet.packetSha256,/^[0-9a-f]{64}$/)
    keys.push('packetSha256')
  }
  assert.deepEqual(Object.keys(packet).sort(),keys.sort())
  assert(Array.isArray(packet.frames) && packet.frames.length===2)
  for(const frame of packet.frames) {
    assert(typeof frame==='string' && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(frame))
    const bytes=Buffer.from(frame,'base64')
    assert.equal(bytes.readUInt32BE(16),640)
    assert.equal(bytes.readUInt32BE(20),360)
  }
  return packet
}

export function decodeRollReceipt(raw, pin) {
  const packet=decodePacket(raw,pin,'receipt')
  assert(describeRollReceipt(packet.receipt),'Invalid post-edit summary')
  return packet
}

export function decodeRollPacket(raw, pin) {
  const packet=decodePacket(raw,pin,'request')
  const {request}=packet
  const keys=['after','before','digest','generation','nonce']
  if(Object.hasOwn(request,'original'))keys.push('original')
  assert.deepEqual(Object.keys(request).sort(),keys)
  assert(typeof request.nonce==='string' && /^[0-9a-f]{32}$/.test(request.nonce))
  assert(typeof request.digest==='string' && /^[0-9a-f]{64}$/.test(request.digest))
  assert(Number.isSafeInteger(request.generation) && request.generation>0)
  for(const cut of [request.before,request.after])assert(Number.isInteger(cut) && cut>=120 && cut<=240)
  assert.equal(Math.abs(request.after-request.before),6)
  if(Object.hasOwn(request,'original')){
    assert(describeRollHistory({...request,corrected:request.before}),'Invalid correction history')
  }
  if(Object.hasOwn(packet,'proposal')){
    assert.equal(request.generation,1)
    const {question,decision,relayMs}=packet.proposal
    const fields=['decision','question','relayMs']
    if(Object.hasOwn(packet.proposal,'reusedFrom')){
      fields.push('reusedFrom')
      assert.match(packet.proposal.reusedFrom,/^[0-9a-f]{64}$/)
    }
    assert.deepEqual(Object.keys(packet.proposal).sort(),fields)
    assert(Number.isFinite(relayMs) && relayMs>=0 && relayMs<=120000)
    assert.match(question.nonce,/^[0-9a-f]{32}$/)
    assert.notEqual(question.nonce,request.nonce)
    assert.match(question.request,/^[A-Za-z0-9 ,.?'!-]{1,160}$/)
    assert.deepEqual(question,{nonce:question.nonce,request:question.request,
      cut:request.before,fps:30,total:360,tracks:['Ridge followed by Afterglow','Fixed music']})
    assert.deepEqual(decision,{action:'preview',next:request.after})
  }
  return packet
}

async function openEditor(url,call,read,paint) {
  await call('Page.navigate',{url})
  const deadline=performance.now()+6000
  while(!await read("document.documentElement?.dataset.ready==='true'")){
    assert(performance.now()<deadline,'Editor not ready')
    await paint()
  }
  assert.equal(await read('location.href'),url)
}

export async function reviewReceipt({file,url,call,read,paint,capture,snapshot}) {
  const pin=process.argv.find(a=>a.startsWith('--pin='))?.slice(6)
  const stat=lstatSync(file)
  assert(stat.isFile() && stat.size<=2_000_000)
  const {receipt,frames}=decodeRollReceipt(readFileSync(file),pin)
  const card=describeRollReceipt(receipt)
  await openEditor(url,call,read,paint)
  await read(`import('/editor.mjs').then(m=>m.showReceipt(...${JSON.stringify([receipt,frames])}))`)
  await paint()
  const state=await snapshot()
  assert(state.locked && state.split===receipt.after && state.firstEnd===state.split && state.secondStart===state.split)
  const shown=await read(`(async()=>{
    const el=document.querySelector('[data-cu-annotation]')?.shadowRoot.querySelector('.cu-card')
    await Promise.all(el.getAnimations().map(a=>a.finished))
    return el.dataset.cuKind==='review' && el.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
      document.getElementById('apply').hidden && el.textContent.includes(${JSON.stringify(card.text)})
  })()`)
  assert(shown)
  await capture('verified-copy')
  assert.deepEqual(await snapshot(),state)
  console.log(JSON.stringify({readOnly:true,receipt}))
}

export async function reviewRoll({file,out,url,call,read,paint,click,circle,mode,capture,
                                  consult,assertOverlay,snapshot,linger,recording,finishRecording,ensureLive}) {
  const pin=process.argv.find(a=>a.startsWith('--pin='))?.slice(6)
  let packet
  if(file==='-'){
    assert(!consult,'Consultation replies require a separate input stream')
    const {readRollInput}=await import('./roll-stdin.mjs')
    packet=await readRollInput(process.stdin,pin,{signal:AbortSignal.timeout(15000)})
  }else{
    const stat=lstatSync(file)
    assert(stat.isFile() && stat.size<=2_000_000)
    packet=decodeRollPacket(readFileSync(file),pin)
  }
  const {request,frames}=packet
  assert(!(consult && packet.proposal),'Cannot replace a checked proposal')
  const {before,after}=request
  await openEditor(url,call,read,paint)
  const direction=after<before?'earlier':'later'
  const view={before,after,frames,generation:request.generation,original:request.original}
  await read(`import('/editor.mjs').then(m=>{
    const v=${JSON.stringify(view)}
    return m.showRoll(v.before,v.frames,v.generation,v.original,v.after)
  })`)
  const expectedHistory=describeRollHistory({...request,corrected:before})
  const readHistory=()=>read(`(()=>{
    const el=document.getElementById('roll-history')
    if(!el)return null
    if(!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))throw Error('Hidden correction history')
    return {title:el.getAttribute('aria-label'),text:el.textContent}
  })()`)
  assert.deepEqual(await readHistory(),expectedHistory)
  const version='Blender preview · v'+request.generation
  assert.equal(await read("document.querySelector('header small').textContent"),version)
  const initial=await snapshot()
  assert.equal(initial.split,before)
  assert.equal(initial.revision,0)
  const proposal=consult ? await consult(initial,after-before) : null
  if(consult){
    ensureLive()
    assert.equal(proposal.target,direction)
    assert.deepEqual(await snapshot(),initial)
  }
  const brief=proposal?.brief ?? packet.proposal?.question.request
  if(brief){
    await read(`(()=>{
      const line=document.createElement('span')
      line.id='roll-brief'
      line.textContent=${JSON.stringify(brief)}
      document.getElementById('roll-context').prepend(line)
      return true
    })()`)
  }
  if(recording)await call('Page.startScreencast',{format:'jpeg',quality:92,everyNthFrame:1})
  await capture('00-selection')
  await linger(750)
  await circle()
  await assertOverlay('Edit point')
  await capture('01-explain')
  await linger(1400)
  await mode('Plan')
  const label='frame '+before+' to '+after
  await assertOverlay(label)
  if(brief)assert.equal(await read(`(()=>{
    const line=document.getElementById('roll-brief')
    return line.checkVisibility({opacityProperty:true,visibilityProperty:true}) && line.textContent
  })()`),brief)
  const band=await read(`(()=>{
    const marker=document.getElementById('preview')
    const rect=marker.getBoundingClientRect(), track=document.getElementById('video').getBoundingClientRect()
    const frame=x=>Math.round(360*(x-track.left)/track.width)
    return [marker.dataset.direction,frame(rect.left),frame(rect.right)]
  })()`)
  assert.deepEqual(band,[direction,Math.min(before,after),Math.max(before,after)])
  if(consult)await read(`document.getElementById('hint').textContent=${JSON.stringify(proposal.text)}`)
  await capture('02-proposed')
  await linger(2600)
  const cancel=process.argv.includes('--correct')
  if(cancel){
    await click(before===120?'later':'earlier')
    await paint()
    await capture('03-cancelled')
    await linger(1600)
  }
  await finishRecording()
  ensureLive()
  const final=await snapshot()
  assert.deepEqual(await readHistory(),cancel?null:expectedHistory)
  assert.equal(await read("document.querySelector('header small').textContent"),version)
  const visible=await read(`(()=>{
    const plan=document.getElementById('preview')
    const card=document.querySelector('[data-cu-annotation]')?.shadowRoot.querySelector('.cu-card')
    const displayed=el=>el?.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
      el.getBoundingClientRect().width>0 && el.getBoundingClientRect().height>0
    return Boolean(document.documentElement.dataset.roll && document.getElementById('apply').hidden &&
      displayed(document.getElementById('scene')) && displayed(plan) && displayed(card) &&
      card.dataset.cuKind==='plan' && card.textContent.includes(${JSON.stringify(label)}))
  })()`)
  assert.equal(visible,!cancel)
  if(cancel)assert(final.revision>0 && final.split!==before)
  else assert.deepEqual(final,initial)
  ensureLive()
  if(consult){
    // A model consultation cannot produce a Blender handoff receipt.
    const report={previewOnly:true,editDispatched:false,visible,cancelled:cancel,
      before,proposed:after,revision:final.revision,relayMs:proposal.relayMs}
    writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
    console.log(JSON.stringify(report))
    return
  }
  const reply={...request,status:cancel?'cancelled':'previewed',revision:final.revision,visible}
  if(!cancel){
    // Record the observed end of the on-screen band. This is a scripted
    // display check, never a model response or permission to edit.
    const next=band[0]==='earlier'?band[1]:band[2]
    const display={packetSha256:pin,decision:{action:'preview',next}}
    writeFileSync(join(out,'display.json'),JSON.stringify(display)+'\n',{flag:'wx',mode:0o600})
  }
  writeFileSync(join(out,'reply.json'),JSON.stringify(reply)+'\n',{flag:'wx',mode:0o600})
  console.log(JSON.stringify(reply))
}
