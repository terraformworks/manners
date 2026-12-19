import {join} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,writeFileSync} from 'node:fs'
const base=join(homedir(),'Library/Application Support/Terraform Works/Computer Use/current/src')
const {settings}=await import(join(base,'settings.ts'))
const {plannerSandbox,run}=await import(join(base,'process.ts'))
export async function choose(folder,image,prompt,signal) {
  const disabled='shell_tool unified_exec browser_use browser_use_external computer_use apps plugins hooks multi_agent_v2 multi_agent code_mode view_image apply_patch_freeform in_app_browser workspace_dependencies goals runtime_metrics'.split(' ')
  const output=join(folder,'choice.json'),schema=join(folder,'format.json')
  const properties={line:{type:'integer'},invoice:{type:'string'},amount:{type:'integer'}}
  writeFileSync(schema,JSON.stringify({type:'object',properties,required:Object.keys(properties),additionalProperties:false}),{flag:'wx'})
  const args=['-p',plannerSandbox,settings().codex,'-a','never',...disabled.flatMap(f=>['--disable',f]),'-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','mcp_servers={}','-c','forced_login_method="chatgpt"','exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','-m','gpt-6.2-sol','-c','model_reasoning_effort="high"','--json','--output-schema',schema,'--output-last-message',output,'--image',image,'-']
  const res=await run('/usr/bin/sandbox-exec',args,{cwd:folder,input:prompt,signal,timeout:18500})
  if(res.code)throw Error('Sol planner exit '+res.code+' '+(res.stderr.match(/(rate limit|quota|login|unrecognized|unsupported|unknown|available|authentication|usage limit)/i)?.[0]??'no prediction'))
  return JSON.parse(readFileSync(output,'utf8'))
}
