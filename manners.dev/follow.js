const film=journey($('#unfold'))
const visuals=makeScenes()
const chapters=Array.from(document.querySelectorAll('.verse'))
const names=['Licit','Connect once','Find a tool','Control access','Activity and pause','Demo and website']
const finalStep=chapters.length-1
const runway=$('#tool-distance')
const sceneY=i=>travel+i*lastDistance
const paragraph=()=>clamp((scrollY-travel)/lastDistance,0,finalStep)
const take=$('#take')
const model={1:0,deny:0,off:0,changed:true},goal={1:0,deny:0,off:0}
let oldTime=0,intent=0,current=-1,place=0,prior=-1
const selectStep=i=>{
 if(i<0){jump(3);return}
 if(i>finalStep){enter('lineup');return}
 window.scrollTo({top:sceneY(i),behavior:behavior()})
}
const lines=chapters.map((chapter,i)=>{
 const el=document.createElement('button')
 el.setAttribute('aria-label',names[i])
 el.title=names[i]
 el.onclick=()=>selectStep(i)
 $('#steps').append(el)
 return el
})
$('#advance').onclick=()=>selectStep(Math.round(paragraph())+1)
$('#index').onclick=()=>enter('lineup',true)
const pressed=(btn,state)=>btn.setAttribute('aria-pressed',String(!!state))
function compareSetup(direct){
 goal[1]=Number(direct)
 pressed($('#wiring'),direct)
 $('#connection-head .last-word').textContent=direct?'again.':'once.'
 $('#connection-copy').textContent=direct?
   'Each new agent needs its own connection to every tool.':
   'Share one GitHub connection across all your team’s agents.'
 $('#wiring span').textContent=direct?'Bring back Licit':'See it without Licit'
 note(direct?392:523)
}
$('#wiring').onclick=()=>compareSetup(!goal[1])
function chooseClient(mcp){
 pressed($('#use-cli'),!mcp);pressed($('#use-mcp'),mcp)
 $('#lookup-command').textContent=mcp?'licit · search issues':'licit search issues'
 $('#lookup-help').textContent=mcp?'One MCP tool for all your connections.':'Search all your connections from the terminal.'
 note(mcp?586:440)
}
$('#use-cli').onclick=()=>chooseClient(false)
$('#use-mcp').onclick=()=>chooseClient(true)

