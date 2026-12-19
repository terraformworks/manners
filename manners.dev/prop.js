// A poster can appear on the main tour or in a series of independent chapters.
;(()=>{
const clamp=(v,l,h)=>Math.min(h,Math.max(l,v))
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
for(const poster of document.querySelectorAll('.poster')){
const prop=poster.querySelector('.prop')
let pointer,dx=0,dy=0,turn=0,x=0,y=0,angle=0,last=0,loop=0
function lift(){
 if(!loop&&!reduced.matches)loop=requestAnimationFrame(animate)
}
function animate(t){
 loop=0
 const dt=clamp(t-last,0,58)
 last=t
 const k=1-Math.exp(-dt/(pointer?25:115))
 x+=k*(dx-x);y+=k*(dy-y);angle+=(turn-angle)*k*.65
 prop.style.setProperty('--x',x+'px')
 prop.style.setProperty('--y',y+'px')
 prop.style.setProperty('--spin',angle+'deg')
 if(Math.abs(dx-x)+Math.abs(dy-y)+Math.abs(turn-angle)>.035)lift()
}
poster.onpointermove=e=>{
 if(pointer){
   dx=clamp(e.clientX-pointer.x,-innerWidth*.39,innerWidth*.39)
   dy=clamp(e.clientY-pointer.y,-innerHeight*.28,innerHeight*.28)
   turn=pointer.angle+dx*.37
 }else{
   dx=(e.clientX/innerWidth-.5)*28
   dy=(e.clientY/innerHeight-.5)*18
 }
 lift()
}
prop.onpointerdown=e=>{
 if(e.button!==0)return
 pointer={x:e.clientX-x,y:e.clientY-y,angle}
 prop.setPointerCapture(e.pointerId)
}
prop.onlostpointercapture=prop.onpointercancel=()=>{
 pointer=null;dx=dy=0;turn=Math.round(turn/360)*360;lift()
}
prop.onclick=e=>{
 if(reduced.matches)return
 turn+=360;lift()
 const box=prop.getBoundingClientRect()
 for(let i=0;i<9;i++){
   const el=document.createElement('i')
   el.className='confetti'
   el.appendChild(prop.firstElementChild.cloneNode())
   Object.assign(el.style,{left:box.left+box.width*.45+'px',top:box.top+box.height*.5+'px',width:Math.max(32,box.width*.24)+'px'})
   document.body.append(el)
   const a=i*2*Math.PI/9,d=(.36+Math.random()*.33)*box.width
   el.animate([0,.5,1].map(n=>({transform:'translate('+Math.cos(a)*d*n*1.4+'px,'+(Math.sin(a)*d*n*1.4-90*n)+'px) rotate('+n*190+'deg) scale('+Math.sin(n*Math.PI)+')'})),{duration:775+420*Math.random(),easing:'ease-out'}).onfinish=()=>el.remove()
 }
}

}
})()

// The support link works on first visit and keeps a reader's place on return.
;(()=>{
 const link=document.querySelector('.support-shortcut')
 const panel=document.querySelector('#support')
 if(!link||!panel)return
 let returnY=null
 const returningFromTool=location.hash==='#support'&&document.referrer.startsWith(location.origin+'/')&&new URL(document.referrer).pathname!=='/'
 const inside=()=>panel.getBoundingClientRect().top<=innerHeight*.45
 const setLabel=()=>{
    const here=inside()
    if(here===link.classList.contains('return'))return
    link.classList.toggle('return',here)
    link.querySelector('span').textContent=here?'Back':'Support'
    link.setAttribute('aria-label',here?'Back to the collection':'Support Manners')
    link.href=here?'#lineup':'/#support'
 }
 new IntersectionObserver(entries=>{
   if(entries[0].isIntersecting)panel.classList.add('in-view')
   setLabel()
 },{threshold:[0,.1,.55,1]}).observe(panel)
 addEventListener('scroll',setLabel,{passive:true})
 link.onclick=e=>{
   if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return
   e.preventDefault()
   if(!inside()){
     returnY=scrollY
     panel.scrollIntoView({behavior:'instant'})
     panel.classList.add('in-view')
     setLabel()
     return
   }
   if(returnY===null&&returningFromTool&&history.length>1){history.back();return}
   if(returnY!==null){
     window.scrollTo({top:returnY,behavior:'instant'})
     returnY=null
   }else{
     document.querySelector('#lineup').scrollIntoView({behavior:'instant'})
   }
   setLabel()
 }
})()
