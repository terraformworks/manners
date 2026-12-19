// Standalone Licit opening. Geometry follows the Manners v8 scroll sequence.
;(()=>{
'use strict'
const $=selector=>document.querySelector(selector)
const clamp=(v,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v))
const mix=(a,b,k)=>a+(b-a)*k
const ease=x=>x*x*(3-2*x)
const ramp=(x,a,b)=>ease(clamp((x-a)/(b-a)))
const stage=$('#night'), track=$('#top')
const reduced=matchMedia('(prefers-reduced-motion:reduce)')
let frozen=false
const motion={get matches(){return frozen||reduced.matches}}
let cx=0,cy=0,mx=0,my=0
// Cross sections of a continuous barrel arch. Identical coordinates in the
// opening, the routing view and the product guide.
function archPoints(){
 const {cos,sin,PI}=Math
 const xyz=[]
 let state=119734
 const random=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296)
 const add=(x,y,z,lum,kind=0)=>xyz.push(x,y,z,kind,lum+(random()-.5)*.125,random())
 const inner=.475,outer=.766,base=.943,spring=-.229,rise=base-spring,depth=.675
 function contour(r,z,n,level,offset=0){
   const arc=PI*r
   for(let j=0;j<n;j++){
     const t=(j+offset)/n*(rise*2+arc)
     let x,y,nx,ny
     if(t<rise){x=-r;y=base-t;nx=-1;ny=0}
     else if(t<rise+arc){
       const a=(t-rise)/r
       nx=-cos(a);ny=-sin(a);x=nx*r;y=spring+ny*r
     }else{x=r;y=spring+t-rise-arc;nx=1;ny=0}
     const top=Math.max(0,-ny),side=Math.max(0,-nx)
     add(x,y,z,level+.165*top+.112*side+.095*z+.055*cos(3.5*t))
   }
 }
 // An ice-white front edge and several dark flutes cut through the band.
 for(let j=0;j<=19;j++){
   const f=j/19
   const edge=j===0||j===19
   contour(inner+f*(outer-inner),depth*.5+.011*cos(f*6*PI),270,edge?.795:.455+.14*cos(f*6*PI))
 }
 // Alternating inner and outer returns make the opening legible in profile.
 for(let j=0;j<=21;j++){
   const f=j/21,z=-depth*.5+f*depth
   const edge=j%7===0
   contour(outer,z,229,edge?.54:.185+.18*f,.28)
   contour(inner,z,194,edge?.725:.27+.13*(1-f),.7)
 }
 for(let side of [-1,1]){
   for(let j=0;j<8;j++)for(let i=0;i<48;i++){
    const r=inner+(outer-inner)*j/7
    add(r*side,base,depth*(i/47-.5),.72)
   }
 }
 // Reflected dust on the threshold. Its perspective follows the arch.
 for(let i=0;i<1300;i++){
   const x=(random()-.5)*1.83,z=(random()-.38)*1.64
   add(x,base+.004+random()*.007,z,.13+.4*(1-Math.abs(x))*(1-Math.abs(z)),4)
 }
 return new Float32Array(xyz)
}
function viewArch(t,px,py,opening,still){
 const a=.43+(still?0:.11*Math.cos(t*.67)-.15*px)-opening*.37
 return [Math.cos(a),Math.sin(a),.104+(still?0:.038*Math.sin(t*.55)+.06*py)]
}
// These five bands have no canvas or stroke of their own. Every particle
// is borrowed from the arch, retaining the same ID, size and light palette.
function buildRoutes(pointCount){
 const count=5, samples=200, total=count*count*samples
 const routeIndex=new Int32Array(pointCount).fill(-1)
 for(let j=0;j<total;j++)routeIndex[Math.floor((j+.5)*pointCount/total)]=j
 const state={width:0,rowHeight:0,progress:0,weight:0,direct:0,radius:0,x:0,y:0,light:0}
 function prepare(halfWidth,halfHeight,dotRadius,time,weight,direct,still){
   state.width=halfWidth
   state.rowHeight=halfHeight/2
   state.progress=still?.327:(time*.00032+.137)%1
   state.weight=weight
   state.direct=direct
   state.radius=dotRadius
 }
 function sample(j,u,salt=.5){
   const from=j%count-2,to=Math.floor(j/count)%count-2
   const direct=state.direct
   const h=state.rowHeight
   // The two halves share a horizontal tangent at the exact centre of the opening.
   const v=2*u-1, r=Math.abs(v)
   const start=h*from,end=h*to
   const bend=r*r*(3-2*r)
   const common=bend*(v<0?start:end)
   const bypass=mix(start,end,u*u*(3-2*u))
   const y=mix(common,bypass,direct)
   // A fine twist around each strand. The radius closes at all three anchors.
   const width=r===1?0:Math.sin(r*Math.PI)*state.radius*(1-direct*.68)
   const theta=6.2831853*(salt+u*1.4+state.progress)
   // With the arch removed, each of the 25 paths carries its own pulse.
   const phase=(state.progress+direct*((j%25)*.157%1))%1
   const d=u-phase,light=Math.exp(-Math.abs(d)*(d<0?29:88))
   state.x=v*state.width+Math.cos(theta)*width*.23
   state.y=y+Math.sin(theta)*width*(.38+salt*.62)
   state.light=light
   return state
 }
 function locate(j,salt){
   const stream=Math.floor(j/25)
   // Four interleaved rows of the same square points per path.
   const offset=(Math.floor(j/5)%count+.5)/count
   const u=(stream+offset)/samples
   return sample(j,u,salt)
 }
 return {routeIndex,prepare,locate,sample,total,count}
}

