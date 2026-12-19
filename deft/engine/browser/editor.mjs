import { describeRollHistory } from './roll-history.mjs'
import { describeRollReceipt } from './roll-receipt.mjs'
import { annotate } from './annotation.mjs'

const $ = id => document.getElementById(id)
const root = document.documentElement.dataset
const canvas = $('scene'), ctx = canvas.getContext('2d')
let split = 180, revision = 0, frame = 143, playing = false
let comparison, rollTarget
const generation=crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')
Object.assign(root,{generation,total:'360',locked:'false'})
// Synthetic footage. The two shots use distinct palettes and camera paths.
function shot(warm) {
  const c = document.createElement('canvas')
  c.width=1440; c.height=780
  const g=c.getContext('2d')
  const sky=g.createLinearGradient(0,0,0,550)
  const colors=warm ? ['#634979','#ef856d','#ffdb91'] : ['#2a5786','#78adc9','#ffe5c0']
  colors.forEach((v,i)=>sky.addColorStop(i/2,v))
  g.fillStyle=sky; g.fillRect(0,0,1440,780)
  const sx=warm?535:986, sy=warm?350:252
  const sun=g.createRadialGradient(sx,sy,64,sx,sy,340)
  sun.addColorStop(0,'#fff2ac70');sun.addColorStop(1,'#ffe5ad00')
  g.fillStyle=sun;g.fillRect(0,0,1440,600)
  g.fillStyle='#fff3c6';g.beginPath();g.arc(sx,sy,65,0,Math.PI*2);g.fill()
  let seed=warm?119:42
  const random=()=>((seed=seed*16807%2147483647)/2147483647)
  function ridge(y,amp,color) {
    const h=x=>y+amp*(Math.sin(x/185+seed%2)*.12+Math.sin(x/117+y)*.38+Math.cos(x/61)*.24+Math.sin(x/21)*.08+random()*.06)
    g.beginPath();g.moveTo(0,780)
    for(let i=0;i<=1440;i+=3) g.lineTo(i,h(i))
    g.lineTo(1440,780);g.fillStyle=color;g.fill()
  }
  ridge(359,137,warm?'#ba7064':'#7796aa')
  ridge(410,100,warm?'#864f5e':'#4e7291')
  ridge(467,85,warm?'#5e4056':'#304f6a')
  g.save();g.translate(0,1020);g.scale(1,-1);g.drawImage(c,0,240,1440,270,0,240,1440,270);g.restore()
  g.fillStyle=warm?'#c4755c44':'#23456044';g.fillRect(0,510,1440,270)
  for(let i=0;i<1300;i++){
    const x=random()*1440, y=510+random()*270
    g.fillStyle=Math.abs(x-sx)<(y-470)*.38?'#fff3bf66':'#fff5dc28'
    g.fillRect(x,y,random()*50,random()*2)
  }
  g.fillStyle=warm?'#251d34':'#0d273e'
  for (const side of [0,1]) {
    g.save();if(side){g.translate(1440,0);g.scale(-1,1)}
    for(let x=0;x<480;x+=3){
      const base=530+x*.60+28*Math.sin(x/80+side)
      const height=(55+random()*190)*(1-x/490)
      g.fillRect(x,base,5,260)
      for(let t=1;t<=5;t++){
        const w=height*(.02+t*.018), py=base-height*(1-t*.14)
        g.beginPath();g.moveTo(x,py-height*.22);g.lineTo(x-w,py+height*.31);g.lineTo(x+w,py+height*.31);g.fill()
      }
    }
    g.restore()
  }
  g.strokeStyle='#183146';g.lineWidth=3
  for(let i=0;i<6;i++){
    const x=620+i*33,y=214+Math.sin(i)*24
    g.beginPath();g.moveTo(x-12,y-3);g.quadraticCurveTo(x-6,y-5,x,y+4);g.quadraticCurveTo(x+5,y-3,x+12,y-5);g.stroke()
  }
  return c
}
const shots=[shot(false),shot(true)]
for(const [i,id] of ['one','two'].entries()) {
  const thumb=document.createElement('canvas');thumb.width=145;thumb.height=82
  thumb.getContext('2d').drawImage(shots[i],0,0,145,82)
  $(id).style.backgroundImage='url('+thumb.toDataURL()+')'
}
const wave=$('wave').getContext('2d')
wave.fillStyle='#71c4ad'
for(let i=0;i<1280;i+=3){
  const h=3+Math.abs(Math.sin(i/64)*Math.cos(i/33)*Math.sin(i*3))*36
  wave.fillRect(i,22-h/2,2,h)
}
for(let i=0;i<=12;i++){
  const tick=document.createElement('span');tick.textContent=String(i).padStart(2,'0')+'s';$('ruler').append(tick)
}
function paintFrame(context, index, cut=split) {
  context.drawImage(shots[Number(index>=cut)],Math.floor(index*.4),30,1280,720,0,0,1280,720)
}