let payroll=false,paused=false
const log=[]
function checkProject(choice,record=true){
 payroll=choice
 const denied=paused||payroll
 goal.deny=Number(denied)
 pressed($('#repo1'),!payroll);pressed($('#repo2'),payroll)
 $('#outcome').classList.toggle('denied',denied)
 $('#outcome').textContent=paused?'Blocked · This agent is paused.':payroll?'Blocked · Payroll is private.':'Allowed · Store is shared.'
 if(!record)return
 const entry=document.createElement('div')
 const bullet=document.createElement('span'),label=document.createElement('span'),status=document.createElement('b')
 bullet.className='event-dot'
 label.textContent='GitHub · Read issues'
 status.textContent=denied?'Blocked':'Allowed'
 entry.className=denied?'event denied':'event'
 entry.append(bullet,label,status)
 log.unshift(entry)
 if(log.length>2)log.pop()
 $('#history').replaceChildren(...log)
}
function toggleAgent(){
 paused=!paused
 goal.off=Number(paused)
 const button=$('#live-switch')
 button.setAttribute('aria-checked',String(!paused))
 $('#switch-status').textContent=paused?'Paused':'Active'
 $('#pause-text').textContent=paused?'Resume and retry':'Pause and retry'
 checkProject(payroll)
 note(paused?236:570)
}
$('#live-switch').onclick=$('#pause-text').onclick=toggleAgent
checkProject(false)
$('#repo1').onclick=()=>{checkProject(false);note(paused?247:660)}
$('#repo2').onclick=()=>{checkProject(true);note(247)}
function present(html){
 $('#take-text').innerHTML=html
 take.showModal();take.scrollTop=0
}
take.querySelector('button').onclick=()=>take.close()
take.addEventListener('click',e=>{if(e.target===take)take.close()})
$('#watch').onclick=()=>present('<small>LICIT</small><h2>Demo coming soon.</h2><p>While we finish the recording, try the same GitHub request from two different devices.</p><a class="try-link" href="https://licit.sh/#try">Try the interactive example ↗</a>')
function story(t,dt){
 const q=paragraph(),diff=q-place
 place=motion.matches?q:Math.abs(diff)>1.3?q:place+diff*(1-Math.exp(-dt*.024))
 if(Math.abs(place-q)<.0004)place=q
 const pos=motion.matches?Math.round(place):place,idx=Math.round(pos)
 model.changed=false
 for(const n of [1,'deny','off']){
  if(model[n]===goal[n])continue
  model[n]+=(goal[n]-model[n])*(motion.matches?1:1-Math.exp(-dt*.012))
  if(Math.abs(goal[n]-model[n])<.001)model[n]=goal[n]
  model.changed=true
 }
 if(idx!==current){
  current=idx
  chapters.forEach((el,j)=>{el.inert=j!==idx;el.classList.toggle('active',j===idx)})
  lines.forEach((el,j)=>el.setAttribute('aria-current',String(j===idx)))
  $('.thread').inert=idx===finalStep
  $('#advance').textContent=idx===0?'Scroll to explore ↓':'Keep scrolling ↓'
  if(idx>0)note([330,392,440,494,523,587,659,740,880][idx],.26)
 }
 if(pos!==prior){
  const reveal=ramp(pos,finalStep-.45,finalStep-.035)
  $('.thread').style.opacity=1-ramp(pos,finalStep-.88,finalStep-.55)
  $('.thread').style.visibility=pos>finalStep-.55?'hidden':'visible'
  $('#steps').style.setProperty('--flow',Math.min(100,pos/(finalStep-1)*100)+'%')
  chapters.forEach((el,i)=>{
    if(i===finalStep){
     el.style.visibility=reveal>0?'visible':'hidden'
     el.style.transform='translate3d(0,'+((1-reveal)*100)+'%,0)'
     return
    }
    const delta=i-pos,k=Math.abs(delta)
    const opacity=1-ramp(k,.16,.412)
    el.style.visibility=opacity>0?'visible':'hidden'
    if(opacity){
      const drift=motion.matches?0:Math.sign(delta)*Math.pow(k,1.6)*h*.49
      el.style.transform='translate3d(0,calc(-50% + '+drift+'px),0)'
      el.style.opacity=opacity
    }
  })
  prior=pos
 }
 visuals.render(pos,model,t)
 film.draw(pos,t,dt,model)
}
addEventListener('keydown',e=>{
 if(!ready||take.open||e.altKey||e.ctrlKey||e.metaKey||e.defaultPrevented||scrollY>sceneY(finalStep)+lastDistance*.25)return
 if(e.code==='Space'&&e.target.closest('button,a'))return
 if(!['ArrowUp','ArrowDown','PageUp','PageDown','ArrowLeft','ArrowRight'].includes(e.key)&&e.code!=='Space')return
 const direction=e.key.endsWith('Up')||e.key==='ArrowLeft'||e.shiftKey?-1:1
 e.preventDefault()
 if(scrollY<travel-2)jump(Math.round(scrollTarget())+direction)
 else selectStep(Math.round(paragraph())+direction)
})
function frame(ms){
 const dt=clamp(ms-oldTime,1,65);oldTime=ms
 if(!ready){requestAnimationFrame(frame);return}
 lastY=scrollY
 if(scrollY<$('#scroll').offsetHeight&&!take.open){
   cx+=(mx-cx)*(1-Math.exp(-dt*.009))
   cy+=(my-cy)*(1-Math.exp(-dt*.009))
   const target=scrollTarget()
   p=motion.matches?target:p+clamp((target-p)*(1-Math.exp(-dt*.015)),-dt*.0043,dt*.0043)
   if(Math.abs(p-target)<.0001)p=target
   sequence(ms*.001,dt)
   if(p>3.16)story(ms,dt)
 }
 requestAnimationFrame(frame)
}
// The embed may start in a zero-sized iframe. Don't consume the initial
// destination or calculate progress until both scroll tracks have a size.
let ready=false,lastDistance=0,lastY=0,pendingEntry=true
function restore(){
 if(!ready){pendingEntry=true;return}
 const hash=location.hash.slice(1)
 if(hash==='ending')window.scrollTo({top:sceneY(finalStep),behavior:'instant'})
 else if(hash==='connections'||(!hash&&embedded))window.scrollTo({top:sceneY(1),behavior:'instant'})
 else if(hash==='licit')window.scrollTo({top:travel,behavior:'instant'})
 else if(hash==='support')$('#support').scrollIntoView({behavior:'instant'})
 else if(hash==='opening'||hash==='scroll')jump(0,true)
 else if(hash==='lineup'||tools.some(t=>t[0].toLowerCase()===hash))enter(hash,true)
 pendingEntry=false
}
function refit(){
 const width=stage.clientWidth,height=stage.clientHeight
 const opening=$('#opening-distance').offsetHeight,nextDistance=height*.92
 if(width<2||height<2||!opening||!nextDistance){
   ready=false
   return
 }
 if(ready&&width===w&&height===h&&opening===travel&&nextDistance===lastDistance)return
 const previous=lastDistance?(lastY-travel)/lastDistance:null
 const span=finalStep+.23
 const oldEnd=travel+lastDistance*span
 runway.style.height=nextDistance*span+'px'
 const openingFraction=travel?lastY/travel:0
 layout();film.resize();prior=-1
 lastDistance=nextDistance
 ready=true
 if(pendingEntry)restore()
 else if(previous!==null&&previous>=0&&lastY<=oldEnd+1){
   window.scrollTo({top:sceneY(previous),behavior:'instant'})
 }else if(previous!==null&&lastY>oldEnd){
   window.scrollTo({top:travel+nextDistance*span+lastY-oldEnd,behavior:'instant'})
 }else if(previous!==null&&previous<0){
   window.scrollTo({top:travel*openingFraction,behavior:'instant'})
 }
 lastY=scrollY
 p=scrollTarget();place=paragraph()
 sequence(performance.now()/1000,16)
 if(p>3.16)story(performance.now(),16)
 stage.dataset.measured='true'
}
const sizing=new ResizeObserver(refit)
for(const el of [stage,$('#opening-distance')])sizing.observe(el)
addEventListener('resize',refit)
addEventListener('pageshow',refit)
motion.addEventListener('change',()=>{lastPose=-1;prior=-1;film.resize()})
addEventListener('hashchange',restore)
refit()
requestAnimationFrame(frame)