function projectNetwork(diagram,routes){
 const ports=[...diagram.querySelectorAll('.terminal')],network=diagram.querySelector('.network')
 const hub=diagram.querySelector('.hub')
 let W,H,edgeX,edgeY,gap
 function measure(){
   W=network.clientWidth;H=network.clientHeight
   const style=getComputedStyle(network)
   edgeX=W*(.5-parseFloat(style.getPropertyValue('--port-x')))
   edgeY=H*(.5-parseFloat(style.getPropertyValue('--port-y')))
   const icon=ports[0].offsetWidth
   gap=icon*.5+Math.max(5,icon*.17)
 }
 let lastSpan=-1
 return function render(q,time,direct,deviceScale,still){
   if(q<.19||q>1.58)return 0
   const span=ramp(q,.29,.895)*(1-ramp(q,1.08,1.48))
   const scale=.36+.64*span
   if(!W||!H||W!==network.clientWidth||H!==network.clientHeight){measure();lastSpan=-1}
   if(lastSpan!==span){
     ports.forEach((el,i)=>{
       el.style.left=(.5*W+(i<5?-1:1)*edgeX*span)+'px'
       el.style.top=(.5*H+(i%5-2)*edgeY*span*.5)+'px'
       el.style.transform='scale('+scale+')'
       el.style.opacity=ramp(span,.24,.83)
     })
     lastSpan=span
   }
   hub.style.opacity=String((1-direct)*ramp(span,.72,1))
   const reach=Math.max(0,edgeX*span-gap*scale)
   const weight=ramp(span,.21,.97)
   routes.prepare(reach*deviceScale,edgeY*span*deviceScale,Math.max(1.6,Math.min(W,H)*.0056)*deviceScale,time,weight,direct,still)
   return weight
 }
}
// One set of point IDs survives the entire scroll. Door geometry is shared with the guide.
function journey(canvas){
 const g=canvas.getContext('2d'),{sin,cos,sqrt,PI,abs}=Math,TAU=2*PI
 const arch=archPoints(),N=arch.length/6
 let W,H,D,leftEdge,dirty=true,prev=-1,last=-1
 const lens=new Float32Array(N*4),key=new Float32Array(N*4),track=new Float32Array(N*4),word=new Float32Array(N*4)
 const palette=['#19324f','#295279','#3a70ac','#4c95da','#72b9ff','#a6dcff','#cde9ff','#f5fbff','#ca8837','#f6bd55','#ffdc84','#fff6c3','#a14334','#e25a3b','#ff8a6c','#ffd3b7']
 const bins=palette.map(()=>new Float32Array(N*2)),used=new Int32Array(bins.length)
 const knob=$('#live-switch'),inside=$('#lens-item'),hub=$('.hub')
 const frac=t=>t-Math.floor(t)
 function point(shape,i,x,y,z,shade){
   const k=i*4
   shape[k]=x;shape[k+1]=y;shape[k+2]=z;shape[k+3]=shade
 }
 function hoop(shape,i,x,y,a,b,R,r,k){
   const radius=R+r*cos(b)
   point(shape,i,x+radius*cos(a),y+radius*sin(a),r*sin(b),k+.16*sin(b))
 }
 function rod(shape,i,x,y,X,Y,t,b,r,k){
   const a=Math.atan2(Y-y,X-x)
   point(shape,i,mix(x,X,t)-sin(a)*cos(b)*r,mix(y,Y,t)+cos(a)*cos(b)*r,r*sin(b),k+.21*sin(b))
 }
 // The rim stays a rim, and the grip becomes the shaft of the key.
 const routes=buildRoutes(N)
 const network=projectNetwork($('#connections'),routes)
 const cols=32,rows=Math.ceil(N/cols)
 for(let i=0;i<N;i++){
  const u=Math.floor(i/cols)/rows,v=i%cols/cols,b=v*TAU
  if(u<.61){
    const a=u/.61*TAU
    hoop(lens,i,-.146,-.152,a,b,.575,.077,.61)
    hoop(key,i,-.372,.237,a,b,.296,.078,.65)
  }else if(u<.80){
    const t=(u-.61)/.19
    rod(lens,i,.257,.256,.783,.78,t,b,.108,.60)
    rod(key,i,-.117,.063,.572,-.408,t,b,.07,.63)
  }else if(u<.89){
    const t=(u-.8)/.09
    rod(lens,i,.258,.259,.416,.409,t,b,.131,.74)
    const shift=t>=.5?.20:0
    rod(key,i,.507-shift,-.358+shift*.68,.619-shift,-.186+shift*.68,frac(t*2),b,.057,.58)
  }else{
    const a=(u-.89)/.11*TAU
    hoop(lens,i,-.146,-.152,a,b,.474,.009,.41)
    hoop(key,i,0,0,a,b,.88,.011,.5)
  }
  // Traverse two straight runs and two semicircles at uniform speed.
  const R=.405,L=1.03
  // Map the entire eye of the key to the switch perimeter in winding order.
  // Use the long shaft as the horizontal filaments between its sides.
  const arc=u<.61?u/.61:(u-.89)/.11
  const travel=frac(arc+.25)*(2*L+TAU*R),d=R+.033*cos(b)
  let x,y,a
  if(travel<L){x=travel-L/2;y=-d}
  else if(travel<L+PI*R){a=(travel-L)/R-PI/2;x=L/2+d*cos(a);y=d*sin(a)}
  else if(travel<2*L+PI*R){x=L/2-(travel-L-PI*R);y=d}
  else{a=(travel-2*L-PI*R)/R+PI/2;x=-L/2+d*cos(a);y=d*sin(a)}
  const fill=u>=.61&&u<.89
  if(fill){
    x=frac((u-.61)/.28*3)*1.807-.903
    y=(v-.5)*.763
    if(abs(x)>.515)y*=sqrt(Math.max(0,1-((abs(x)-.515)/.39)**2))
  }
  point(track,i,x,y,.034*sin(b),fill?.205:.55+.29*sin(b))
 }
 function endWord(){
   const src=document.createElement('canvas');src.width=1100;src.height=430
   const ctx=src.getContext('2d',{willReadFrequently:true})
   ctx.font='670 500px DM, sans-serif';ctx.letterSpacing='-24px';ctx.textAlign='center'
   ctx.fillText('Licit',540,390,1040)
   const data=ctx.getImageData(0,0,1100,430).data,inside=[]
   for(let y=0;y<430;y+=2)for(let x=0;x<1100;x+=2)if(data[(y*1100+x)*4+3]>160)inside.push(x,y)
   const n=inside.length/2
   const byX=Array.from({length:n},(_,i)=>i).sort((a,b)=>inside[2*a]-inside[2*b])
   const fromX=Array.from({length:N},(_,i)=>i).sort((a,b)=>track[4*a]-track[4*b])
   for(let i=0;i<N;i++){
    const k=byX[Math.floor(n*i/N)]*2
    point(word,fromX[i],(inside[k]-562)/490,(inside[k+1]-210)/490,.02*sin(i),.61+.31*arch[i*6+5])
   }
   dirty=true
 }
 endWord()
 document.fonts.ready.then(endWord)
 function resize(){
   if(!canvas.clientWidth||!canvas.clientHeight)return
   D=Math.min(2,devicePixelRatio||1,2400/Math.max(1,canvas.clientWidth))
   W=canvas.width=Math.round(canvas.clientWidth*D);H=canvas.height=Math.round(canvas.clientHeight*D)
   leftEdge=parseFloat(getComputedStyle(document.querySelector('#watch')).paddingLeft)*D
   dirty=true
 }
 function draw(q,time,dt,model){
   if(!W||!H)return
   const still=motion.matches
   if(!dirty&&prev===q&&!model.changed&&(still||time-last<30))return
   prev=q;last=time;dirty=false
   const tiny=W/H<.9||W<=650*D&&W<H,short=H<570*D&&!tiny
   const t=still?0:time*.001
   const fold=ramp(q,.09,.93),zoom=ramp(q,1.09,1.93)
   const unlock=ramp(q,2.1,2.9),pause=ramp(q,3.09,3.92),finish=ramp(q,4.1,4.93)
   const gateway=fold*(1-zoom)
   const bypass=model[1]
   const routeWeight=network(q,time,bypass,D,still)
   const dim=1-bypass*gateway
   const focused=sin(PI*zoom),passage=focused**4,spinning=sin(PI*unlock),flying=sin(PI*pause),finale=sin(PI*finish)
   const hubRect=hub.getBoundingClientRect()
   const hubX=(hubRect.left+hubRect.width*.5)*D
   const hubY=(hubRect.top+hubRect.height*.5-canvas.getBoundingClientRect().top)*D
   const heroR=tiny?Math.min(W*.406,H*.156):Math.min(W*.247,H*.302)
   const wideR=tiny?Math.min(W*.442,H*.18):Math.min(W*(short?.214:.247),H*.37)
   const targetR=Math.min(W*.493,H*(tiny?.344:short?.287:.353))
   const actY=H*(tiny?(H/D<650?.264:.278):.499)
   const actX=W*(tiny?.5:short?.265:.288)
   let ox=mix(W*(tiny?.50:.714),hubX,fold),oy=mix(H*(tiny?.276:.50),hubY,fold)
   let radius=mix(heroR,Math.max(10*D,hubRect.width*D*.467),fold)
   ox=mix(ox,actX,zoom);oy=mix(oy,actY,zoom);radius=mix(radius,wideR,zoom)
   ox=mix(ox,W*(tiny?.5:.712),unlock);ox=mix(ox,actX,pause)
   oy+=H*(tiny?.03:.074)*(flying-spinning)
   ox=mix(ox,W*.5,passage);oy=mix(oy,H*.50,passage)
   ox=mix(ox,leftEdge+targetR*.854,finish);oy=mix(oy,H*(tiny?.255:short?.293:.264),finish)
   radius=mix(radius*(1+.21*spinning+.14*flying),targetR,finish)
   // The figures inside the lens and the handle of the switch are tangible HTML.
   if(q>1.49&&q<2.48){
     inside.style.left=(ox-.146*radius)/D+'px'
     inside.style.top=(oy-.152*radius)/D+'px'
     inside.style.fontSize=radius*.114/D+'px'
   }
   if(q>3.48&&q<4.55){
     knob.style.left=ox/D+'px';knob.style.top=oy/D+'px'
     knob.style.width=(radius*1.827)/D+'px';knob.style.height=radius*.81/D+'px'
   }
   g.clearRect(0,0,W,H)
   // Sweep from the opening to the opposite three-quarter view. The jambs
   // foreshorten while the routes form, preserving a visible aperture.
   const [initialC,initialS,pitch]=viewArch(t,cx,cy,zoom,still)
   const yaw=mix(Math.atan2(initialS,initialC),-1.02+(still?0:.05*sin(t*.61)+.072*cx),gateway)
   const c=cos(yaw),s=sin(yaw)
   const A=still?0:(.24*sin(t*.65)+.21*cx)*(1-pause)+.65*spinning-.58*flying
   const B=still?0:(.094*cos(t*.57)+.085*cy)*(1-pause)+.41*spinning+.25*finale
   const ca=cos(A),sa=sin(A),cb=cos(B),sb=sin(B)
   const twist=still?0:.045*sin(t*.9)*(1-pause)+.38*spinning+.37*flying+model.deny*.72*(1-pause)
   const cr=cos(twist),sr=sin(twist)
   const L=1-unlock,K=unlock-pause,P=pause-finish,F=finish
   const refuse=model.deny*K+model.off*P
   const portalRadius=Math.min(W,H)*.252
   used.fill(0)
   for(let i=0,j=0,k=0;i<N;i++,j+=4,k+=6){
     const salt=arch[k+5],kind=arch[k+3]
     let x=0,y=0,light=0,gold=0,hot=false
     if(zoom<1){
       const X=arch[k],Y=arch[k+1],z=arch[k+2]*(1-.52*gateway)
       const projected=X*c-z*s,Z=z*c+X*s,perspective=5.6/(5.75-Z)
       x=projected*perspective;y=(Y+pitch*Z)*perspective
       light=arch[k+4]+.06*sin(7*Y+2*t+salt)
     }
     if(zoom>0){
       const a=L*lens[j]+K*key[j]+P*track[j]+F*word[j]
       const b=L*lens[j+1]+K*key[j+1]+P*track[j+1]+F*word[j+1]
       const z=L*lens[j+2]+K*key[j+2]+P*track[j+2]+F*word[j+2]
       const X=a*cr-b*sr,Y=b*cr+a*sr
       const side=z*ca-X*sa,Z=Y*sb+side*cb,perspective=5.2/(5.2-Z)
       const x2=(X*ca+z*sa)*perspective,y2=(Y*cb-side*sb)*perspective
       const light2=L*lens[j+3]+K*key[j+3]+P*track[j+3]+F*word[j+3] + Z*.36 + (salt-.5)*.21
       x=mix(x,x2,zoom);y=mix(y,y2,zoom);light=mix(light,light2,zoom)
       if(i/N<.89)gold+=K
       hot=refuse>salt&&i/N<.89
     }
     let xx=ox+radius*x,yy=oy+radius*y
     if(passage>.0001){
       const d=(i%113)/113-.5,phi=(i/113|0)*TAU/127+d*1.23+zoom*2.82
       const r=portalRadius/Math.max(.07,1-d*1.48-(zoom-.5)*1.29)
       xx=mix(xx,ox+r*cos(phi),passage)
       yy=mix(yy,oy+r*sin(phi),passage)
       light+=.14*passage
     }
     if(spinning+flying+finale>.001){
        const bend=(spinning*.032+flying*.045+finale*.033)*radius
        xx+=bend*sin(TAU*salt+q*2.33)
        yy+=bend*cos(TAU*salt+q*2.33)+finale*sin(6*x+finish*TAU)*radius*.26
     }
     const route=routes.routeIndex[i]
     if(routeWeight>0&&route>=0){
       const m=routes.locate(route,salt)
       const shift=clamp(routeWeight+sin(routeWeight*PI)*(salt-.5)*.16)
       let lane=mix(.52,Math.min(1,light+.24),.6)+m.light*.44
       // The returning dots flow into the aperture on the way to the lens.
       xx=mix(xx,hubX+m.x,shift)
       yy=mix(yy,hubY+m.y,shift)
       light=mix(light,lane*(1-bypass*.53)+bypass*m.light*.56,shift)
     }else if(dim<1&&salt>dim)continue
     let group=clamp(Math.floor(light*8),0,7)
     if(hot||gold>salt)group=(hot?12:8)+clamp(Math.floor(light*4),0,3)
     const batch=bins[group],idx=used[group]
     batch[idx]=xx;batch[idx+1]=yy;used[group]+=2
   }
   const size=Math.min(D*3.62,Math.max(.7*D,radius*mix(.0064,.0077,zoom)+gateway*.31*D))
   for(let j=0;j<palette.length;j++){
     const a=bins[j],dot=size*(j>=8?1.12:.68+.097*j)
     g.globalAlpha=j<2?.56:1;g.fillStyle=palette[j]
     for(let l=0;l<used[j];l+=2)g.fillRect(a[l],a[l+1],dot,dot)
   }
   g.globalAlpha=1
 }
 return {resize,draw}
}
function makeScenes(){
 const diagram=$('#connections')
 const inside=$('#lens-item'),knob=$('#live-switch')
 inside.querySelector('.lens-icon').append($('.terminal.github svg').cloneNode(true))
 let prior=-1
 function render(q,model,ms){
   if(prior===q)return
   prior=q
   const entering=ramp(q,.24,.88),leaving=ramp(q,1.08,1.49)
   const opacity=entering*(1-leaving)
   diagram.style.visibility=opacity>0?'visible':'hidden'
   diagram.style.opacity=opacity
   const text=1-ramp(Math.abs(q-2),.1,.31)
   inside.style.opacity=text
   inside.style.visibility=text?'visible':'hidden'
   const power=1-ramp(Math.abs(q-4),.1,.35)
   knob.hidden=!power
   knob.style.opacity=power
   knob.inert=Math.abs(q-4)>.24
   knob.style.transform='translate(-50%,-50%) scale('+(.65+.35*power)+')'

 }
 return {render}
}
const film=journey($('#unfold'))
const visuals=makeScenes()
const chapters=Array.from(document.querySelectorAll('.verse'))
const names=['Licit','Connect once','Find a tool','Control access','Activity and pause','Try Licit and set up']
const finalStep=chapters.length-1
const travel=0
let h=0,lastDistance=1
const sceneY=i=>travel+i*lastDistance
const paragraph=()=>clamp((scrollY-travel)/lastDistance,0,finalStep)