// Draw the same instant on either side of a proposed change without scrubbing.
export function decisionFrames(next) {
  if(comparison || !Number.isInteger(next) || next<120 || next>240 || Math.abs(next-split)!==6)return null
  const index=Math.min(split,next)
  const pair=document.createElement('div')
  pair.id='decision-frames'
  for(const cut of [split,next]){
    const panel=document.createElement('figure')
    const label=document.createElement('figcaption')
    label.textContent=(cut===split?'Current':'Proposed')+' · Cut at '+cut
    const still=document.createElement('canvas')
    still.width=1280; still.height=720
    const shot=index>=cut?'Afterglow':'Ridge'
    still.setAttribute('aria-label',shot+' at frame '+index)
    paintFrame(still.getContext('2d'),index,cut)
    const caption=document.createElement('span')
    caption.textContent=shot+' · Frame '+index
    panel.append(label,still,caption)
    pair.append(panel)
  }
  return pair
}
// Render the current edit, without scrubbing the user's playhead.
export function exportFrame(index, expectedRevision) {
  if(revision!==expectedRevision || !Number.isInteger(index) || index<0 || index>=360)
    throw Error('Edit changed or invalid frame')
  const target=document.createElement('canvas')
  target.width=1280;target.height=720
  paintFrame(target.getContext('2d'),index)
  return target.toDataURL('image/jpeg',.95)
}
function timecode(index) {
  return '00:00:'+String(Math.floor(index/30)).padStart(2,'0')+':'+String(index%30).padStart(2,'0')
}
function render() {
  if(comparison) paintComparison()
  else paintFrame(ctx,frame)
  $('head').style.left=(frame/360*100)+'%'
  $('time').textContent=timecode(frame)
}

// A read-only view of two decoded source frames from the private Blender exam.
// This page never gets a filesystem path, Blender command or write permit.
export async function showRoll(before, frames, generation, original, after = before + 6) {
  if (revision || playing || comparison ||
      !Number.isInteger(before) || before < 120 || before > 240 ||
      !Number.isInteger(after) || after < 120 || after > 240 ||
      Math.abs(after - before) !== 6 ||
      !Number.isSafeInteger(generation) || generation < 1 ||
      !Array.isArray(frames) || frames.length !== 2) throw Error('Invalid review')
  const delta = after - before
  const history = describeRollHistory({ original, corrected: before, generation, before, after })
  if (original !== undefined && !history) throw Error('Invalid correction history')
  comparison = await Promise.all(frames.map(async data => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + data
    await image.decode()
    if (image.width!==640 || image.height!==360) throw Error('Unexpected source geometry')
    return image
  }))
  split=before
  frame=Math.min(before,after)
  rollTarget=after
  root.roll='true'
  root.rollDelta=String(delta)
  canvas.width=1520
  canvas.height=500
  canvas.style.aspectRatio='1520 / 500'
  canvas.setAttribute('aria-label','Current and proposed Blender frames')
  document.querySelector('header small').textContent='Blender preview · v'+generation
  document.querySelector('.monitor-title').firstElementChild.textContent='First affected frame'
  document.querySelector('.monitor-title').lastElementChild.textContent='640 × 360 sources · 30 fps'
  document.querySelector('.transport .actions').hidden=true
  if(history){
    const line=document.createElement('span')
    line.id='roll-history'
    line.setAttribute('role','status')
    line.setAttribute('aria-label',history.title)
    line.textContent=history.text
    $('roll-context').append(line)
  }
  $('ruler').onpointerdown=null
  for(const [i,id] of (delta<0 ? ['one','two'] : ['two','one']).entries()) $(id).style.backgroundImage='url('+comparison[i].src+')'
  update()
}

