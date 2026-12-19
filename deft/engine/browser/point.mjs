// A stroke refers to a control only if unambiguous. Never grants a click.
export function pickTarget(targets, points) {
  if (!Array.isArray(targets) || !Array.isArray(points) || !points.length || points.length>4096 ||
      Array.from(points).some(p => !Array.isArray(p) || p.length!==2 ||
        !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return null
  const [px,py]=points[0]
  const tap=points.every(([x,y])=>Math.hypot(x-px,y-py)<=5)
  if (!tap) {
    const [x,y]=points.at(-1)
    const radius=points.reduce((r,[a,b])=>Math.max(r,Math.hypot(px-a,py-b)),0)
    if (points.length<5 || Math.hypot(x-px,y-py)>Math.max(8,radius*.3))return null
    let twiceArea=0, length=0
    for (let i=0,j=points.length-1;i<points.length;j=i++) {
      const [a,b]=points[j], [u,v]=points[i]
      twiceArea+=a*v-b*u
      length+=Math.hypot(a-u,b-v)
    }
    // Reject backtracking and sawtooth strokes with little enclosed area.
    if(!Number.isFinite(length) || Math.abs(twiceArea)*2*Math.PI < .3*length**2)return null
  }
  const hits=[]
  for (const target of targets) {
    const box=target?.rect
    if (!Array.isArray(box)||box.length!==4||!Array.from(box).every(Number.isFinite)||box[2]<=0||box[3]<=0)return null
    const [x,y,w,h]=box
    if(tap){
      if(px>=x && px<x+w && py>=y && py<y+h)hits.push(target)
    }else{
      const cx=x+w/2,cy=y+h/2
      let inside=false
      for(let i=0,j=points.length-1;i<points.length;j=i++){
        const [ax,ay]=points[i], [bx,by]=points[j]
        if((ay>cy)!==(by>cy) && cx<(bx-ax)*(cy-ay)/(by-ay)+ax)inside=!inside
      }
      if(inside)hits.push(target)
    }
  }
  return hits.length===1?hits[0]:null
}