const model={1:0,deny:0,off:0,changed:true},goal={1:0,deny:0,off:0}
let oldTime=0,current=-1,place=0,prior=-1
const selectStep=i=>{
 if(i<0)return
 if(i>finalStep){$('#try').scrollIntoView();return}
 window.scrollTo({top:sceneY(i),behavior:motion.matches?'instant':'smooth'})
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

const pressed=(btn,state)=>btn.setAttribute('aria-pressed',String(!!state))
function compareSetup(direct){
 goal[1]=Number(direct)
 pressed($('#wiring'),direct)
 $('#connection-head .last-word').textContent=direct?'again.':'once.'
 $('#connection-copy').textContent=direct?
   'Connecting each client separately can mean 25 tool connections for five agents.':
   'Share one GitHub connection across your team’s agents.'
 $('#wiring span').textContent=direct?'Bring back Licit':'See it without Licit'
}
$('#wiring').onclick=()=>compareSetup(!goal[1])
function chooseClient(mcp){
 pressed($('#use-cli'),!mcp);pressed($('#use-mcp'),mcp)
 $('#lookup-command').textContent=mcp?'licit · search issues':'licit search issues'
 $('#lookup-help').textContent=mcp?'One MCP tool for all your connections.':'Search all your connections from the terminal.'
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
 $('#sample-outcome').classList.toggle('denied',denied)
 $('#sample-outcome').textContent=paused?'Blocked · This agent is stopped.':payroll?'Blocked · Payroll is outside the grant.':'Allowed · Store is shared.'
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
 $('#sample-log').replaceChildren(...log)
}
function toggleAgent(){
 paused=!paused
 goal.off=Number(paused)
 const button=$('#live-switch')
 button.setAttribute('aria-checked',String(!paused))
 $('#switch-status').textContent=paused?'Stopped':'Active'
 $('#pause-text').textContent=paused?'Resume and retry':'Stop and retry'
 checkProject(payroll)
}
$('#live-switch').onclick=$('#pause-text').onclick=toggleAgent
checkProject(false)
$('#repo1').onclick=()=>{checkProject(false)}
$('#repo2').onclick=()=>{checkProject(true)}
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
 }
 if(pos!==prior){
  const reveal=ramp(pos,finalStep-.45,finalStep-.035)
  $('.thread').style.opacity=1-ramp(pos,finalStep-.88,finalStep-.55)
  $('.thread').style.visibility=pos>finalStep-.55?'hidden':'visible'
  $('#steps').style.setProperty('--flow',Math.min(100,pos/finalStep*100)+'%')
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
let visible=false,request=0
function schedule(){
 if(visible&&!request) request=requestAnimationFrame(frame)
}
function frame(t){
 request=0
 if(!visible||!h)return
 const dt=clamp(t-oldTime,1,65)
 oldTime=t
 cx+=(mx-cx)*(1-Math.exp(-dt*.009))
 cy+=(my-cy)*(1-Math.exp(-dt*.009))
 story(t,dt)
 if(!motion.matches)schedule()
}
function measure(){
 h=stage.clientHeight
 if(!h)return
 lastDistance=Math.max(1,(track.clientHeight-h)/(finalStep+.12))
 film.resize()
 place=paragraph()
 prior=-1
 schedule()
}
const button=$('#motion')
function updateMotion(){
 button.hidden=reduced.matches
 const title=frozen?'Play animation':'Pause animation'
 button.title=title
 button.setAttribute('aria-label',title)
 button.querySelector('path').setAttribute('d',frozen?'M9 6l9 6-9 6Z':'M8 5v14M16 5v14')
 measure()
}
button.addEventListener('click',()=>{frozen=!frozen;updateMotion()})
reduced.addEventListener('change',updateMotion)
stage.addEventListener('pointermove',event=>{
 mx=clamp(2*event.clientX/stage.clientWidth-1,-1,1)
 my=clamp(2*event.clientY/h-1,-1,1)
},{passive:true})
stage.addEventListener('pointerleave',()=>{mx=my=0})
stage.addEventListener('click',schedule)
addEventListener('scroll',schedule,{passive:true})
addEventListener('keydown',event=>{
 if(!visible||event.altKey||event.ctrlKey||event.metaKey||event.defaultPrevented||scrollY>sceneY(finalStep)+1)return
 if(event.target.closest('input,select,textarea,summary,dialog')||event.code==='Space'&&event.target.closest('button,a'))return
 if(!['ArrowUp','ArrowDown','PageUp','PageDown','ArrowLeft','ArrowRight'].includes(event.key)&&event.code!=='Space')return
 const direction=event.key.endsWith('Up')||event.key==='ArrowLeft'||event.shiftKey?-1:1
 event.preventDefault()
 selectStep(Math.round(paragraph())+direction)
})
new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;schedule()}).observe(stage)
new ResizeObserver(measure).observe(stage)
document.fonts.ready.then(measure)
updateMotion()
})()
