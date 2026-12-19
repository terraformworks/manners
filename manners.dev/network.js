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
