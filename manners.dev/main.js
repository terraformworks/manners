// All choreography follows the browser's native scroll. Each integer is a resting pose.
const $ = s => document.querySelector(s)
const clamp = (x,l=0,h=1) => Math.min(h,Math.max(l,x))
const mix = (a,b,t) => a+(b-a)*t
const ease = t => t*t*(3-2*t)
const ramp = (x,a,b) => ease(clamp((x-a)/(b-a)))
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const stage=$('#stage'), night=$('#night'), host=$('#host'), down=$('#down')
const toolName=$('#toolName')
const degrees=(x,y,r,k=1)=>'translate3d('+x+'px,'+y+'px,0) rotate('+r+'deg) scale('+k+')'
const position=(o,x,y,r,k)=>o.style.transform=degrees(x,y,r,k)
const letterPaths={
  M:[106,'M0 200V0H43L53 98 63 0H106V200H76V78L64 200H42L30 78V200Z'],
  A:[86,'M0 200L17 0H69L86 200H51L49 164H36L34 200ZM37 132H48L42.5 42Z'],
  N:[82,'M0 200V0H34L52 102V0H82V200H49L30 99V200Z'],
  E:[67,'M0 0H67V34H35V79H63V111H35V166H67V200H0Z'],
  R:[82,'M0 200V0H42Q80 0 80 34V70Q80 93 62 98Q80 103 80 124V181Q80 193 82 200H47Q45 195 45 181V125Q45 114 38 114H35V200ZM35 83H39Q46 83 46 74V40Q46 31 39 31H35Z'],
  S:[80,'M0 125H34V160Q34 171 40 171T46 160V142C46 113 1 99 1 62V40Q1 -2 40 -2T79 40V69H46V39Q46 29 40 29T34 39V54C34 75 80 93 80 132V159Q80 202 40 202T0 160Z']
}
const blocks={
 A:'0111110/1100011/1100011/1100011/1111111/1100011/1100011/1100011/1100011',
 G:'0111110/1100011/1100011/1100000/1101111/1100011/1100011/1100011/0111110',
 E:'111111/110000/110000/110000/111110/110000/110000/110000/111111',
 N:'1100011/1110011/1110011/1111011/1101111/1100111/1100111/1100011/1100011',
 T:'111111/111111/001100/001100/001100/001100/001100/001100/001100'
}
function lettering(label,el,pixel=false){
 let x=0, markup=''
 for(const char of label){
   let width,path
   if(pixel){
     const rows=blocks[char].split('/')
     path='';width=rows[0].length
     rows.forEach((row,j)=>[...row].forEach((bit,i)=>{if(+bit)path+='M'+i+' '+j+'h1.01v1.01h-1.01Z'}))
   } else [width,path]=letterPaths[char]
   markup+='<g transform="translate('+x+',0)"><path fill-rule="'+(pixel?'nonzero':'evenodd')+'" d="'+path+'"/></g>'
   x+=width+(pixel?.65:4)
 }
 el.innerHTML='<svg viewBox="0 0 '+(x-(pixel?.65:4))+' '+(pixel?9:200)+'" preserveAspectRatio="none">'+markup+'</svg>'
 return [...el.querySelectorAll('path')]
}
const mLetters=lettering('MANNERS',$('#manners'))
const aLetters=lettering('AGENT',$('#agent'),true)
const words=[$('#manners'),$('#maketh'),$('#agent')]
let w,h,unit,travel,portrait,wordSizes,skull,hoverHat=false
let p=0,mx=0,my=0,cx=0,cy=0,tipping=-1e6,held=null,dX=0,dY=0
const pose=(a,b,t)=>a.map((v,i)=>mix(v,b[i],t))
// Only the opening and the first Manner share a pinned viewport.
const behavior=()=>motion.matches?'instant':'smooth'
const enter=(id,instant=false)=>{
 const item=document.getElementById(id)
 if(!item)return
 item.scrollIntoView({behavior:instant?'instant':behavior(),block:id==='lineup'?'start':'center'})
 item.focus({preventScroll:true})
}
function layout(){
 lastPose=-1
 w=stage.clientWidth;h=stage.clientHeight;unit=Math.min(w,1.65*h)
 travel=$('#opening-distance').offsetHeight
 portrait=w/h<.89;wordSizes=words.map(el=>[el.offsetWidth,el.offsetHeight]);skull=host.offsetWidth

}
function aim(e){if(!w||!h)return;mx=e.clientX/w*2-1;my=e.clientY/h*2-1}
addEventListener('pointermove',aim,{passive:true})
document.documentElement.addEventListener('pointerleave',()=>{mx=0;my=0})
const scrollTarget=()=>4*clamp(scrollY/travel)
const jump=(i,instant=false)=>window.scrollTo({top:travel*clamp(i,0,4)/4,behavior:motion.matches||instant?'instant':'smooth'})
const markers=['Manners','Maketh','Agent','Full title'].map((name,i)=>{
 const el=document.createElement('button');el.ariaLabel=name;el.onclick=()=>jump(i)
 $('#marks').append(el);return el
})
$('#home').onclick=()=>jump(0)
down.onclick=()=>jump(Math.min(4,Math.floor(scrollTarget()+.28)+1))
let audio=null,play=false
function note(f=480,length=.28,delay=0,level=.055){
 if(!play||!audio)return
 const o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime+delay
 o.type='sine';o.frequency.setValueAtTime(f*1.015,t);o.frequency.exponentialRampToValueAtTime(f,t+.08)
 g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(level,t+.015);g.gain.exponentialRampToValueAtTime(.0001,t+length)
 o.connect(g).connect(audio.destination);o.start(t);o.stop(t+length+.01)
}
$('#sound').onclick=()=>{
 audio??=new AudioContext();audio.resume();play=!play
 $('#sound').setAttribute('aria-pressed',String(play));$('#mute').textContent=play?'Sound on':'Sound off'
 note(659);note(988,.36,.06)
}
function tip(){
 tipping=performance.now();note(392);note(784,.4,.07)
 if(motion.matches){host.animate([{scale:.9},{scale:1}],{duration:120});return}
 const box=host.getBoundingClientRect()
 for(let i=0;i<14;i++){
   const bit=document.createElement('i'),a=Math.PI*2*(i+Math.random()*.5)/14,d=box.width*(.65+Math.random()*.47)
   Object.assign(bit.style,{width:(.035+.07*Math.random())*box.width+'px',left:box.left+box.width*.5+'px',top:box.top+box.height*.44+'px',color:['#ffef57','#fffdf1','#ff6857'][i%3]})
   $('#pops').append(bit)
   bit.animate([0,.42,1].map((v,j)=>({opacity:j===2?0:1,transform:degrees(d*Math.cos(a)*(.35+v),d*(Math.sin(a)*(.35+v)+v*v*.34),v*205,j===1?1.24:.06)})),{duration:600+Math.random()*440,easing:'cubic-bezier(.2,.65,.4,1)'}).onfinish=()=>bit.remove()
 }
}
host.onpointerenter=()=>{hoverHat=true}
host.onpointerleave=()=>{hoverHat=false}
host.onpointerdown=e=>{held={x:e.clientX,y:e.clientY};host.setPointerCapture(e.pointerId)}
host.onpointermove=e=>{if(held){dX=e.clientX-held.x;dY=e.clientY-held.y}}
host.onlostpointercapture=host.onpointercancel=()=>{held=null}
host.onclick=tip
const items=[]
// Each object opens the related tool from the collection.
const mapToTool=[,,0,3,6,1,5,2,2,7,8,11]
const hint=$('#hint')
function openTool(i){
 if(i>0){enter(tools[i][0].toLowerCase());return}
 window.scrollTo({top:travel,behavior:'instant'})
 p=4;sequence(performance.now()/1000,16)
 toolName.focus({preventScroll:true})
}
function moveHint(e){
 hint.style.left=clamp(e.clientX+18,10,w-hint.offsetWidth-14)+'px'
 hint.style.top=clamp(e.clientY-45,12,h-52)+'px'
}
function hideHint(){hint.hidden=true}
hideHint()
// For each pose [x, y, width, angle] in fractions of the viewport, then degrees.
function cut(id,layer,frames,z=1){
 const wrap=document.createElement('button'),img=document.createElement('i')
 const target=mapToTool[id]
 wrap.type='button';wrap.tabIndex=-1;wrap.setAttribute('aria-label','Explore '+tools[target][0])
 wrap.onclick=()=>{hideHint();openTool(target)}
 wrap.onpointerenter=e=>{
   if(e.pointerType==='touch')return
   hint.hidden=false;hint.textContent=tools[target][0]+' ↗';moveHint(e)
   note(300+id*22,.11,0,.018)
 }
 wrap.onpointermove=moveHint
 wrap.onpointerleave=hideHint
 wrap.className='cut';img.className='sprite'
 img.style.backgroundImage=id<6?'var(--suit)':'var(--curios)'
 img.style.backgroundPosition=(id%2)*100+'% '+Math.floor(id%6/2)*50+'%'
 img.style.animationDelay=-items.length*.87+'s'
 if(id===4)img.style.clipPath='inset(0 6% 0 0)'
 if(id===2||id===3||id===8)img.style.clipPath='inset(0 0 4% 0)'
 wrap.append(img);$(layer?'#front':'#behind').append(wrap)
 items.push({wrap,img,frames,z,id})
}
// The key turns, the hand reaches, the clock and flower leave trailing copies on the way through.
for(let i=2;i>=0;i--){
 cut(4,0,[[.13-.035*i,.293+.032*i,.16,-25+i*6],[-.35,-.4,.2,-200],[.03,.65,.24,18]],.5)
 cut(6,1,[[.88+.022*i,.805+.052*i,.227,28+i*6],[1.35,1.4,.4,155],[.95,.74,.25,90]],1)
}
cut(8,1,[[.115,.81,.32,-10],[-.4,.36,.4,-33],[.075,.91,.34,-8]],1.4)
cut(2,1,[[.634,.156,.18,-105],[.73,.84,.15,133],[.383,.055,.139,236]],.9)
cut(7,1,[[.32,.77,.093,23],[.14,.243,.112,-17],[.765,.255,.09,22]],1.45)
cut(7,1,[[.89,.31,.07,-24],[.207,.195,.044,25],[.221,.445,.058,-25]],1)
cut(9,0,[[1.3,.54,.23,21],[.358,.09,.228,-11],[.095,.2,.32,28]],.8)
cut(5,1,[[-.28,.67,.3,-20],[.12,.79,.24,-12],[.79,.92,.235,21]],1.05)
cut(11,1,[[.65,-.38,.19,-80],[.892,.294,.16,55],[.206,.72,.124,114]],1.3)
cut(10,1,[[1.4,.3,.1,-64],[.81,.68,.165,-19],[.65,.11,.142,-7]],.8)
cut(3,1,[[.5,1.4,.26,40],[.465,.662,.196,11],[.89,.445,.23,-9]],1.15)
cut(6,0,[[-.36,-.3,.22,124],[.3,-.4,.29,22],[.237,.055,.164,-65]],.8)
cut(6,0,[[1.4,.68,.2,-32],[1.2,.8,.34,10],[.69,.995,.19,50]],.65)
cut(11,0,[[1.4,.68,.4,12],[1.4,.8,.5,90],[.98,.11,.32,143]],1.15)
cut(10,0,[[-.4,.68,.2,10],[-.38,.1,.2,14],[.332,.898,.137,20]],1.08)
// A cascade of daisies stitches the first two poses together.
const cascade=Array.from({length:5},(_,i)=>{
 const el=document.createElement('i')
 el.className='sprite bloom'
 el.style.backgroundImage='var(--curios)'
 el.style.width='min(60vw,75svh)'
 $('#front').append(el)
 return el
})
const sky=$('.sky'),wash=$('.wash'),foot=$('#first-foot'),front=$('#front'),back=$('#behind'),pops=$('#pops')
const eyes=[...document.querySelectorAll('.eye i')],hat=$('#hat'),bow=$('#bow')
let lastBeat=-1,exploring=false,lastPose=-1
function sequence(t,dt){
 const fixed=motion.matches,v=fixed?Math.round(p):p
 if((fixed||v===4)&&lastPose===v&&!held&&!dX&&!dY)return
 lastPose=v
 const a=ramp(v,.12,.83),b=ramp(v,1.17,1.84),c=ramp(v,2.15,2.91),d=ramp(v,3.17,3.97)
 const beat=d>.83?4:c>.5?3:b>.5?2:a>.5?1:0
 const settled=Math.abs(v-Math.round(v))<.16||v>=3.78
 const live=settled&&beat>0&&beat!==4
 stage.classList.toggle('live',live)
 if(!live)hideHint()
 stage.classList.toggle('passing',!settled)
 if(lastBeat!==beat){
   stage.dataset.beat=beat
   $('#ringLabel').textContent=beat===3?'MEET THE TOOLS ✳ MEET THE TOOLS ✳ ':'SCROLL TO EXPLORE ✳ SCROLL TO EXPLORE ✳ '
   markers.forEach((o,j)=>o.setAttribute('aria-current',String(j===beat)))
   if(lastBeat!==-1){note([330,440,554,659,330][beat]);note([494,660,831,988,494][beat],.41,.08,.032)}
   lastBeat=beat
 }
 const inNight=d>.86
 if(exploring!==inNight){
   exploring=inNight;night.inert=!inNight;foot.inert=inNight
   if(inNight&&document.activeElement===down)$('#toolName').focus({preventScroll:true})
 }
 const hActive=v<.45||v>2.72&&v<3.33
 if(host.disabled===hActive)host.disabled=!hActive
 host.style.pointerEvents=hActive?'auto':'none'
 night.style.visibility=d>0?'visible':'hidden'
 night.style.clipPath=d===1?'none':'circle('+(Math.hypot(w,h)*.51*d)+'px at 50% 50%)'
 night.style.setProperty('--enter',ramp(d,.36,.98))
 foot.style.visibility=d>.45?'hidden':'visible'
 if(d===1)return
 foot.style.opacity=1-ramp(v,3.15,3.49)
 const panX=fixed?0:cx,panY=fixed?0:cy
 position(sky,-panX*w*.012+Math.sin(t*.085)*w*.01*(fixed?0:1),-panY*h*.014,0,1+.17*a)
 wash.style.background=b>.001?'rgb('+[255,Math.round(235-162*b+171*c),Math.round(81-27*b+178*c)].join(',')+')':'#ffeb51'
 wash.style.clipPath=a===1?'none':'ellipse(125% '+(a*138)+'% at 50% 119%)'
 wash.style.opacity=ramp(v,.09,.25)
 const [homeW,homeH]=wordSizes[0]
 const sW=portrait?.68:.42,iw=Math.min(w*sW,h*.77)
 const size=Math.min(iw*.365,h*(portrait?.149:.162))
 const drop=portrait?-.085:-.035
 let y0=(drop*(1-a)-a*.87+c*.87)*h-c*(size*1.25)
 let y1=((1-a)*.84-b*.87+c*.87)*h+size*.015*c
 let y2=(1-b)*.83*h+size*1.18*c
 const move=(i,el,y,sx,sy,rot)=>{
   el.style.transform='translate3d('+((c?panX:0)*-5)+'px,'+y+'px,0) rotate('+rot+'deg) scale('+sx+','+sy+')'
 }
 const zoom=1-d*.86
 const poses=[
   [homeW,homeH,iw,size,.98],
   [...wordSizes[1],iw*1.08,size*1.14,1.02],
   [...wordSizes[2],iw,size*.835,1]
 ]
 words.forEach((el,i)=>{
   const [ow,oh,tw,th]=poses[i]
   const s=i===0?1-a*.5:i===1?.52+.48*a-.52*b:.6+.4*b
   move(i,el,[y0,y1,y2][i]*zoom,mix(s,tw/ow,c)*zoom,mix(s,th/oh,c)*zoom,[-10*a,10*(1-a)-12*b,7*(1-b)][i]*(1-c)+[0,-3.5,0][i]*c)
   el.style.color=i===1||c>.57?'var(--ink)':'var(--milk)'
 })
 const renderLetters=(letters,phase,dir)=>letters.forEach((el,i)=>{
   const k=i/(letters.length-1)-.5
   el.style.transform='translateY('+(Math.sin(phase*Math.PI)*k*85*dir)+'%)'
 })
 renderLetters(mLetters,a,1);renderLetters(aLetters,b,-1)
 const small=portrait?1.33:1
 for(let i=0;i<items.length;i++){
   const {wrap,frames,z,id}=items[i]
   const first=frames[0]
   const launch=ramp(v,.13+i%4*.04,.88+i%3*.044)
   let point=pose([.5+(first[0]-.5)*2.2,.5+(first[1]-.5)*2.4,first[2]*.5,first[3]-78*z],first,launch)
   point=pose(point,frames[1],ramp(v,1.1+.03*(i%4),1.87+i%2*.05))
   point=pose(point,frames[2],ramp(v,2.12+.03*(i%4),2.89+i%2*.06))
   let [x,y,r,angle]=point
   if(portrait){x=.5+(x-.5)*(1+c*.18);y=.5+(y-.5)*(.91-c*.25)}
   if(id===3){
      const swell=Math.sin(b*Math.PI)**3
      x=mix(x,.47,swell); y=mix(y,.48,swell); r+=swell*.17;angle-=swell*54
   }
   // The small editions of the same print fly in and merge at the corners.
   if(i<4)r*=1-c
   if(portrait&&id===2)x+=.058*c
   if(portrait&&id===3)x+=.035*c
   if(portrait&&id===11&&i===11)x-=.04*c
   const exit=d*(1.7+z)
   const dx=(x-.5)*w*(1+exit)+panX*unit*.023*z,dy=(y-.5)*h*(1+exit)+panY*unit*.025*z
   wrap.style.width=unit*r*small+'px'
   position(wrap,dx,dy,angle+panX*5*z+exit*25,1+exit)
 }
 cascade.forEach((el,i)=>{
   const f=clamp((v-.19-.041*i)/.455)
   el.style.visibility=f>0&&f<1?'visible':'hidden'
   if(f>0&&f<1)position(el,(f-.5)*w*1.5,Math.sin((f-.5)*Math.PI)*h*.36,90*f+20*i,Math.sin(f*Math.PI)**2*(1-.092*i))
 })
 const time=performance.now()-tipping,tipAngle=clamp(time/880)
 const tipUp=fixed?0:Math.sin(tipAngle*Math.PI)**2
 intent+=((hoverHat&&!fixed?.22:0)-intent)*(1-Math.exp(-dt*.012))
 const lift=Math.min(1.12,tipUp+intent)
 if(!held){
   dX*=Math.exp(-dt*.011);dY*=Math.exp(-dt*.011)
   if(Math.abs(dX)+Math.abs(dY)<.1)dX=dY=0
 }

 const sh=ramp(v,.05,.74)
 const dropY=portrait?.122:.086
 const px=mix(sh*w*.68,(portrait?-.31:-.309)*w,c),py=mix((dropY-sh*.92)*h,portrait?-.279*h:-.235*h,c)
 position(host,px+panX*unit*.018+dX,py+panY*unit*.013+dY,-8+panX*5+sh*42-c*52+clamp(dX*.06,-24,24),1-sh*.38+c*(portrait?-.05:.095))
 position(hat,-skull*lift*.11,skull*(-.4*lift+.025*panY),-3-16*lift+panX*3)
 position(bow,skull*panX*.018,skull*(.05*tipUp+.006*panY),13+panX*5)
 const lookX=clamp((panX*w*.5-px-dX)/skull,-1,1),lookY=clamp((panY*h*.5-py-dY)/skull,-.16,.95)
 eyes.forEach(o=>position(o,lookX*skull*.043,lookY*skull*.045,0))
}
