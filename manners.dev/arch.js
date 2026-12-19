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
function guideArch(ctx){
 const pts=archPoints(),palette=['#122642','#1c3d64','#29567d','#477fb2','#64a6df','#93caff','#bfe4ff','#ebf8ff']
 const lists=palette.map(()=>new Float32Array(pts.length/3)),lengths=new Uint32Array(8)
 return function paint(x0,y0,R,time,open,px=0,py=0,still=false){
   const t=still?0:time*.001
   const [c,s,pitch]=viewArch(t,px,py,0,still)
   lengths.fill(0)
   for(let i=0;i<pts.length;i+=6){
     const x=pts[i],y=pts[i+1],z=pts[i+2],Z=x*s+z*c,k=5.6/(5.75-Z)
     const id=clamp(Math.floor((pts[i+4]+.06*Math.sin(7*y+2*t+pts[i+5]))*8),0,7)
     const batch=lists[id],idx=lengths[id]
     batch[idx]=x0+R*(x*c-z*s)*k;batch[idx+1]=y0+R*(y+pitch*Z)*k
     lengths[id]+=2
   }
   for(let i=0;i<8;i++){
     const a=lists[i],size=R*(.0038+i*.00072)
     ctx.fillStyle=palette[i]
     for(let j=0;j<lengths[i];j+=2)ctx.fillRect(a[j],a[j+1],size,size)
   }
 }
}
