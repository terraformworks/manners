// CU lead, 16 Dec 2026. Seat side of the model relay. Same ask() shape as sol.mjs.
// The API key never reaches the seat: a request file is written here, the controller's relay
// (relay_controller.mjs, over one SSH pipe) calls the model and writes the reply file back.
import {writeFileSync, renameSync, readFileSync, existsSync, mkdirSync, watch, readdirSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {randomBytes} from 'node:crypto'
const relayDir=join(process.cwd(),'job','relay')
if(!existsSync(relayDir))mkdirSync(relayDir,{recursive:true,mode:0o700})
const cfg=JSON.parse(readFileSync('job.json','utf8'))
export const MODEL=cfg.model?.name??'claude-opus-5-5'
export async function ask(folder,image,prompt,schema,signal,timeout=120000){
  if(!image.startsWith('/'))throw Error('image path must be absolute')
  const id=Date.now().toString(36)+'-'+randomBytes(4).toString('hex')
  const req=join(relayDir,'req-'+id+'.json'), res=join(relayDir,'res-'+id+'.json')
  mkdirSync(folder,{recursive:true,mode:0o700})
  writeFileSync(join(folder,'prompt-'+id+'.txt'),prompt,{mode:0o600})
  const tmp=req+'.tmp'
  writeFileSync(tmp,JSON.stringify({id,model:MODEL,effort:cfg.model?.effort??'high',prompt,schema,image}),{mode:0o600})
  renameSync(tmp,req)
  const reply=await new Promise((resolve,reject)=>{
    const done=(err,val)=>{clearTimeout(timer);clearInterval(poll);try{w.close()}catch{};signal?.removeEventListener('abort',onAbort);err?reject(err):resolve(val)}
    const check=()=>{if(existsSync(res)){try{done(null,JSON.parse(readFileSync(res,'utf8')))}catch(e){done(Error('relay reply unreadable'))}}}
    const w=watch(relayDir,check)
    const poll=setInterval(check,250)
    const timer=setTimeout(()=>done(Error('relay timeout')),timeout)
    const onAbort=()=>done(Error('relay aborted'))
    signal?.addEventListener('abort',onAbort,{once:true})
    check()
  })
  writeFileSync(join(folder,'reply-'+id+'.json'),JSON.stringify(reply),{mode:0o600})
  if(reply.error)throw Error('relay '+String(reply.error).slice(0,80))
  return {reply:reply.reply,usage:reply.usage??null,ms:reply.ms}
}
