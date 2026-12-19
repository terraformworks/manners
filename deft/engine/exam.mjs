// Own disposable headless Chrome only. No existing tab, user profile or machine input.
import { spawn, execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, lstatSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { observation } from './consultation.mjs'
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { generateCatalog } from './browser/catalog.mjs'
import { lookupCatalog } from './browser/catalog-driver.mjs'
import { gradeCatalog } from './replay/catalog-exam.mjs'
import { serve } from './server.mjs'
import { Lease } from './lease.mjs'
import { Journal } from './journal.mjs'
import { gradeTrim } from './evidence.mjs'
import { propose,execute } from './trim.mjs'
import { reconcile } from './recovery.mjs'

const chrome = process.platform==='darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium'
const studio=process.argv.includes('--studio')
const packed=process.argv.includes('--packed')
const handoffs=process.argv.slice(2).filter(a=>a==='--handoff'||a.startsWith('--handoff='))
const handoff=handoffs[0]?.slice('--handoff='.length)
const probe=process.argv.find(a=>a.startsWith('--break-studio='))
if(probe)assert(handoff && !process.argv.includes('--correct') &&
  ['--break-studio=manual','--break-studio=reword','--break-studio=lost-lease'].includes(probe))
if(handoffs.length)assert(handoffs.length===1 && studio && !packed &&
  ['linger','sooner'].includes(handoff), 'Expected one named local studio handoff')
if(packed)assert(studio)
if(studio)assert(process.argv.slice(2).every(a=>!a.startsWith('--') ||
  ['--studio','--record','--packed'].includes(a) || a===probe || (handoff && (a===handoffs[0] || a==='--correct'))))
const briefArg=process.argv.find(arg=>arg.startsWith('--brief='))
const initialCut=process.argv.find(arg=>arg.startsWith('--initial-cut='))
const requests=process.argv.slice(2).filter(arg=>arg.startsWith('--request=')).map(arg=>arg.slice(10))
if(requests.length){
  assert(requests.length<=12 && requests.every(text=>text.trim() && /^[ -~]{1,240}$/.test(text)))
  assert(process.argv.slice(2).every(a=>!a.startsWith('--') || a.startsWith('--request=') || a==='--record'),
    'Read-only requests cannot be combined with an edit or another exam')
}
const readersArg=process.argv.slice(2).filter(arg=>arg.startsWith('--readers='))
const rowsArg=process.argv.slice(2).filter(arg=>arg.startsWith('--rows='))
if(rowsArg.length)assert(rowsArg.length===1 && readersArg.length===1 && /^--rows=(?:100|300)$/.test(rowsArg[0]))
if(readersArg.length){
  assert.equal(readersArg.length,1)
  assert(/^--readers=(?:[1-9]|1[0-2])$/.test(readersArg[0]),'Expected 1 to 12 private readers')
  assert.equal(process.argv.slice(2).filter(arg=>arg.startsWith('--')).length,1+rowsArg.length,'Unexpected benchmark flags')
}
if(briefArg || initialCut){
  assert(process.argv.includes('--consult'), 'Custom briefs and cut positions are preview-only')
  assert(!process.argv.some(a=>/^--(catalog|batch-pass)=/.test(a)), 'Use the consultation fixture')
  assert(!initialCut || !process.argv.some(a=>a.startsWith('--roll=')), 'Blender supplies the cut')
}
const out=resolve(process.argv.slice(2).find(a=>!a.startsWith('--')) || 'run-'+Date.now())
const stockReview=process.argv.slice(2).find(a=>a.startsWith('--stock-review'))
let reviewURL
if(stockReview){
  const flags=process.argv.slice(2).filter(a=>a.startsWith('--'))
  assert(flags.length===2 && stockReview.startsWith('--stock-review='))
  const pin=flags.find(a=>/^--pin=[0-9a-f]{64}$/.test(a))?.slice(6)
  assert(pin,'An independent review page hash is required')
  const input=resolve(stockReview.slice('--stock-review='.length))
  const info=lstatSync(input)
  assert(info.isFile() && info.size>0 && info.size<=1024*1024)
  const bytes=readFileSync(input)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),pin)
  mkdirSync(out,{mode:0o700})
  const copy=join(out,'review.html')
  writeFileSync(copy,bytes,{flag:'wx',mode:0o600})
  reviewURL=pathToFileURL(copy).href
}else{
  mkdirSync(out)
}
const offline=join(out,'cutroom.html')
if(packed)execFileSync(process.execPath,[fileURLToPath(new URL('./replay/pack-studio.mjs',import.meta.url)),offline])
const profile=mkdtempSync(join(tmpdir(),'cutroom-'))
const server=await serve()
const studioURL=packed?pathToFileURL(offline).href:server.url+'?studio=1'
const child=spawn(chrome,[
  '--user-data-dir='+profile,'--headless=new','--no-first-run','--no-default-browser-check',
  ...(readersArg.length ? ['--screen-info={5120x2400}'] : []),
  '--disable-extensions','--disable-sync','--disable-background-networking',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  '--remote-debugging-pipe','--window-size=1280,800','about:blank'
],{stdio:['ignore','ignore','ignore','pipe','pipe']})
const lease=new Lease(), token=lease.acquire('browser-exam')
let journal=new Journal(join(out,'exam.sqlite'))
let serial=0, buffer='', sessionId
const pending=new Map(), errors=[]
const recording=process.argv.includes('--record')
const consult=process.argv.includes('--consult')
const dropAck=process.argv.includes('--lost-ack')
const frames=[]
// Display time for a reader in the separate demo run, never a readiness check.
const linger=ms=>recording?sleep(ms):Promise.resolve()
child.stdio[4].setEncoding('utf8')
child.stdio[4].on('data',chunk=>{
  buffer+=chunk
  let end
  while((end=buffer.indexOf('\0'))>=0){
    const msg=JSON.parse(buffer.slice(0,end))
    buffer=buffer.slice(end+1)
    if(msg.method==='Page.screencastFrame' && msg.sessionId===sessionId){
      const {sessionId:frameId,data,metadata}=msg.params
      const file='shot-'+frames.length+'.jpg'
      writeFileSync(join(profile,file),Buffer.from(data,'base64'))
      frames.push({file,time:metadata.timestamp})
      call('Page.screencastFrameAck',{sessionId:frameId}).catch(e=>errors.push(e.message))
    }
    if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text)
    const fn=pending.get(msg.id)
    if(fn){pending.delete(msg.id);fn(msg)}
  }
})
function failPending(error){
  for(const fn of pending.values())fn({error:{message:error.message}})
  pending.clear()
}
child.on('error',failPending)
child.on('exit',()=>failPending(Error('Browser closed')))
child.stdio[3].on('error',failPending)
function call(method,params={},session=sessionId,loseReply=false){
  return new Promise((resolve,reject)=>{
    const id=++serial
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout: '+method))},10000)
    pending.set(id,msg=>{
      clearTimeout(timer)
      if(loseReply) return reject(Error('Injected missing transport reply'))
      if(msg.error)reject(Error(method+': '+msg.error.message))
      else resolve(msg.result)
    })
    child.stdio[3].write(JSON.stringify({id,method,params,sessionId:session??undefined})+'\0')
  })
}
async function read(expression){
  const {result,exceptionDetails}=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(exceptionDetails)throw Error(result?.description || exceptionDetails.text)
  return result.value
}
const paint=()=>read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
async function capture(name){
  await paint()
  const {data}=await call('Page.captureScreenshot',{format:'png'})
  writeFileSync(join(out,name+'.png'),Buffer.from(data,'base64'))
}
async function cursor(type,x,y,extra={}){
  assert(lease.valid(token))
  await call('Input.dispatchMouseEvent',{type,x,y,...extra})
}
async function center(id){
  return read(`(()=>{const el=document.getElementById(${JSON.stringify(id)});const r=el.getBoundingClientRect();
    if(!r.width||el.disabled||document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==el)throw Error("Target unavailable: "+el.id);
    return [r.x+r.width/2,r.y+r.height/2]})()`)
}
async function click(id){
  const [x,y]=await center(id)
  await cursor('mousePressed',x,y,{button:'left',buttons:1,clickCount:1})
  await cursor('mouseReleased',x,y,{button:'left',clickCount:1})
}
async function circle(id='trim',rx=35,ry=53,dy=0){
  const [x,y]=await center(id)
  const point=i=>[x+rx*Math.cos(i*Math.PI/16),y+dy+ry*Math.sin(i*Math.PI/16)]
  const options={modifiers:8,button:'left',buttons:1,clickCount:1}
  await cursor('mousePressed',...point(0),options)
  for(let i=1;i<=32;i++){
    await cursor('mouseMoved',...point(i),options)
    await linger(26)
  }
  const release=performance.now()
  await cursor('mouseReleased',...point(32),{...options,buttons:0})
  return release
}
async function snapshot(withWave=true){
  const snap=await read(`(()=>{
    const d=document.documentElement.dataset, $=id=>document.getElementById(id)
    return {url:location.href,generation:d.generation,app:document.title.split(' · ')[0],
      surface:'rough-cut',revision:+d.revision,split:+d.split,total:+d.total,locked:d.locked!=='false',
      firstEnd:+$('one').dataset.end,secondStart:+$('two').dataset.start,
      audio:${withWave ? "$('wave').toDataURL()" : 'null'},visible:document.visibilityState==='visible',
      rendered:Math.round(360*$('one').getBoundingClientRect().width/$('video').getBoundingClientRect().width)}
    })()`)
  assert.equal(snap.url,studio ? studioURL : server.url)
  assert(snap.visible)
  assert.equal(snap.rendered,snap.split)
  if(withWave)snap.lockedDigest=createHash('sha256').update(snap.audio).digest('hex')
  delete snap.audio
  return snap
}
async function mode(value){
  await read(`(()=>{const s=document.querySelector('#mode');s.value='${value}';s.dispatchEvent(new Event('change'))})()`)
  await click('ask')
}
async function assertOverlay(label){
  await paint()
  const text=await read("document.querySelector('[data-cu-annotation]')?.shadowRoot?.textContent")
  assert(text?.includes(label),'Missing overlay: '+label)
}
// Hold a remote handle to this document's module. A navigation retires the
// handle. Neither a string from the page nor a model can supply an expression.
let moduleId
async function attachGuard(){
  const response=await call('Runtime.evaluate',{
    expression:"import('/bind.mjs')",awaitPromise:true,returnByValue:false
  })
  assert(!response.exceptionDetails && response.result.objectId)
  moduleId=response.result.objectId
}
async function guardCall(method,value,loseReply=false){
  const response=await call('Runtime.callFunctionOn',{
    objectId:moduleId,returnByValue:true,
    functionDeclaration:'function(url,op,v){return location.href===url && this[op](v)}',
    arguments:[server.url,method,value].map(value=>({value})),
  },sessionId,loseReply)
  assert(!response.exceptionDetails)
  return response.result.value
}
const bind=expected=>guardCall('bind',expected)

