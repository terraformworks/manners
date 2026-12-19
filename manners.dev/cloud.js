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
