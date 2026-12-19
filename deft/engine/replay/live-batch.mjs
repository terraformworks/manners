// Exercise a serial, private browser worker across separate Chrome profiles.
// Default: three processes, 30 items, a scheduled interruption, a resume and a zero-lookup reopen.
// --count=N (1..100): a timed single-seat run of N items, then a zero-lookup reopen in a fresh process.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runBatch } from '../batch.mjs'
import { generateCatalog } from '../browser/catalog.mjs'
import { gradeCatalog } from './catalog-exam.mjs'

const COUNT_ENV='LIVE_BATCH_COUNT', MAX_COUNT=100
const makeRequests=(length,top)=>Array.from({length}, (_,i)=>{
  const seed = top-i
  const {code,revision}=generateCatalog(seed).target
  return {seed,code,revision}
})
const requests=makeRequests(30,130)
const phases=['interrupt','resume','reopen']
const timedPhases=['timed','reopen']
const readJSON=path=>JSON.parse(readFileSync(path,'utf8'))
const epoch=ms=>performance.timeOrigin+ms
const iso=t=>new Date(t).toISOString()
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fields=r=>({code:r.code,revision:r.revision,title:r.title,quantity:r.quantity})

function parseCount(raw) {
  const count=Number(raw)
  assert(/^\d+$/.test(String(raw)) && Number.isSafeInteger(count) && count>=1 && count<=MAX_COUNT,
    `count must be an integer in 1..${MAX_COUNT}`)
  return count
}
// Timed runs use seeds 300 down to 201, disjoint from the 30-item exam's 130..101.
const timedJob=count=>({requests:makeRequests(count,300),jobId:'chrome-catalog-timed-'+count})

// Nearest-rank percentile over a nonempty sample.
function percentile(sample,p) {
  const ranked=sample.toSorted((a,b)=>a-b)
  return ranked[Math.max(0,Math.ceil(p*ranked.length)-1)]
}
const stats=sample=>({n:sample.length,p50:percentile(sample,0.5),p95:percentile(sample,0.95),
  max:Math.max(...sample),totalMs:sample.reduce((a,b)=>a+b,0)})

export async function browserPass(out, phase, lookup) {
  const readyMs=performance.now()
  const timed=process.env[COUNT_ENV]!==undefined
  const count=timed ? parseCount(process.env[COUNT_ENV]) : null
  const job=timed ? timedJob(count) : {requests,jobId:'chrome-catalog'}
  assert((timed?timedPhases:phases).includes(phase))
  const ctrl=new AbortController()
  const attempts=[]
  const start=performance.now()
  async function worker(request) {
    const now=performance.now()
    // With one seat, the next assignment starts only after the previous proof commits.
    if(attempts.length) attempts.at(-1).settledMs ??= now
    if (phase==='interrupt' && attempts.length===15) {
      ctrl.abort()
      throw Error('Scheduled cancellation before lookup 16')
    }
    const wrong = phase==='interrupt' && attempts.length===4
    const {seed,code,revision}=request
    const attemptedRevision=wrong ? generateCatalog(seed).decoys[0].revision : revision
    const event={seed,code,requested:revision,searched:attemptedRevision,startedMs:now}
    attempts.push(event)
    const observed=await lookup({seed,code,revision:attemptedRevision})
    event.observedMs=performance.now()
    event.observed=observed
    return observed
  }
  const result=await runBatch({
    path:join(out,'..','catalog.sqlite'),jobId:job.jobId,requests:job.requests,
    workers:[worker],limit:1,signal:ctrl.signal
  })
  const endMs=performance.now()
  if(attempts.length) attempts.at(-1).settledMs ??= endMs
  const report={phase,elapsedMs:endMs-start,attempts,...result}
  if(timed){
    report.count=count
    report.jobId=job.jobId
    // Epoch milliseconds on this host's wall clock; the parent compares them with its own.
    report.clock={processStart:performance.timeOrigin,ready:epoch(readyMs),runStart:epoch(start),runEnd:epoch(endMs)}
    report.items=attempts.map(a=>({seed:a.seed,startedAt:epoch(a.startedMs),observedAt:epoch(a.observedMs),
      settledAt:epoch(a.settledMs),lookupMs:a.observedMs-a.startedMs,settleMs:a.settledMs-a.observedMs,
      itemMs:a.settledMs-a.startedMs}))
  }
  writeFileSync(join(out,'pass.json'),JSON.stringify(report,null,2),{flag:'wx'})
  console.log(phase,report.status,report.results.length,'verified',attempts.length,'lookups')
}