async function driftCases(before){
  const cases={
    moved:"b.style.transform='translateX(-18px)'",
    duplicate:"b.after(b.cloneNode(true))",
    replaced:"b.replaceWith(b.cloneNode(true))",
    covered:"const cover=document.createElement('div');cover.style.cssText='position:fixed;inset:0;z-index:999999';document.body.append(cover)",
    protected:"b.setAttribute('data-protected','true')",
    relabeled:"b.textContent='Apply +60'",
    disabled:"b.disabled=true",
  }
  const rows=[]
  for(const [name,mutation] of Object.entries(cases)){
    assert(lease.renew(token))
    await mode('Plan')
    const scene=await snapshot()
    const mark=await bind(scene)
    assert(mark)
    await read(`(()=>{const b=document.querySelector('#apply');${mutation};return true})()`)
    const effectId=randomUUID()
    const {key,digest}=propose(scene,'miss',effectId)
    assert.equal(await guardCall('consume',{mark,attempt:{effectId,key,digest}}),false,name)
    assert.equal((await guardCall('receiptLog',null)).length,0)
    assert.equal((await snapshot()).revision,before.revision)
    rows.push(name)
    await call('Page.reload')
    const deadline=performance.now()+5000
    while(true){
      if(performance.now()>deadline)throw Error('Scene reset timed out')
      try{
        if(await read(`document.documentElement.dataset.ready==='true' && document.documentElement.dataset.generation!==${JSON.stringify(scene.generation)}`))break
      }catch(e){ if(!/context|navigat/i.test(e.message))throw e }
    }
    await paint()
    await attachGuard()
  }
  return rows
}

