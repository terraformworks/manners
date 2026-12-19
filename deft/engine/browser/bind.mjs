// Scope deliberately limited to the synthetic editor's single action bar.
// Keep original DOM identity and geometry private, even across a matching re-render.
import {capture,lookup} from './live-scene.mjs'
import {resolveControl} from './layout.mjs'

const root = document.getElementById('assistant-host')
const pending = new Map()
// Test-only receipt source in the owned page. Its lifetime is the tab, not
// the controller connection. Losing the tab also loses this evidence.
const receipts = []
export function receiptLog() { return structuredClone(receipts) }
function frameState(){
  const d=document.documentElement.dataset
  return {generation:d.generation,revision:+d.revision,split:+d.split,total:+d.total}
}
function read() {
  const d = document.documentElement.dataset
  const meta = { frame:Number(d.revision)+1, generation:1, surface:d.generation }
  const scene = capture(root,meta)
  const id = resolveControl(scene,{...meta,role:'button',label:'Apply +6'})
  const node = id && lookup(id,root)
  const rect = scene.controls.find(c=>c.id===id)?.rect
  if(!node || !rect || !root.isConnected || d.locked!=='false' ||
      document.visibilityState!=='visible' || document.querySelector(':modal')) return null
  const [x,y,w,h] = rect
  if(document.elementFromPoint(x+w/2,y+h/2)!==node)return null
  return { node, rect, state: [d.generation,+d.revision,+d.split,+d.total] }
}

export function bind(expected) {
  pending.clear()
  const entry=read()
  if(!entry || entry.state.some((v,i)=>v!==[expected.generation,expected.revision,expected.split,expected.total][i]))return null
  const mark=crypto.randomUUID()
  pending.set(mark,entry)
  return mark
}

export function consume(request) {
  const {mark,attempt}=request ?? {}
  const prior=pending.get(mark)
  pending.delete(mark)
  const live=read()
  if(!attempt || !prior || !live || prior.node!==live.node ||
    prior.state.some((v,i)=>v!==live.state[i]) ||
    prior.rect.some((v,i)=>v!==live.rect[i]))return false
  const before=frameState()
  const witness=()=>receipts.push({
    cursor:receipts.length+1, effectId:attempt.effectId, key:attempt.key, digest:attempt.digest,
    operation:{app:'Cutroom',verb:'trim',effect:'edit-copy'}, surface:'rough-cut',
    before, after:frameState()
  })
  document.addEventListener('cutchange',witness)
  try { live.node.click() } finally { document.removeEventListener('cutchange',witness) }
  return Number(document.documentElement.dataset.revision)===prior.state[1]+1
}