function checkPass(report,phase,expectedSeeds) {
  assert.equal(report.phase,phase)
  const attempted=report.attempts.map(a=>a.seed)
  assert.equal(new Set(attempted).size,attempted.length)
  assert.deepEqual(attempted.toSorted(),expectedSeeds.toSorted())
  for(const attempt of report.attempts) {
    const {target,decoys}=generateCatalog(attempt.seed)
    const expected=attempt.searched===target.revision ? target : decoys[0]
    assert(gradeCatalog(expected,attempt.observed).pass)
  }
  const partial=phase==='interrupt'
  assert.equal(report.status,partial?'cancelled':'complete')
  const accepted=partial ? new Set(expectedSeeds.filter(seed=>seed!==105)) : new Set(requests.map(r=>r.seed))
  const ordered=requests.filter(r=>accepted.has(r.seed))
  assert.deepEqual(report.missing,requests.filter(r=>!accepted.has(r.seed)))
  assert.equal(report.results.length,ordered.length)
  ordered.forEach((r,i)=>assert(gradeCatalog(generateCatalog(r.seed).target,report.results[i]).pass))
  if(partial) assert.notEqual(report.attempts[4].observed.revision,report.attempts[4].requested)
}

// Independent of runBatch: grade every observed read and every returned row against the generator.
function checkTimedPass(report,phase,job,spawnAt,exitAt) {
  assert.equal(report.phase,phase)
  assert.equal(report.jobId,job.jobId)
  assert.equal(report.status,'complete')
  assert.deepEqual(report.missing,[])
  assert.equal(report.results.length,job.requests.length)
  job.requests.forEach((r,i)=>{
    const {target}=generateCatalog(r.seed)
    assert.equal(target.code,r.code)
    assert.equal(target.revision,r.revision)
    assert(gradeCatalog(target,report.results[i]).pass)
  })
  const c=report.clock
  assert(spawnAt<=c.processStart+1 && c.processStart<=c.ready && c.ready<=c.runStart && c.runStart<=c.runEnd && c.runEnd<=exitAt+1)
  if(phase==='reopen'){
    assert.equal(report.attempts.length,0,'reopen must not look anything up')
    return
  }
  const attempted=report.attempts.map(a=>a.seed)
  assert.deepEqual(attempted.toSorted(),job.requests.map(r=>r.seed).toSorted())
  assert.equal(new Set(attempted).size,attempted.length)
  for(const a of report.attempts){
    assert.equal(a.searched,a.requested)
    assert(gradeCatalog(generateCatalog(a.seed).target,a.observed).pass)
  }
  assert.equal(report.items.length,job.requests.length)
  let previous=c.runStart
  for(const item of report.items){
    assert(previous<=item.startedAt && item.startedAt<=item.observedAt && item.observedAt<=item.settledAt && item.settledAt<=c.runEnd)
    previous=item.settledAt
  }
}

// Reads the checkpoint directly, with writes refused, after the writing process has exited.
function checkStore(path,job) {
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA query_only=ON')
    assert.equal(db.prepare('SELECT status FROM batch_jobs WHERE job_id=?').get(job.jobId)?.status,'complete')
    const rows=db.prepare(`SELECT request_index,seed,code,revision,title,quantity,proof_id FROM batch_records
      WHERE job_id=? ORDER BY request_index`).all(job.jobId).map(r=>({...r}))
    assert.equal(rows.length,job.requests.length)
    rows.forEach((r,i)=>{
      assert.equal(r.request_index,i)
      assert.equal(r.seed,job.requests[i].seed)
      assert(gradeCatalog(generateCatalog(r.seed).target,fields(r)).pass)
      assert(typeof r.proof_id==='string' && r.proof_id.length>0)
    })
    assert.equal(new Set(rows.map(r=>r.proof_id)).size,rows.length)
    return {rows:rows.length,records:rows.map(fields),digest:digest(rows)}
  }finally{db.close()}
}

function spawnPass(dir,phase,env,timeout,record=false) {
  const spawnAt=Date.now()
  const child=spawnSync(process.execPath,[
    fileURLToPath(new URL('../exam.mjs',import.meta.url)),dir,'--batch-pass='+phase,
    ...(record?['--record']:[]),
  ],{stdio:'inherit',timeout,env})
  const exitAt=Date.now()
  assert.equal(child.status,0,child.error?.message)
  return {report:readJSON(join(dir,'pass.json')),spawnAt,exitAt}
}