const started=performance.now()
async function requestProposal(scene,delta=6){
  const controls=()=>read(`Array.from(document.querySelectorAll('[data-explain]'),el=>({
    id:el.id,label:el.getAttribute('aria-label')||el.textContent,disabled:!!el.disabled,
    visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true})
  })).filter(c=>c.id!=='start')`)
  const {input,validate}=observation(scene,await controls(),{request:briefArg?.slice(8),delta})
  const prompt=createInterface({input:process.stdin,terminal:false})
  const start=performance.now()
  let proposal
  const renew=setInterval(()=>lease.renew(token),10000)
  try{
    const waiting=once(prompt,'line',{signal:AbortSignal.timeout(180000)})
    console.log(JSON.stringify(input))
    const [line]=await waiting
    assert(line.length<1024)
    proposal=validate(JSON.parse(line),await snapshot(),await controls())
    assert(lease.valid(token))
  }finally{
    clearInterval(renew)
    prompt.close()
  }
  return {...proposal,brief:input.request,relayMs:performance.now()-start}
}
async function consultPlanner(scene){
  const proposal=await requestProposal(scene)
  await mode('Plan')
  await assertOverlay('Extend Ridge')
  await assertOverlay('frame '+scene.split+' to '+(scene.split+6))
  // Explanation copy goes to a text node only. No model commands or HTML.
  await read(`document.getElementById('hint').textContent=${JSON.stringify(proposal.text)}`)
  await capture('03-planner-preview')
  assert.deepEqual(await snapshot(),scene)
  const report={previewOnly:true,unchanged:true,target:proposal.target,before:scene.split,
    proposed:scene.split+6,relayMs:proposal.relayMs}
  writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2))
  console.log(report)
}
async function finishRecording(){
    if(recording){
      await call('Page.stopScreencast')
      assert(frames.length>=5)
      const list=frames.map(({file,time},i)=>{
        const dt=frames[i+1]?Math.max(.001,frames[i+1].time-time):2.2
        return 'file '+file+'\nduration '+dt+'\n'
      }).join('')+'file '+frames.at(-1).file+'\n'
      writeFileSync(join(profile,'frames.txt'),list)
      execFileSync('ffmpeg',['-loglevel','error','-nostdin','-n','-f','concat','-safe','1','-i','frames.txt',
        '-vf','fps=25,format=yuv420p','-c:v','libx264','-movflags','+faststart',join(out,'tour.mp4')],{cwd:profile})
    }
}

