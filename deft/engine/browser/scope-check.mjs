// Invoked explicitly in the isolated browser exam. No application input.
import {capture,lookup} from './live-scene.mjs'

export function checkScope() {
  const wrapper=document.createElement('aside')
  wrapper.style.cssText='display:block;position:fixed;top:10px;left:20px;width:420px;height:auto;z-index:9000;background:white'
  const root=document.createElement('section')
  const add=(parent,tag,text)=>{
    const node=document.createElement(tag)
    node.textContent=text
    parent.append(node)
    return node
  }
  const sentinel='out-of-scope-'+crypto.randomUUID()
  const outside=add(wrapper,'span',sentinel)
  outside.id=crypto.randomUUID()
  wrapper.append(root)
  document.body.append(wrapper)
  try{
    const button=add(root,'button','')
    const meta={generation:1,frame:1,surface:'exercise'}
    const read=()=>capture(root,meta).controls
    const safe=()=>!JSON.stringify(read()).includes(sentinel)
    const facts={}
    const local=add(root,'span','Allowed action')
    local.id=crypto.randomUUID()
    button.setAttribute('aria-labelledby',local.id)
    const first=read()[0]
    facts.allowed=first.label==='Allowed action' && first.visible
    facts.stable=read()[0].id===first.id && lookup(first.id,root)===button
    button.setAttribute('aria-labelledby',outside.id)
    facts.externalReference=safe() && read()[0].label===''
    button.setAttribute('aria-labelledby',local.id+' '+outside.id)
    facts.partialReference=safe() && read()[0].label===''
    const hidden=add(root,'div','')
    hidden.hidden=true
    const child=add(hidden,'span',sentinel)
    child.id=crypto.randomUUID()
    button.setAttribute('aria-labelledby',child.id)
    facts.hiddenAncestor=safe()
    button.removeAttribute('aria-labelledby')
    add(button,'span',sentinel).setAttribute('data-protected','true')
    facts.protectedChild=safe()
    button.setAttribute('aria-label',sentinel)
    button.hidden=true
    facts.hiddenTarget=safe()
    button.hidden=false
    button.setAttribute('data-cu-protected','true')
    facts.protectedTarget=safe() && read()[0].protected
    button.removeAttribute('data-cu-protected')
    const input=add(root,'input','')
    input.type='range'
    input.id=crypto.randomUUID()
    add(wrapper,'label',sentinel).htmlFor=input.id
    button.removeAttribute('aria-label')
    facts.externalLabel=safe()
    const form=add(root,'form','')
    add(form,'input','').type='password'
    add(form,'button',sentinel)
    facts.passwordForm=safe() && read().length===2
    button.replaceWith(button.cloneNode(true))
    facts.replaced=lookup(first.id,root)===null && read()[0].id!==first.id
    return facts
  } finally {
    wrapper.remove()
  }
}
