// CU lead, 16 Dec 2026. One sandboxed GPT-6.2 Sol High call with one image and a JSON schema.
// Same planner sandbox and disabled tools as the paired trials.
import {join} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
const base=join(homedir(),'Library/Application Support/Terraform Works/Computer Use/current/src')
const {settings}=await import(join(base,'settings.ts'))
const {plannerSandbox,run}=await import(join(base,'process.ts'))
let turns=0
export const MODEL='gpt-6.2-sol'
export async function ask(folder,image,prompt,schema,signal,timeout=60000) {
  if(!image.startsWith('/'))throw Error('image path must be absolute')
  const dir=join(folder,'call-'+(++turns));mkdirSync(dir,{mode:0o700})
  const disabled='shell_tool unified_exec browser_use browser_use_external computer_use apps plugins hooks multi_agent_v2 multi_agent code_mode view_image apply_patch_freeform in_app_browser workspace_dependencies goals runtime_metrics'.split(' ')
  const output=join(dir,'reply.json'),format=join(dir,'format.json')
  writeFileSync(format,JSON.stringify(schema),{flag:'wx'})
  writeFileSync(join(dir,'prompt.txt'),prompt,{flag:'wx'})
  const args=['-p',plannerSandbox,settings().codex,'-a','never',...disabled.flatMap(f=>['--disable',f]),'-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','mcp_servers={}','-c','forced_login_method="chatgpt"','exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','-m',MODEL,'-c','model_reasoning_effort="high"','--json','--output-schema',format,'--output-last-message',output,'--image',image,'-']
  const res=await run('/usr/bin/sandbox-exec',args,{cwd:dir,input:prompt,signal,timeout})
  if(res.code)throw Error('Sol exit '+res.code+' '+(res.stderr.match(/(rate limit|quota|login|unrecognized|unsupported|unknown|available|authentication|usage limit)/i)?.[0]??'no reply'))
  let usage
  for(const line of res.stdout.split('\n')){try{const e=JSON.parse(line);if(e?.usage)usage=e.usage;if(e?.msg?.info?.total_token_usage)usage=e.msg.info.total_token_usage}catch{}}
  return {reply:JSON.parse(readFileSync(output,'utf8')),usage:usage??null}
}
