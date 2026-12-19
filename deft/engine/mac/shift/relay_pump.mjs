// CU lead, 16 Dec 2026. Runs on the seat under the controller's SSH session. Streams pending model
// requests (with the screenshot inlined) to stdout as JSON lines and writes replies read from stdin.
// Usage: node relay_pump.mjs <seat job folder>
import {readdirSync, readFileSync, writeFileSync, renameSync, existsSync, watch, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
const root=process.argv[2]
if(!/^\/private\/tmp\/cu-shift\.[a-zA-Z0-9]{8}$/.test(root))throw Error('bad folder')
const dir=join(root,'job','relay')
if(!existsSync(dir))mkdirSync(dir,{recursive:true,mode:0o700})
const sent=new Set()
function scan(){
  for(const f of readdirSync(dir).sort()){
    const m=/^req-(.+)\.json$/.exec(f)
    if(!m||sent.has(m[1])||existsSync(join(dir,'res-'+m[1]+'.json')))continue
    let r
    try{r=JSON.parse(readFileSync(join(dir,f),'utf8'))}catch{continue}
    if(!r.image?.startsWith(root+'/'))continue
    sent.add(m[1])
    const image=readFileSync(r.image).toString('base64')
    process.stdout.write(JSON.stringify({id:r.id,model:r.model,effort:r.effort,prompt:r.prompt,schema:r.schema,image})+'\n')
  }
}
createInterface({input:process.stdin}).on('line',line=>{
  let r;try{r=JSON.parse(line)}catch{return}
  if(typeof r.id!=='string'||!/^[a-z0-9-]+$/.test(r.id))return
  const out=join(dir,'res-'+r.id+'.json'),tmp=out+'.tmp'
  writeFileSync(tmp,JSON.stringify(r),{mode:0o600});renameSync(tmp,out)
}).on('close',()=>process.exit(0))
watch(dir,()=>scan())
setInterval(scan,500)
scan()
