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
