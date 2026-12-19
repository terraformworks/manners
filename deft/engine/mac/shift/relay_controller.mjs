// CU lead, 16 Dec 2026. Controller side of the model relay. Runs on the MacBook Pro controller, where the
// dedicated Computer Use key lives (packages/computer-use/.env). Opens one SSH pipe to the seat's relay_pump,
// answers each request with Claude through engine/claude-api.mjs, and logs token usage for costing.
// Usage: node relay_controller.mjs <seat ssh command script> <seat folder> <usage log>
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
import {performance} from 'node:perf_hooks'
import {createComputerUseClaude} from '../../claude-api.mjs'
const [seat,folder,usageLog]=process.argv.slice(2)
if(!/^\/private\/tmp\/cu-shift\.[a-zA-Z0-9]{8}$/.test(folder))throw Error('bad folder')
const claude=createComputerUseClaude()
const PRICE={'claude-opus-5-5':[4,20],'claude-fable-5-2':[8,40]}
function parseReply(text,schema){
  const a=text.indexOf('{'),b=text.lastIndexOf('}')
  if(a<0||b<a)throw Error('no JSON object')
  const v=JSON.parse(text.slice(a,b+1))
  for(const k of schema?.required??[])if(!(k in v))throw Error('missing '+k)
  return v
}
async function answer(r){
  const prompt=r.prompt+'\n\nReturn only one JSON object that matches this JSON Schema, with no other text:\n'+JSON.stringify(r.schema)
  const t0=performance.now()
  let lastErr
  for(let attempt=0;attempt<2;attempt++){
    try{
      const res=await claude({model:r.model,prompt,maxTokens:4096,images:[{mediaType:'image/png',data:Buffer.from(r.image,'base64')}]})
      const reply=parseReply(res.text,r.schema)
      const ms=Math.round(performance.now()-t0)
      const [pi,po]=PRICE[r.model]??[0,0]
      const usd=(res.usage.input_tokens*pi+res.usage.output_tokens*po)/1e6
      appendFileSync(usageLog,JSON.stringify({at:new Date().toISOString(),id:r.id,model:r.model,ms,attempt,usage:res.usage,usd:Math.round(usd*10000)/10000})+'\n')
      return {id:r.id,reply,usage:res.usage,ms}
    }catch(e){lastErr=String(e.message).slice(0,80)}
  }
  appendFileSync(usageLog,JSON.stringify({at:new Date().toISOString(),id:r.id,model:r.model,error:lastErr})+'\n')
  return {id:r.id,error:lastErr}
}
async function connect(){
  const child=spawn(seat,[`cd ${folder} && exec node relay_pump.mjs ${folder}`],{stdio:['pipe','pipe','inherit']})
  createInterface({input:child.stdout}).on('line',async line=>{
    let r;try{r=JSON.parse(line)}catch{return}
    const out=await answer(r)
    child.stdin.write(JSON.stringify(out)+'\n')
  })
  return new Promise(res=>child.on('exit',res))
}
while(true){
  const code=await connect()
  console.error(new Date().toISOString(),'relay pipe closed',code,'- reconnecting in 5 s')
  await new Promise(r=>setTimeout(r,5000))
}