// The verified copy opens as a locked, read-only result in a fresh browser.
export async function showReceipt(receipt, frames) {
  const card=describeRollReceipt(receipt)
  if(!card)throw Error('Invalid roll receipt')
  await showRoll(receipt.before,frames,1,undefined,receipt.after)
  root.locked='true'
  root.receipt='true'
  split=receipt.after
  update()
  document.querySelector('header small').textContent='Blender · Verified copy'
  document.querySelector('header strong').textContent='Review'
  document.querySelector('.monitor-title span').textContent='First changed frame · '+frame
  for(const el of document.querySelectorAll('.tools button,#assistant-host button,#assistant-host select'))el.disabled=true
  $('trim').setAttribute('aria-disabled','true')
  $('roll-context').textContent='360 / 360 frames matched · Original preserved'
  $('hint').textContent='Read-only review of the reopened projects and checked export.'
  annotate($('trim'),card)
}

function paintComparison() {
  ctx.fillStyle='#15191f'
  ctx.fillRect(0,0,canvas.width,canvas.height)
  if(revision){
    $('roll-history')?.remove()
    ctx.fillStyle='#ffdf98'
    ctx.font='600 34px system-ui'
    ctx.fillText('Preview cancelled',60,210)
    ctx.fillStyle='#d2d9dd'
    ctx.font='26px system-ui'
    ctx.fillText('The cut changed. Blender will keep the original.',60,266)
    return
  }
  comparison.forEach((image,i)=>{
    const x=40+i*740
    ctx.fillStyle=i?'#abe9da':'#d2d9dd'
    ctx.font='600 24px system-ui'
    const label=root.receipt
      ? (i?'Saved copy  ·  Cut at '+split:'Before  ·  Cut at '+(split-Number(root.rollDelta)))
      : (i?'Proposed  ·  Cut at '+rollTarget:'Current  ·  Cut at '+split)
    ctx.fillText(label,x,52)
    ctx.drawImage(image,0,0,640,340,x,80,700,372)
  })
}
function update() {
  Object.assign(root,{split:String(split),revision:String(revision)})
  $('track').style.setProperty('--split',split/360*100+'%')
  $('one').dataset.end=String(split)
  $('two').dataset.start=String(split)
  $('trim').setAttribute('aria-valuenow',String(split))
  $('position').textContent='Cut at frame '+split
  $('earlier').disabled=split<126
  $('later').disabled=split>234
  render()
  document.dispatchEvent(new Event('cutchange'))
}
function edit(value) {
  if(root.locked!=='false') return
  const next=Math.max(120,Math.min(240,Math.round(value)))
  if(next===split)return
  split=next;revision++;update()
}

// Pin the practice copy before any preview. A matching clone is not the
// handle wired to this editor. Ordinary exams do not snapshot the waveform.
const studio = () => root.studio==='true' || (location.pathname==='/' && location.search==='?studio=1')
const practice = studio() ? {
  generation:root.generation,
  audio:wave.canvas.toDataURL(),
  nodes:Object.fromEntries(['studio','track','video','one','two','trim','audio','wave','position',
    'earlier','later','play','scene','head','time'].map(id=>[id,$(id)]))
} : null

