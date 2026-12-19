// CU lead, 16 Dec 2026. One learning-trial episode in Apple Preview, run only in a short exclusive worker window.
// The operator (Sol High) sees a window screenshot and a list of pressable controls and may only press them.
// The target orientation and source bytes stay outside the operator. An independent examiner reads the saved PDF.
import {DatabaseSync} from 'node:sqlite'
import {execFileSync, spawnSync} from 'node:child_process'
import {readFileSync, writeFileSync, realpathSync, lstatSync, mkdirSync, copyFileSync, constants} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {randomBytes, createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
import {performance} from 'node:perf_hooks'
import {Lease} from './lease.mjs'
import {previewTitle, recordDocFrame} from './frames.mjs'
const root=realpathSync('.')
const app='com.apple.Preview'
const home=join(homedir(),'Library/Application Support/Terraform Works/Computer Use')
const entry=name=>import(join(home,'current/src',name+'.ts'))
const {Helper}=await entry('native'), {EffectBroker}=await entry('broker')
const {Journal:WorkerJournal}=await entry('journal')
const {settings}=await entry('settings')
const helper=settings().helper
assert.equal(realpathSync(helper),realpathSync(join(homedir(),'Applications/Terraform Computer Use.app/Contents/MacOS/ComputerUse')))
const spec=JSON.parse(readFileSync('case.json','utf8'))
assert(spec.mode==='skill'&&Array.isArray(spec.starts)&&Number.isSafeInteger(spec.page))
const data=join(root,'trial'), media=join(data,'media'), work=join(data,'work')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const jobID=randomBytes(6).toString('hex'), name='CU-'+jobID+'.pdf'
const file=join(work,name)
const py=(...args)=>JSON.parse(execFileSync('python3',['-B','pages.py',...args],{timeout:20000,encoding:'utf8'}))
const alive=()=>spawnSync('/usr/bin/pgrep',['-x','Preview'],{encoding:'utf8'}).stdout.trim()
const health=db=>{
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state IN ('queued','running','approval','uncertain')").get().n,0)
  assert.equal(db.prepare('SELECT hold AS h FROM machine WHERE id=1').get().h,'')
}
const parent=new DatabaseSync(join(home,'journal.sqlite'),{readOnly:true})
health(parent)
assert.equal(alive(),'')
if(process.argv[2]==='--preflight') {console.log('Learning trial ready without desktop access');process.exit(0)}
assert.equal(process.argv[2],'--live')
assert.match(root,/^\/private\/tmp\/cu-learn\.[a-zA-Z0-9]{8}$/)
assert.equal(lstatSync(root).uid,process.getuid())
assert.equal(lstatSync(root).mode&0o077,0)
const lock=new DatabaseSync(join(home,'worker-lock.sqlite'))
lock.exec('PRAGMA busy_timeout=2000; BEGIN EXCLUSIVE')
health(parent)
for(const d of [data,media,work])mkdirSync(d,{mode:0o700})
const made=py('make-multi',String(spec.seed),spec.starts.join(','),file)
const source=readFileSync(file)
const srcPath=join(root,'source.pdf')
writeFileSync(srcPath,source,{flag:'wx',mode:0o400})
const store=new WorkerJournal(join(data,'trial.sqlite'),'mini')
const job=store.enqueue(jobID,'Probe: map Preview controls on a synthetic copy','learn-test')
assert.equal(store.claim()?.id,job.id)
const lease=new Lease(), token=lease.acquire(job.id), controller=new AbortController()
const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(300000)])
const keep=setInterval(()=>{if(!signal.aborted)lease.renew(token)},5000)
const interrupt=reason=>{lease.fence();controller.abort(Error('interrupted'));console.error('Guard stopped the trial:',String(reason).slice(0,70))}
let native,closing=false,task
const timings=[],events=[],turns=[],begin=performance.now()
function guard() {
  signal.throwIfAborted()
  assert(lease.valid(token));assert(lease.renew(token))
  health(parent)
  if(task)assert.equal(alive(),String(task.pid))
}
const log=(what,details={})=>{const e={what,ms:Math.round(performance.now()-begin),...details};timings.push(e);console.log(JSON.stringify(e))}
const ownedFile=()=>{const s=lstatSync(file);assert(s.isFile()&&s.nlink===1&&s.size<2e6&&s.uid===process.getuid());return readFileSync(file)}
const expectTask=v=>v.app===app&&previewTitle(v.title,name)&&v.identity?.modal===false&&v.identity.truncated===false&&v.identity.pid===task.pid&&v.identity.window===task.window&&v.window===task.window&&v.identity.generation===task.generation
// Never offered: anything that could send, share, print, export, sign or close.
const denied=/share|print|export|sign|send|mail|message|airdrop|delete|close|minimi|full ?screen|zoom button|password|lock/i
const pressRoles=['AXButton','AXRadioButton','AXCheckBox','AXMenuButton','AXPopUpButton','AXMenuItem','AXImage','AXCell','AXRow','AXGroup','AXStaticText','AXOutline','AXList']


