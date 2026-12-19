// Text can propose a change. Only a separate user action edits this in-memory timeline.
import { interpret } from './intent.mjs'
import { CutHistory } from './history.mjs'
import { movePracticeCut } from './editor.mjs'

export function mountStudio({presentDecision,clear,show}) {
  const $=id=>document.getElementById(id)
  const root=document.documentElement.dataset
  const panel=$('studio'), input=$('brief-input'), apply=$('brief-apply')
  const undo=$('brief-undo'), redo=$('brief-redo'), status=$('brief-status')
  const history=new CutHistory()
  const read=()=>({generation:root.generation, revision:+root.revision, before:+root.split})
  const same=(a,b)=>a && a.generation===b.generation && a.revision===b.revision && a.before===b.before
  const editable=()=>!root.roll && root.locked==='false' && !panel.hidden && document.visibilityState==='visible'
  let pending, anchor, moving=false

  function refresh(){
    const current=read()
    if(!same(anchor,current)) history.reset()
    anchor=current
    undo.disabled=history.peek('undo',current.before)===null
    redo.disabled=history.peek('redo',current.before)===null
  }
  function dismiss(){
    pending=null
    apply.hidden=true
    delete status.dataset.state
    status.textContent=''
  }
  function preview(){
    clear()
    if(!editable())return
    const request=input.value
    const delta=interpret(request)
    const live=read()
    const next=live.before+delta
    const valid=delta!==null && next>=120 && next<=240
    const decision=valid ? {action:'preview',next} : {action:'hold',next:null}
    if(!request.trim()){
      status.textContent='Type a request or pick an example.'
      input.focus()
      return
    }
    const shown=presentDecision({...live,cut:live.before,request},decision)
    if(!shown || !valid){
      status.dataset.state='error'
      status.textContent='No edit. Try six frames earlier or later.'
      return
    }
    const pair=$('decision-frames')
    if(!pair || !same(live,read()))return clear()
    pending={...live,after:next,request,pair}
    apply.textContent='Apply '+(delta>0?'+6':'−6')
    apply.hidden=false
    status.dataset.state='preview'
    status.textContent='Preview only · '+live.before+' → '+next
  }
  function change(kind){
    if(!editable() || moving)return
    const live=read(), {before}=live
    const fresh=kind==='apply'
    const after=fresh ? pending?.after : history.peek(kind,before)
    const valid=fresh ? same(pending,live) && pending.request===input.value &&
      pending.pair===$('decision-frames') && pending.pair.isConnected &&
      !$('preview').hidden && !apply.hidden && $('decision-request')?.textContent===input.value &&
      interpret(input.value)===after-before : same(anchor,live) && after!==null
    clear()
    if(!valid){
      refresh()
      status.textContent='The selection changed. Preview again.'
      return
    }
    moving=true
    let moved
    try { moved=movePracticeCut({...live,after}) }
    finally { moving=false }
    const now=read()
    if(!moved || now.generation!==live.generation || now.revision!==live.revision+1 || now.before!==after){
      refresh()
      status.textContent='Could not verify this edit. Check the cut.'
      return
    }
    if(fresh)history.record(before,after)
    else history.commit(kind,before,after)
    anchor=now
    refresh()
    const label={apply:'Applied',undo:'Undone',redo:'Redone'}[kind]
    status.dataset.state='applied'
    status.textContent=label+' · '+before+' → '+after
    show($('trim'),{apply:'Applied to practice copy',undo:'Edit undone',redo:'Edit restored'}[kind],
      'Cut moved from frame '+before+' to '+after+'. The soundtrack stays fixed.','review')
  }

  panel.hidden=false
  refresh()
  $('brief-preview').addEventListener('click',preview)
  for(const [button,kind] of [[apply,'apply'],[undo,'undo'],[redo,'redo']]){
    button.addEventListener('click',e=>{if(e.isTrusted)change(kind)})
  }
  input.addEventListener('input',clear)
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter' && !e.isComposing){e.preventDefault();preview()}
  })
  for(const button of panel.querySelectorAll('[data-brief]')){
    button.addEventListener('click',()=>{input.value=button.dataset.brief;preview()})
  }
  document.addEventListener('visibilitychange',clear)
  document.addEventListener('cutchange',()=>{
    if(root.roll)panel.hidden=true
    if(!moving)refresh()
  })
  return {dismiss}
}