function practiceMatches(cut, rev) {
  if(!studio() || document.documentElement.dataset!==root || document.visibilityState!=='visible' ||
     document.querySelector(':modal') || comparison || root.roll!==undefined || root.rollDelta!==undefined || root.receipt!==undefined ||
     root.locked!=='false' || root.generation!==practice.generation || root.total!=='360' ||
     split!==cut || revision!==rev || root.split!==String(cut) || root.revision!==String(rev)) return false
  for(const [id,node] of Object.entries(practice.nodes)){
    if(!node?.isConnected || $(id)!==node || document.querySelectorAll('#'+id).length!==1)return false
  }
  const {track,video,one,two,trim,audio,wave:bed,position,earlier,later}=practice.nodes
  if(practice.nodes.studio.hidden || !track.closest('main .timeline') ||
     video.parentElement!==track || audio.parentElement!==track || bed.parentElement!==audio ||
     one.parentElement!==video || two.parentElement!==video || trim.parentElement!==video ||
     video.querySelectorAll('.strip').length!==2 || !one.matches('.strip') || !two.matches('.strip') ||
     document.querySelectorAll('[role~="slider"],input[type="range"]').length!==1 ||
     trim.getAttribute('role')!=='slider' || trim.getAttribute('aria-label')!=='Edit point' ||
     trim.getAttribute('aria-valuemin')!=='120' || trim.getAttribute('aria-valuemax')!=='240' ||
     trim.getAttribute('aria-valuenow')!==String(cut) || trim.tabIndex!==0 || trim.disabled ||
     trim.matches(':active,[aria-labelledby],[aria-selected="false"],[data-selected="false"]') ||
     one.textContent.trim().replace(/\s+/g,' ')!=='01 Ridge' ||
     two.textContent.trim().replace(/\s+/g,' ')!=='02 Afterglow' ||
     (one.dataset.start??'0')!=='0' || one.dataset.end!==String(cut) ||
     two.dataset.start!==String(cut) || (two.dataset.end??'360')!=='360' ||
     position.textContent!=='Cut at frame '+cut || earlier.disabled!==(cut<126) || later.disabled!==(cut>234) ||
     track.style.getPropertyValue('--split')!==cut/360*100+'%')return false

  for(const node of [track,video,one,two,trim,audio,bed]){
    if(node.muted || node.closest('[hidden],[inert],[disabled],[muted],[data-muted]:not([data-muted="false"]),[aria-hidden="true"],'+
       '[aria-disabled="true"],[aria-invalid]:not([aria-invalid="false"]),[aria-readonly="true"],[data-locked="true"],'+
       '[data-protected],[data-cu-protected],[data-confidential],[data-cu-confidential]') ||
       !node.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false
  }
  const row=video.getBoundingClientRect(), left=one.getBoundingClientRect(), right=two.getBoundingClientRect()
  const handle=trim.getBoundingClientRect(), sound=bed.getBoundingClientRect()
  const x=handle.left+handle.width/2, y=handle.top+handle.height/2
  const edge=row.left+row.width*cut/360
  // Allow only subpixel layout rounding at the common seam.
  const same=(a,b)=>Math.abs(a-b)<0.05
  if(!(row.width>0 && row.height>0 && handle.width>0 && handle.height>0 && sound.height>0) ||
     !same(left.top,row.top) || !same(right.top,row.top) || !same(left.bottom,row.bottom) || !same(right.bottom,row.bottom) ||
     !same(left.left,row.left) || !same(left.right,edge) || !same(right.left,edge) ||
     !same(right.right,row.right) || !same(x,edge) || !same(y,row.top+row.height/2) ||
     !same(sound.left,row.left) || !same(sound.right,row.right) ||
     document.elementFromPoint(x,y)!==trim)return false
  try { return bed.toDataURL()===practice.audio } catch { return false }
}

let moving = false
export function movePracticeCut(request) {
  const {generation,revision:rev,before,after}=request ?? {}
  if(!practice || moving || generation!==practice.generation ||
     !Number.isSafeInteger(rev) || !Number.isSafeInteger(before) || !Number.isSafeInteger(after) ||
     before<120 || before>240 || after<120 || after>240 || Math.abs(after-before)!==6 ||
     !practiceMatches(before,rev))return false

  moving=true
  try {
    if(playing) {
      cancelAnimationFrame(tick)
      playing=false
      $('play').textContent='▶'
      $('play').setAttribute('aria-label','Play')
    }
    frame=Math.min(before,after)
    edit(after)
    return !playing && frame===Math.min(before,after) && practiceMatches(after,rev+1) &&
      $('time').textContent===timecode(frame) && Math.abs(parseFloat($('head').style.left)*3.6-frame)<0.001
  } finally {
    moving=false
  }
}

$('later').onclick=()=>edit(split+6)
$('earlier').onclick=()=>edit(split-6)
$('reset').onclick=()=>edit(180)
$('start').onclick=()=>{frame=0;render()}
$('cut').onclick=()=>{frame=split;render()}
let tick
$('play').onclick=()=>{
  playing=!playing
  $('play').textContent=playing?'Ⅱ':'▶'
  $('play').setAttribute('aria-label',playing?'Pause':'Play')
  if(!playing){cancelAnimationFrame(tick);return}
  const t=performance.now(),initial=frame
  const step=now=>{frame=(initial+Math.floor(Math.max(0,now-t)*.03))%360;render();tick=requestAnimationFrame(step)}
  tick=requestAnimationFrame(step)
}
function position(e) {
  const r=$('track').getBoundingClientRect()
  return Math.min(359,Math.max(0,Math.round(360*(e.clientX-r.left)/r.width)))
}
$('ruler').onpointerdown=e=>{frame=position(e);render()}
$('trim').onpointerdown=e=>{if(e.button===0)e.target.setPointerCapture(e.pointerId)}
$('trim').onpointermove=e=>{if(e.target.hasPointerCapture(e.pointerId))edit(position(e))}
$('trim').onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();edit(split+(e.key==='ArrowLeft'?-1:1))}}
update()