const report={spec,name,headings:made.headings}
const ms=()=>Math.round((performance.now()-begin)*10)/10
try {
  guard()
  native=new Helper(helper,reason=>{if(!closing)interrupt(reason)},5500,e=>events.push({kind:e.kind,primitive:e.primitive}))
  let h=await native.call('hello')
  const startup=performance.now()+2400
  while(!h.input&&performance.now()<startup){guard();await new Promise(r=>setTimeout(r,100));h=await native.call('health')}
  assert(h.gui&&h.input&&h.screen&&h.accessibility&&!h.secureInput&&!h.desktopBlocker&&h.console==='unlocked')
  await native.call('arm',{apps:[app],folder:media,deferRecording:true,pressSelectors:[{role:'AXRadioButton'},{role:'AXStaticText'},{role:'AXImage'}]})
  const stamp=await native.call('watch')
  const broker=new EffectBroker(store,native,job.id,signal)
  const admit=(op,effect,route)=>{guard();broker.lease={intent:store.intent(job.id,op,JSON.stringify(effect),false,stamp.generation),route,approval:false,guiReason:'Run a learned Preview page-rotation skill on a synthetic copy.'}}
  const receipt=(op,outcome)=>{guard();store.receipt(job.id,op,outcome);broker.lease=undefined}
  admit('open-copy',{app,name,sha256:sha(source)},'process')
  await broker.guard('process.preview.open')
  guard()
  execFileSync('/usr/bin/open',['-n','-b',app,file,'--args','-ApplePersistenceIgnoreState','YES'],{timeout:5000})
  let start,seed=stamp
  const until=performance.now()+8000
  while(performance.now()<until){
    guard()
    seed=await native.call('awaitChange',{...seed,timeoutMs:180})
    const v=await native.call('observe',{pixels:false})
    if(v.app===app&&previewTitle(v.title,name)&&v.snapshot&&!v.identity?.modal){start=v;break}
  }
  assert(start,'No Preview document in focus')
  task={name,pid:start.identity.pid,generation:stamp.generation,window:start.window}
  receipt('open-copy',{window:start.window})
  // Let the sidebar settle once, then time the skill alone.
  await new Promise(r=>setTimeout(r,1500))
  const thumbs=v=>v.elements.filter(e=>e.role==='AXImage'&&e.bounds&&e.bounds[0]-v.frame.x<200).sort((a,b)=>a.bounds[1]-b.bounds[1]).map(e=>e.bounds[2]>e.bounds[3]?'landscape':'portrait')
  const t0=ms()
  let v=await broker.call('observe',{pixels:false})
  const t1=ms()
  const before=thumbs(v)
  report.before=before
  assert(before.length===spec.starts.length,'thumbnail count')
  // Skill precondition from Accessibility only: exactly the requested page is landscape.
  assert(before[spec.page-1]==='landscape'&&before.filter(x=>x==='landscape').length===1,'precondition failed')
  const label=v.elements.filter(e=>e.role==='AXStaticText'&&e.value===String(spec.page)&&e.bounds[0]-v.frame.x<200)
  assert(label.length===1,'page label not unique')
  admit('select',{page:spec.page},'ax')
  await broker.call('act',{app,op:'clickControl',window:v.title,snapshot:v.snapshot,selector:{role:'AXStaticText',value:String(spec.page)}})
  receipt('select',{page:spec.page})
  const t2=ms()
  let sel
  for(let i=0;i<40;i++){v=await broker.call('observe',{pixels:false});if(v.title.includes('Page '+spec.page+' of')){sel=ms();break}await new Promise(r=>setTimeout(r,10))}
  assert(sel,'selection not observed')
  const presses=[]
  for(let i=0;i<spec.presses;i++){
    admit('rotate-'+i,{page:spec.page},'ax')
    const a=ms()
    try{await broker.call('act',{app,op:'press',window:v.title,snapshot:v.snapshot,selector:{role:'AXRadioButton',description:'Rotate'}});receipt('rotate-'+i,{})}
    catch(e){if(!/AX press failed/.test(String(e.message)))throw e;broker.lease=undefined;presses.push({disputed:true})}
    presses.push({ms:Math.round((ms()-a)*10)/10})
    v=await broker.call('observe',{pixels:false})
  }
  const t3=ms()
  let after,t4
  for(let i=0;i<60;i++){v=await broker.call('observe',{pixels:false});after=thumbs(v);if(after.every(x=>x==='portrait')){t4=ms();break}await new Promise(r=>setTimeout(r,10))}
  report.after=after
  report.timing={observeMs:t1-t0,clickMs:t2-t1,selectionSeenMs:sel-t2,pressesMs:t3-sel,presses,verifiedByAxMs:t4?t4-t3:null,totalSkillMs:t4?t4-t0:null}
  log('skill',report.timing)
} catch(e) {
  if(store.get(job.id).state==='running')store.interrupt(job.id,'skill halted')
  report.error=String(e.message).slice(0,240)
  console.error('Skill held:',report.error,e.stack?.match(/learn_trial.mjs:\d+/)?.[0])
  process.exitCode=1
} finally {
  clearInterval(keep)
  if(native&&!native.dead&&task&&!signal.aborted&&lease.valid(token))try{
    const close=store.enqueue(jobID+'-close','Quit only the owned Preview test process','learn-test')
    assert.equal(store.claim().id,close.id)
    const b=new EffectBroker(store,native,close.id,signal)
    b.lease={intent:store.intent(close.id,'cleanup',JSON.stringify(task),false,task.generation),route:'process',approval:false}
    await b.guard('process.close-trial')
    execFileSync('/usr/bin/osascript',['-l','JavaScript','-e',"ObjC.import('AppKit');const p=$.NSRunningApplication.runningApplicationWithProcessIdentifier("+task.pid+");if(ObjC.unwrap(p.bundleIdentifier)!=='com.apple.Preview')throw Error('wrong app');Boolean(p.terminate)"],{timeout:3000,encoding:'utf8'})
    for(let i=0;i<40&&alive();i++)await new Promise(r=>setTimeout(r,250))
  }catch(e){console.log('cleanup held',e.message?.slice(0,115));report.cleanupHeld=true}
  closing=true
  if(native&&!native.dead){try{await native.call('disarm')}catch{}finally{native.child.stdin.end();await native.closed}}
  const targets=spec.starts.map((a,i)=>i===spec.page-1?((a-90*spec.presses)%360+360)%360:a)
  try{report.examAfterQuit=py('examine-multi',srcPath,file,targets.join(','))}catch(e){report.examAfterQuit={error:String(e.message).slice(0,120)}}
  report.passed=report.examAfterQuit?.passed===true&&!report.error&&targets.every(x=>x===0)
  report.timings=timings
  writeFileSync(join(data,'report.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
  lease.release(token);store.db.close();parent.close();lock.close()
}