async function openCatalog(seed){
  assert(lease.renew(token))
  const url=server.url+'catalog.html?seed='+seed
  await call('Page.navigate',{url})
  const readyDeadline=performance.now()+6000
  do{
    if(performance.now()>readyDeadline)throw Error('Catalog readiness timeout')
    await paint()
  }while(!await read("document.querySelector('#catalog-app')?.dataset.seed==="+JSON.stringify(String(seed))))
  assert.equal(await read('location.href'),url)
  const input=async(method,params)=>{
    assert(lease.valid(token))
    assert(['Input.dispatchMouseEvent','Input.dispatchKeyEvent','Input.insertText'].includes(method))
    assert(await read(`location.href===${JSON.stringify(url)} && document.visibilityState==='visible' && !document.querySelector(':modal')`))
    await call(method,params)
    if(method==='Input.insertText')await linger(430)
  }
  return input
}

async function checkCatalogHelp(record){
  const current = () => read(`(() => {
    const root=document.querySelector('[data-cu-annotation]')?.shadowRoot
    const panel=document.getElementById('document-preview')
    const card=root?.querySelector('.cu-card')
    const box=card?.getBoundingClientRect()
    const pane=document.getElementById('detail-pane').getBoundingClientRect()
    return {
      key:document.getElementById('selected-key').textContent,
      kind:card?.dataset.cuKind ?? null,
      visible:!!box && box.width>0 && box.height>0 && box.left>=0 && box.right<=pane.left &&
        box.top>=0 && box.bottom<=innerHeight && card.checkVisibility({visibilityProperty:true}),
      text:card?.textContent ?? '',
      paragraphs:panel.hidden ? [] : [...panel.querySelectorAll('p')].map(p=>p.textContent)
    }
  })()`)
  const cleared={key:'',kind:null,visible:false,text:'',paragraphs:[]}
  const checks=[]
  const gestures=[]
  if(process.argv.includes('--catalog-drift')){
    // A Shift tap on Reset must not activate it.
    const [x,y]=await center('search-clear')
    await cursor('mousePressed',x,y,{button:'left',buttons:1,modifiers:8,clickCount:1})
    // A second primary pointer (synthetic touch) cannot unguard the mouse.
    await read(`(()=>{
      for (const type of ['pointerdown','pointerup']) window.dispatchEvent(new PointerEvent(type,{
        isPrimary:true,pointerType:'touch',pointerId:99,clientX:10,clientY:10
      }))
      return true
    })()`)
    await cursor('mouseReleased',x,y,{button:'left',buttons:0,modifiers:8,clickCount:1})
    await paint()
    assert.deepEqual(await current(),{...cleared,key:record.key})
    gestures.push('mixed-pointer-reset-suppressed')
    const [,top]=await center('detail-code')
    const [,bottom]=await center('detail-quantity')
    await circle('detail-code',46,(bottom-top)/2+16,(bottom-top)/2)
    await paint()
    assert.deepEqual(await current(),{...cleared,key:record.key})
    gestures.push('two-fields-refused')
    // Reflow during a press keeps the pointer over the same element but
    // invalidates the original target box.
    const [qx,qy]=await center('detail-quantity')
    await cursor('mousePressed',qx,qy,{button:'left',buttons:1,modifiers:8,clickCount:1})
    await read("document.getElementById('detail-quantity').style.transform='translateX(2px)'")
    await cursor('mouseReleased',qx,qy,{button:'left',buttons:0,modifiers:8,clickCount:1})
    await paint()
    assert.deepEqual(await current(),{...cleared,key:record.key})
    await read("document.getElementById('detail-quantity').style.transform=''")
    gestures.push('moved-field-refused')
  }
  const started=performance.now()
  const released=await circle('detail-quantity',29,20)
  await paint()
  const pointed=await current()
  const end=performance.now()
  const strokeMs=end-started, releaseToReadbackMs=end-released
  assert.equal(pointed.key,record.key)
  assert.equal(pointed.kind,'explain')
  assert(pointed.visible && pointed.text.includes(record.quantity+' units for '+record.revision))
  assert.deepEqual(pointed.paragraphs,[])
  gestures.push('quantity-explained')
  await capture('02-circle')
  await linger(1600)
  for(const kind of ['explain','plan','review']){
    const start=performance.now()
    await click(kind)
    await paint()
    const state=await current()
    const elapsedMs=performance.now()-start
    assert.equal(state.key,record.key)
    assert.equal(state.kind,kind)
    assert(state.visible,'Card missing or covering source details')
    for(const value of [record.code,record.revision,record.title,String(record.quantity)])
      assert(state.text.includes(value),'Missing '+value)
    if(kind==='plan'){
      assert.match(state.text,/Nothing has changed yet/)
      assert.deepEqual(state.paragraphs,[record.title,record.quantity+(record.quantity===1?' unit':' units')])
    }else{
      assert.deepEqual(state.paragraphs,[])
      if(kind==='review')assert.doesNotMatch(state.text,/\b(?:save[d]?|written|document)\b/i)
    }
    checks.push({kind,elapsedMs,paragraphs:state.paragraphs,...(kind==='explain'?{gestures,strokeMs,releaseToReadbackMs}:{})})
    await capture('02-'+kind)
    await linger(1900)
  }
  await click('plan')
  assert.equal((await current()).kind,'plan')
  if(process.argv.includes('--catalog-drift')){
    // A changed visible revision must revoke both the preview and its source.
    await read("document.querySelector('.row-btn .cell-rev').textContent='R00'")
    await paint()
    assert.deepEqual(await current(),{...cleared,key:record.key})
    await click('plan')
    assert.deepEqual(await current(),{...cleared,key:record.key})
    checks.push({kind:'stale-revision-refused'})
    await read("document.querySelector('.row-btn .cell-rev').textContent="+JSON.stringify(record.revision))
    const [x,y]=await read(`(()=>{
      const r=document.querySelector('.row-btn').getBoundingClientRect()
      return [r.left+r.width/2,r.top+r.height/2]
    })()`)
    await cursor('mousePressed',x,y,{button:'left',buttons:1,clickCount:1})
    await cursor('mouseReleased',x,y,{button:'left',buttons:0,clickCount:1})
    await click('plan')
    assert.equal((await current()).kind,'plan')
    await read("document.getElementById('detail-quantity').hidden=true")
    await paint()
    assert.deepEqual(await current(),{...cleared,key:record.key})
    await click('explain')
    assert.deepEqual(await current(),{...cleared,key:record.key})
    checks.push({kind:'hidden-quantity-refused'})
  }
  await click('search-clear')
  await paint()
  assert.deepEqual(await current(),cleared)
  checks.push({kind:'cleared-on-search'})
  return checks
}

