import { annotate } from './annotation.mjs'
import { bindExplanationGesture } from './gesture.mjs'
import { capture, lookup } from './live-scene.mjs'
import { describeSelection } from './teach.mjs'
import { describeRollDecision } from './roll-decision.mjs'
import { decisionFrames } from './editor.mjs'
import { mountStudio } from './studio.mjs'

const $ = id => document.getElementById(id)
const data = document.documentElement.dataset
const host = $('assistant-host')
const hint = text => { $('hint').textContent = text }
let plan, last, cleanup, previousSplit, studio
const mode = document.createElement('select')
mode.id='mode'
mode.setAttribute('aria-label','Assistant mode')
for(const label of ['Explain','Guide','Plan','Review','Why']) mode.add(new Option(label))
host.append(mode)
const button = (id,label) => {
  const b=document.createElement('button')
  b.id=id;b.textContent=label;host.append(b);return b
}
const ask=button('ask','Show me')
const apply=button('apply','Apply +6')
apply.hidden=true

function clear(){
  studio?.dismiss()
  const old=cleanup
  cleanup=null; plan=null
  apply.hidden=true; $('preview').hidden=true
  delete $('preview').dataset.direction
  $('decision-frames')?.remove()
  if($('decision-request')){
    $('decision-request').remove()
    hint('Point to a control to inspect it.')
  }
  old?.()
}
function show(target,title,text,kind='explain'){
  cleanup=annotate(target,{title,text,kind,onDismiss:clear})
  hint(text)
}
function describe(el,question){
  const root=document.querySelector('main')
  const scene=capture(root,{generation:1,frame:+data.revision+1,surface:data.generation})
  const target=scene.controls.find(c=>lookup(c.id,root)===el)
  if(!target || target.surface!==scene.surface || data.locked!=='false') return null
  scene.timeline={split:+data.split,total:+data.total,fps:30,revision:+data.revision,previousSplit}
  return describeSelection(scene,target.id,question)
}
function explain(el){
  clear()
  const why=mode.value==='Why'
  const answer=describe(el,why?'why':'what is this')
  if(!answer){hint('No explanation available for this control.');return}
  const text=why || el===$('earlier') || el===$('later') ? answer.text : el.dataset.explain
  show(el,answer.title,text,answer.kind)
}
const binding=()=>[data.generation,data.revision,data.split,data.total,data.locked].join(':')

// A decision is a read-only suggestion. No executable plan is created here.
export function presentDecision(scene, decision){
  if(!scene || typeof scene!=='object' || Array.isArray(scene))return false
  const {generation,revision,cut,request}=scene
  if(data.roll || data.locked!=='false' || document.visibilityState!=='visible' ||
     generation!==data.generation || revision!==+data.revision || cut!==+data.split ||
     typeof request!=='string' || !request.trim() || request.length>240 ||
     /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(request))return false
  const answer=describeRollDecision({cut, fps:30, total:+data.total},decision)
  const target=$('trim')
  if(!answer || !describe(target,'what is this?') || target.getAttribute('aria-valuenow')!==String(cut))return false
  const direction=decision.action==='preview' ? (decision.next<cut?'earlier':'later') : null
  if(direction && !describe($(direction),'what are you about to do?'))return false
  const pair=direction && decisionFrames(decision.next)
  if(direction && !pair)return false
  clear()
  const brief=document.createElement('span')
  brief.id='decision-request'
  brief.textContent=request
  $('roll-context').append(brief)
  if(direction){
    $('scene').after(pair)
    $('preview').dataset.direction=direction
    $('preview').hidden=false
  }
  cleanup=annotate(target,{...answer,preferredSide:direction==='later'?'left':'right',onDismiss:clear})
  hint(direction?'The highlighted range shows the frames that would change. Escape dismisses the preview.':
    'The timeline is unchanged. Escape dismisses this message.')
  return true
}
const rollDirection = () => (data.roll && data.rollDelta === '-6' ? 'earlier' : 'later')
function preview(){
  if(data.roll && (+data.revision!==0 || !['-6','6'].includes(data.rollDelta)))return null
  const direction=rollDirection()
  const button=$(direction)
  const expectedLabel=direction==='earlier' ? 'Trim six frames earlier' : 'Trim six frames later'
  if(!button || button.disabled || button.getAttribute('aria-label')!==expectedLabel)return null
  const answer=describe(button,'what are you about to do?')
  if(answer?.kind!=='plan' || !describe($('trim'),'what is this?'))return null
  return {button,direction,answer,binding:binding()}
}
mode.onchange=clear
ask.onclick=()=>{
  clear()
  const direction=rollDirection()
  switch(mode.value){
    case 'Explain': explain($('trim'));break
    case 'Why': explain($(direction));break
    case 'Guide':
      if(direction==='earlier')
        show($('earlier'),'Move this cut earlier','Click −6 frames. Watch the boundary shift left while the audio stays in place.')
      else
        show($('later'),'Move this cut later','Click +6 frames. Watch the boundary shift right while the audio stays in place.')
      break
    case 'Plan': {
      const nextPlan=preview()
      if(!nextPlan){hint('Cannot verify this trim. Check the edit point and try again.');return}
      $('preview').dataset.direction=nextPlan.direction
      $('preview').hidden=false
      apply.hidden=Boolean(data.roll)
      plan=data.roll ? null : nextPlan
      const title=nextPlan.direction==='earlier' ? 'Shorten Ridge by 0.2 seconds' : 'Extend Ridge by 0.2 seconds'
      show($('trim'),title,nextPlan.answer.text,nextPlan.answer.kind)
      break
    }
    case 'Review':
      if(!last){hint('No changes yet.');return}
      const review=describe($('trim'),'what changed?')
      if(!review){hint('No verified edit history for this view.');return}
      show($('trim'),'Last edit',review.text,review.kind)
  }
}
apply.onclick=()=>{
  if(data.roll){clear();return}
  const live=preview()
  if(!plan||!live||plan.button!==live.button||plan.binding!==live.binding){
    clear();hint('The cut changed. Preview it again.');return
  }
  clear()
  live.button.click()
  mode.value='Review';ask.click()
}
let prior=Number(data.split)
document.addEventListener('cutchange',()=>{
  const changedPlan=Boolean(plan)
  clear()
  const split=Number(data.split)
  previousSplit=prior
  last='Cut moved from frame '+prior+' to '+split+'. The soundtrack and total duration are unchanged.'
  prior=split
  if(data.roll){
    last=null
    hint(data.revision==='0'?'Circle the selected cut to inspect it.':'Preview cancelled. No Blender edit was sent.')
  }else hint(changedPlan?'Your edit replaced the preview. Make a new plan to continue.':last)
})
bindExplanationGesture({
  binding, clear, explain, hint,
  targets: () => document.querySelectorAll('[data-explain]')
})
if(data.studio==='true' || (location.pathname==='/' && location.search==='?studio=1')){
  studio=mountStudio({presentDecision,clear,show})
}
data.ready='true'