function runInterrupted(out) {
  const env={...process.env}
  delete env[COUNT_ENV]
  const summary=[]
  let next=Array.from({length:15},(_,i)=>101+i)
  for(const phase of phases){
    const record=process.argv.includes('--record') && phase!=='reopen'
    const {report}=spawnPass(join(out,phase),phase,env,90000,record)
    checkPass(report,phase,next)
    next=report.missing.map(r=>r.seed)
    summary.push({phase,record,status:report.status,lookups:report.attempts.length,verified:report.results.length,
      missing:report.missing.length,elapsedMs:report.elapsedMs})
  }
  const evidence={profiles:3,requests:requests.length,passes:summary,wrongRevisionRejected:true,
    repeatedProvedItems:0,finalOrderVerified:true}
  writeFileSync(join(out,'result.json'),JSON.stringify(evidence,null,2))
  console.log(evidence)
}

function runTimed(out,count) {
  assert(!process.argv.includes('--record'),'Recording paces the browser; omit --record for timed runs')
  const job=timedJob(count)
  const env={...process.env,[COUNT_ENV]:String(count)}
  const db=join(out,'catalog.sqlite')
  const started=Date.now()

  const timed=spawnPass(join(out,'timed'),'timed',env,120000+count*5000)
  checkTimedPass(timed.report,'timed',job,timed.spawnAt,timed.exitAt)
  const stored=checkStore(db,job)
  timed.report.results.forEach((r,i)=>assert.deepEqual(fields(r),stored.records[i]))

  const reopen=spawnPass(join(out,'reopen'),'reopen',env,120000)
  checkTimedPass(reopen.report,'reopen',job,reopen.spawnAt,reopen.exitAt)
  reopen.report.results.forEach((r,i)=>assert.deepEqual(fields(r),stored.records[i]))
  const restored=checkStore(db,job)
  assert.equal(restored.digest,stored.digest)

  const t=timed.report, c=t.clock, items=t.items
  const lastSettled=Math.max(...items.map(i=>i.settledAt))
  const evidence={
    mode:'timed',seat:'single',profiles:2,count,jobId:job.jobId,seeds:[job.requests[0].seed,job.requests.at(-1).seed],
    timestamps:{started:iso(started),spawned:iso(timed.spawnAt),processStarted:iso(c.processStart),browserReady:iso(c.ready),
      runStarted:iso(c.runStart),firstItemStarted:iso(items[0].startedAt),lastItemDurable:iso(lastSettled),
      runCompleted:iso(c.runEnd),processExited:iso(timed.exitAt),reopenCompleted:iso(reopen.report.clock.runEnd),
      finished:iso(Date.now())},
    phasesMs:{
      setup:c.ready-timed.spawnAt, nodeStart:c.processStart-timed.spawnAt, browserSetup:c.ready-c.processStart,
      checkpointOpen:items[0].startedAt-c.runStart, items:lastSettled-items[0].startedAt,
      batch:t.elapsedMs, teardown:timed.exitAt-c.runEnd, timedProcess:timed.exitAt-timed.spawnAt,
      reopenBatch:reopen.report.elapsedMs, reopenProcess:reopen.exitAt-reopen.spawnAt,
    },
    // lookup: open page, real input, visible readback. settle: grade, SQLite proof commit, next scheduling
    // (the last item also includes the final checkpoint verification). item: lookup + settle.
    perItemMs:{lookup:stats(items.map(i=>i.lookupMs)),settle:stats(items.map(i=>i.settleMs)),item:stats(items.map(i=>i.itemMs))},
    throughputPerMin:count/((lastSettled-items[0].startedAt)/60000),
    items:items.map(i=>({seed:i.seed,startedAt:iso(i.startedAt),completedAt:iso(i.settledAt),
      lookupMs:i.lookupMs,settleMs:i.settleMs,itemMs:i.itemMs})),
    checks:{lookups:t.attempts.length,everyReadGraded:true,orderedResultsGraded:true,timestampsMonotonic:true,
      storeRowsAfterExit:stored.rows,storeDigest:stored.digest,reopenLookups:reopen.report.attempts.length,
      reopenRows:reopen.report.results.length,reopenMatchesStore:true,storeUnchangedByReopen:true},
  }
  writeFileSync(join(out,'result.json'),JSON.stringify(evidence,null,2),{flag:'wx'})
  console.log({count,setupMs:evidence.phasesMs.setup,itemsMs:evidence.phasesMs.items,perItemMs:evidence.perItemMs,
    checks:evidence.checks})
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2)
  const countArg=args.find(a=>a.startsWith('--count='))
  const count=countArg ? parseCount(countArg.slice('--count='.length)) : null
  const out=resolve(args.find(a=>!a.startsWith('--')) || 'run-'+Date.now())
  mkdirSync(out,{mode:0o700})
  if(count===null) runInterrupted(out)
  else runTimed(out,count)
}