async function runCatalog(arg){
  assert(!consult && !dropAck && !process.argv.includes('--bench') && !process.argv.includes('--export'))
  const seed=Number(arg.slice('--catalog='.length))
  assert(Number.isInteger(seed) && seed>=1 && seed<=1000,'Expected a catalog seed in 1..1000')
  const {target,decoys}=generateCatalog(seed)
  const input=await openCatalog(seed)
  if(recording){
    await call('Page.startScreencast',{format:'jpeg',quality:92,everyNthFrame:1})
    await linger(650)
  }
  await capture('00-catalog')
  const held=[]
  if(process.argv.includes('--catalog-drift')){
    const request={read,call:input,seed,code:target.code,revision:target.revision}
    // Faults are injected by the examiner in the synthetic page only.
    // The driver still observes the UI and issues ordinary input events.
    await assert.rejects(lookupCatalog({...request,seed:seed===1?2:1}),/Unexpected catalog path/)
    held.push('wrong-seed')
    await read(`(()=>{
      window.testSelections=[]
      document.addEventListener('catalog:select',e=>window.testSelections.push(e.detail.key))
      document.querySelector('#search-form').addEventListener('submit',()=>{
        document.addEventListener('catalog:results',()=>{
          const list=document.querySelector('#results-list')
          list.dataset.searchSeq=String(Number(list.dataset.searchSeq)-1)
        },{once:true})
      },{once:true})
    })()`)
    await assert.rejects(lookupCatalog(request),/superseded|not witnessed|changed before selection/)
    assert.deepEqual(await read('window.testSelections'),[])
    held.push('stale-results')
    // Leave debounce enabled, but swallow the explicit submit. A completion
    // for the very same query is still not evidence of a new submission.
    await read(`document.getElementById('search-form').addEventListener('submit',event=>{
      event.preventDefault()
      event.stopImmediatePropagation()
    },{once:true,capture:true})`)
    await assert.rejects(lookupCatalog(request),/submission not witnessed/)
    assert.deepEqual(await read('window.testSelections'),[])
    held.push('dropped-submit')
    const beforeClickFaults={
      'wrong-query': "list.dataset.committedRevision='R00'",
      'newer-search': "list.dataset.pendingSeq=String(Number(list.dataset.pendingSeq)+1)",
    }
    for(const [name,fault] of Object.entries(beforeClickFaults)){
      await read(`document.getElementById('search-form').addEventListener('submit',()=>{
        document.addEventListener('catalog:results',()=>{
          const list=document.getElementById('results-list')
          ${fault}
        },{once:true})
      },{once:true})`)
      await assert.rejects(lookupCatalog(request),/superseded|changed before selection/)
      assert.deepEqual(await read('window.testSelections'),[])
      held.push(name)
    }
    // Change the hit region *after* the real press. Releasing on it could
    // otherwise select a row the driver never examined.
    for(const [name,fault] of Object.entries({
      'row-moved': "button.style.transform='translateX(35px)'",
      'row-replaced': "button.replaceWith(button.cloneNode(true))",
      'search-while-pressed': "document.querySelector('#search-form').requestSubmit()",
    })){
      await read(`document.getElementById('results-list').addEventListener('mousedown',event=>{
        const button=event.target.closest('.row-btn')
        window.pressedFault=${JSON.stringify(name)}
        ${fault}
      },{once:true})`)
      await assert.rejects(lookupCatalog(request),/changed before selection/)
      assert.equal(await read('window.pressedFault'),name)
      assert.deepEqual(await read('window.testSelections'),[])
      held.push(name)
    }
    const detailFaults={
      'stale-detail': "document.getElementById('detail-pane').dataset.detailSeq='0'",
      'wrong-app-key': "document.getElementById('catalog-app').dataset.selectedKey='wrong'",
      'wrong-pane-key': "document.getElementById('detail-pane').dataset.selectedKey='wrong'",
      'wrong-pressed-row': "document.querySelector('.row-btn .cell-rev').textContent='R00'",
    }
    for(const [name,fault] of Object.entries(detailFaults)){
      assert(lease.renew(token))
      await read(`document.addEventListener('catalog:select',()=>{${fault}},{once:true})`)
      await assert.rejects(lookupCatalog(request),/Detail identity validation failed|superseded during selection/)
      held.push(name)
    }
    const selected=await read('window.testSelections')
    assert.deepEqual(selected,Object.keys(detailFaults).map(()=>target.key))
    // Retain a reference to the old result, then attempt a late activation
    // after the next render has committed a different revision.
    await read("window.detachedRow = document.querySelector('.row-btn'); true")
    const other=await lookupCatalog({...request,revision:decoys[0].revision})
    assert(gradeCatalog(decoys[0],other).pass)
    assert(await read("!window.detachedRow.isConnected"))
    await read("window.detachedRow.click(); true")
    assert.deepEqual(await read('window.testSelections'),[...selected,decoys[0].key])
    held.push('detached-row')
    await capture('00-decoy')
    await linger(1000)
  }
  const t=performance.now()
  const observed=await lookupCatalog({read,call:input,seed,code:target.code,revision:target.revision})
  const elapsedMs=performance.now()-t
  const grade=gradeCatalog(target,observed)
  assert(grade.pass,grade.failures.join(', '))
  assert.equal(decoys.length,2)
  assert(decoys.every(d=>!gradeCatalog(d,observed).pass))
  if(held.length)assert.deepEqual(await read('window.testSelections'),
    [target.key,target.key,target.key,target.key,decoys[0].key,target.key])
  await capture('01-selected')
  const explanations=process.argv.includes('--catalog-help') ? await checkCatalogHelp(target) : []
  assert.deepEqual(errors,[])
  await linger(1400)
  await finishRecording()
  const report={seed,observed,elapsedMs,recording,verified:true,decoysRejected:decoys.length,held,explanations}
  writeFileSync(join(out,'catalog.json'),JSON.stringify(report,null,2))
  console.log(report)
}

async function runEditor(){
  await call('Page.navigate',{url:server.url})
  const deadline=performance.now()+6000
  do{
    if(performance.now()>deadline)throw Error('Not ready '+JSON.stringify(errors))
    await paint()
  }while(!await read("document.documentElement.dataset.ready==='true'"))
  await attachGuard()
  let scopeChecks
  if(process.argv.includes('--drift')){
    scopeChecks=await read("import('/scope-check.mjs').then(m=>m.checkScope())")
    console.log('Scope checks',scopeChecks)
    assert(Object.values(scopeChecks).every(v=>v===true),'Scope check failed')
  }
  const held = process.argv.includes('--drift') ? await driftCases(await snapshot()) : []
  if(held.length){
    await read("document.querySelector('#assistant-host').style.flexDirection='row-reverse'")
    console.log('Held stale controls:',held)
  }
  if(initialCut){
    const cut=Number(initialCut.slice('--initial-cut='.length))
    assert(Number.isInteger(cut) && cut>=120 && cut<=234 && cut%6===0,'Choose a six-frame boundary')
    for(let i=0;i<Math.abs(cut-180)/6;i++)await click(cut<180?'earlier':'later')
    assert.equal((await snapshot()).split,cut)
  }
  const before=await snapshot()
  if(recording){
    await call('Page.startScreencast',{format:'jpeg',quality:92,everyNthFrame:1})
    await linger(800)
  }
  await capture('00-editor')
  await circle()
  await assertOverlay('Edit point')
  await capture('01-explain')
  if(process.argv.includes('--why')){
    await linger(1300)
    await mode('Why')
    await assertOverlay('Why')
    assert.deepEqual(await snapshot(),before)
    assert(await read("document.getElementById('apply').hidden"))
    await capture('01-why')
  }
  if(consult){
    assert(!recording&&!process.argv.includes('--bench')&&!process.argv.includes('--export'))
    await consultPlanner(before)
  }else{
    await linger(2300)
    await mode('Guide')
    await assertOverlay('Move this cut later')
    await capture('02-guide')
    await linger(2000)
    await mode('Plan')
    await assertOverlay('Extend Ridge')
    await assertOverlay('Nothing has changed yet')
    await assertOverlay('frame 180 to 186')
    await capture('03-plan')
    await linger(2200)
    assert.deepEqual(await snapshot(),before)
    const begin=performance.now()
    const effectId=randomUUID()
    const plan=propose(before,'miss',effectId)
    async function guardedSeat(plan, initial, requestId, spans={}, loseAck=false) {
      const t=performance.now()
      const mark=await bind(plan.before)
      assert(mark,'No unique live target')
      spans.bind=performance.now()-t
      let checkedAt
      return {
        async observe(){
          const t=performance.now()
          const state=await snapshot(false)
          spans[checkedAt?'after':'reobserve']=performance.now()-t
          checkedAt=performance.now()
          return state
        },
        coverage:()=> 'miss',
        async trim(){
          assert(lease.valid(token))
          const t=performance.now()
          spans.claim=t-checkedAt
          const request={mark,attempt:{effectId:requestId,key:plan.key,digest:plan.digest}}
          assert(await guardCall('consume',request,loseAck),'Target changed at dispatch')
          spans.input=performance.now()-t
        },
        async check(){
          const proof=gradeTrim({before:initial,after:await snapshot()})
          spans.proof=performance.now()-checkedAt
          checkedAt=performance.now()
          return proof.pass
        }
      }
    }
    const seat=await guardedSeat(plan,before,effectId,{},dropAck)
    const receipts=()=>guardCall('receiptLog',null)
    const checkpoint=join(out,'checkpoint.json')
    const beforeCursor=(await receipts()).at(-1)?.cursor ?? 0
    writeFileSync(checkpoint,JSON.stringify({effectId,plan,beforeCursor,initial:before}),
      {flag:'wx',mode:0o600,flush:true})
    let result=await execute({effectId,plan,seat,journal})
    if(dropAck){
      assert.equal(result.status,'uncertain')
      journal.close()
      journal=new Journal(join(out,'exam.sqlite'))
      const saved=JSON.parse(readFileSync(checkpoint,'utf8'))
      const recovery={...saved,journal,receipts,seat:{
        observe:snapshot,
        async check(_,initial){return gradeTrim({before:initial,after:await snapshot()}).pass}
      }}
      const noEvidence=await reconcile({...recovery,receipts:async()=>[]})
      assert.equal(noEvidence.status,'uncertain')
      assert.equal(journal.status(plan.key,plan.digest),'uncertain')
      result=await reconcile(recovery)
      assert.equal(result.status,'verified')
      assert.equal(result.dispatched,false)
      assert.equal((await reconcile(recovery)).alreadyVerified,true)
      const events=await receipts()
      assert.equal(events.length,1)
      writeFileSync(join(out,'recovery.json'),JSON.stringify({
        firstStatus:'uncertain',noEvidence,result,events,originalEffects:events.length,recoveryWrites:0
      },null,2))
    }
    const stepMs=performance.now()-begin
    assert.equal(result.status,'verified')
    await assertOverlay('Last edit')
    await assertOverlay('The cut moved')
    await assertOverlay('frame 180 to 186')
    assert(await read("document.querySelector('#apply').hidden"))
    const after=await snapshot()
    await capture('04-review')
    if(process.argv.includes('--export')){
      // Exact synthetic edit from the live editor, plus a deterministic audio reference.
      for(let i=0;i<after.total;i++){
        assert(lease.renew(token))
        const data=await read(`import('/editor.mjs').then(m=>m.exportFrame(${i},${after.revision}))`)
        assert(data.startsWith('data:image/jpeg;base64,'))
        writeFileSync(join(profile,'frame-'+i+'.jpg'),Buffer.from(data.split(',')[1],'base64'))
      }
      execFileSync('ffmpeg',['-loglevel','error','-nostdin','-n','-framerate','30','-i','frame-%d.jpg',
        '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=12',
        '-c:v','libx264','-pix_fmt','yuv420p','-threads','2','-c:a','pcm_s16le',
        join(out,'cut.mov')],{cwd:profile,timeout:60000})
      assert.deepEqual(await snapshot(),after)
    }
    await linger(2200)
    await finishRecording()
    await mode('Plan')
    await click('earlier')
    assert.equal(await read("document.querySelector('#apply').hidden"),true)
    assert.equal((await snapshot()).split,180)
    assert.equal((await execute({effectId,plan,seat,journal})).status,'stale')
    assert.deepEqual(errors,[])
    let warm
    if(process.argv.includes('--bench')){
      assert(!recording)
      const ms=[], phases=[]
      for(let i=0;i<100;i++){
        assert(lease.renew(token))
        await mode('Plan')
        const id=randomUUID()
        const t=performance.now()
        const initial=await snapshot()
        const next=propose(initial,'miss',id)
        const spans={observation:performance.now()-t}
        const outcome=await execute({effectId:id,plan:next,seat:await guardedSeat(next,initial,id,spans),journal})
        assert.equal(outcome.status,'verified')
        ms.push(performance.now()-t)
        spans.remaining=ms.at(-1)-Object.values(spans).reduce((a,b)=>a+b,0)
        phases.push(spans)
        await click('reset')
      }
      const ranked=ms.slice().sort((a,b)=>a-b)
      warm={scheduled:100,verified:ms.length,p50:ranked[49],p95:ranked[94],ms,phases}
      console.log('100 checked trims including observation, journal and visual readback',warm.p50,warm.p95)
      assert.deepEqual(errors,[])
    }
    const witnessed=await receipts()
    assert.equal(witnessed.length,1+(warm?.verified ?? 0))
    assert.equal(new Set(witnessed.map(r=>r.effectId)).size,witnessed.length)
    const report={fixture:'Cutroom',platform:process.platform,backend:'headless-chrome-pipe',
      before:before.split,after:after.split,verified:gradeTrim({before,after}).pass,
      staleRejected:true,explainNoEdit:true,held,scopeChecks,recording,dropAck,stepMs,totalMs:performance.now()-started}
    writeFileSync(join(out,'result.json'),JSON.stringify({...report,warm},null,2))
    console.log(report)
  }
}
try{
  const {targetId}=await call('Target.createTarget',{url:'about:blank'})
  ;({sessionId}=await call('Target.attachToTarget',{targetId,flatten:true}))
  await call('Runtime.enable')
  await call('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false})
  const catalog=process.argv.find(a=>a.startsWith('--catalog='))
  const batch=process.argv.find(arg=>arg.startsWith('--batch-pass='))
  const roll=process.argv.find(arg=>arg.startsWith('--roll='))
  const decisions=process.argv.find(arg=>arg.startsWith('--decisions='))
  const receipt=process.argv.find(arg=>arg.startsWith('--receipt='))
  if(reviewURL){
    const {testReview}=await import('./replay/stock-review-exam.mjs')
    const guardedClick=async id=>{
      assert.equal(await read('location.href'),reviewURL)
      await click(id)
    }
    const report=await testReview({call,read,click:guardedClick,paint,capture,url:reviewURL})
    assert.equal(await read('location.href'),reviewURL)
    assert.deepEqual(errors,[])
    assert(lease.valid(token))
    writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
    console.log(JSON.stringify(report))
  }else if(studio){
    const {runStudio}=await import('./replay/studio-exam.mjs')
    const scopedCall=async(method,params)=>{
      assert(lease.valid(token))
      if(method.startsWith('Input.'))assert.equal(await read('location.href'),studioURL)
      return call(method,params)
    }
    // Deliberately reach the same frame via a manual control or replace the
    // request just after Apply. Neither trace is valid handoff evidence.
    const studioClick=async id=>{
      if(!probe || id!=='brief-apply')return click(id)
      if(probe==='--break-studio=manual')return click(handoff==='linger'?'later':'earlier')
      await click(id)
      if(probe==='--break-studio=lost-lease')return lease.fence()
      await click('brief-input')
      await scopedCall('Input.insertText',{text:' changed'})
    }
    const studioResult=await runStudio({out,url:studioURL,call:scopedCall,read,paint,click:studioClick,snapshot,capture,handoff,
      canPublish:()=>lease.valid(token) && errors.length===0,
      correct:process.argv.includes('--correct'),
      recording,linger,finishRecording})
    assert(lease.valid(token))
    assert.deepEqual(errors,[])
    if(studioResult.handoffSha256)console.log('CU_HANDOFF '+studioResult.handoffSha256)
  }else if(readersArg.length){
    const {createReaders}=await import('./replay/catalog-readers.mjs')
    const {runFanout}=await import('./replay/fanout.mjs')
    const count=Number(readersArg[0].slice('--readers='.length))
    const readers=await createReaders({count,call,url:server.url,lease,token})
    assert.equal(readers.length,count)
    assert(lease.valid(token))
    await runFanout({out,readers,count:rowsArg.length ? Number(rowsArg[0].slice(7)) : 100})
    assert(lease.valid(token))
    assert.deepEqual(errors,[])
  }else if(receipt){
    assert(!catalog && !batch && !roll && !decisions && !consult && !dropAck)
    const {reviewReceipt}=await import('./replay/screen-roll.mjs')
    await reviewReceipt({file:receipt.slice('--receipt='.length),url:server.url,call,read,paint,capture,snapshot})
    assert.deepEqual(errors,[])
  }else if(decisions || requests.length){
    assert(!catalog && !batch && !roll && !consult && !dropAck)
    const {replayDecisions}=await import('./replay/roll-display.mjs')
    await replayDecisions({file:decisions?.slice('--decisions='.length),requests,out,url:server.url,call,read,paint,
      click,snapshot,capture,recording,linger,finishRecording,renew:()=>assert(lease.renew(token))})
    assert.deepEqual(errors,[])
  }else if(roll){
    assert(!catalog && !batch && !dropAck)
    const {reviewRoll}=await import('./replay/screen-roll.mjs')
    await reviewRoll({file:roll.slice(7),out,url:server.url,call,read,paint,click,circle,mode,capture,
      consult:consult ? requestProposal : null,assertOverlay,snapshot,linger,recording,finishRecording,ensureLive:()=>{
        assert(lease.valid(token))
        assert.deepEqual(errors,[])
      }})
  }else if(batch){
    assert(!catalog && !consult && !dropAck)
    const {browserPass}=await import('./replay/live-batch.mjs')
    if(recording)await call('Page.startScreencast',{format:'jpeg',quality:88,everyNthFrame:1})
    await browserPass(out,batch.slice('--batch-pass='.length),async request=>{
      const input=await openCatalog(request.seed)
      const observed=await lookupCatalog({read,call:input,...request})
      assert.equal(await read("document.getElementById('selected-key').textContent"),request.code+'@'+request.revision)
      await linger(280)
      return observed
    })
    assert.deepEqual(errors,[])
    await capture('last-page')
    await finishRecording()
  }else if(catalog)await runCatalog(catalog)
  else await runEditor()
} finally {
  lease.fence();journal.close();server.close()
  if(child.exitCode===null&&child.pid){
    const exited=once(child,'exit')
    child.kill('SIGTERM')
    const hardStop=setTimeout(()=>child.kill('SIGKILL'),2000)
    await exited;clearTimeout(hardStop)
  }
  rmSync(profile,{recursive:true,force:true,maxRetries:3})
}
