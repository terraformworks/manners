import { pickTarget } from './point.mjs'

// The gesture can request an explanation only. Consume the native click even
// when the gesture is cancelled or the view changes before release.
export function bindExplanationGesture({ binding, targets, clear, explain, hint }) {
  const ink = document.createElement('canvas')
  ink.id = 'ink'
  ink.setAttribute('aria-hidden', 'true')
  document.body.append(ink)
  const pen = ink.getContext('2d')
  // A mouse and a touch contact can both be primary. A second device must
  // never release the other device's click guard.
  const pointer = event => event.pointerType + ':' + event.pointerId
  const suppress = new Map()
  const held = () => Array.from(suppress.values()).some(contact => contact.down)
  let stroke = null

  function resetInk() {
    stroke = null
    pen.clearRect(0, 0, ink.width, ink.height)
  }
  function boxes() {
    return Array.from(targets(), element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { element, rect: [x, y, width, height] }
    }).filter(({rect}) => rect[2] > 0 && rect[3] > 0)
  }
  function consume(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener('pointerdown', event => {
    const id = pointer(event)
    // A drag may end without a click. Retire only completed contacts of
    // this device type, or an earlier use of this exact pointer.
    for (const [key, contact] of suppress) {
      if (key === id || (!contact.down && contact.type === event.pointerType)) suppress.delete(key)
    }
    if (stroke?.pointer === id) resetInk()
    if (!event.shiftKey || event.button !== 0) return
    consume(event)
    const overlap = held()
    suppress.set(id, {type:event.pointerType, down:true})
    // One canvas cannot disambiguate overlapping strokes. Guard both clicks.
    if (overlap || !event.isPrimary) return resetInk()
    clear()
    ink.width = innerWidth
    ink.height = innerHeight
    pen.strokeStyle = '#83f0e2'
    pen.lineWidth = 3
    pen.lineCap = 'round'
    pen.beginPath()
    pen.moveTo(event.clientX, event.clientY)
    stroke = { pointer:id, points:[[event.clientX,event.clientY]], binding:binding(), boxes:boxes() }
  }, true)
  window.addEventListener('pointermove', event => {
    const id = pointer(event)
    if (!suppress.get(id)?.down) return
    // Touch can retain implicit capture on the trim handle after Escape.
    event.stopImmediatePropagation()
    if (stroke?.pointer !== id) return
    if (stroke.points.length >= 4096) {
      resetInk()
      hint('Try a shorter stroke.')
      return
    }
    pen.lineTo(event.clientX, event.clientY)
    pen.stroke()
    stroke.points.push([event.clientX,event.clientY])
  }, true)
  window.addEventListener('pointerup', event => {
    const id = pointer(event)
    const contact = suppress.get(id)
    if (!contact?.down) return
    contact.down = false
    consume(event)
    if (stroke?.pointer !== id) return
    const original = stroke
    resetInk()
    if (original.binding == null || original.binding !== binding()) return hint('View changed. Point again.')
    const points = [...original.points, [event.clientX,event.clientY]]
    const before = pickTarget(original.boxes, points)
    const target = pickTarget(boxes(), points)
    if (!target || !before || target.element !== before.element ||
        target.rect.some((v, i) => v !== before.rect[i])) return hint('Point to one visible item.')
    const [x,y,w,h] = target.rect
    const hit = document.elementFromPoint(x+w/2, y+h/2)
    if (!target.element.contains(hit) ||
        !target.element.checkVisibility({opacityProperty:true,visibilityProperty:true})) {
      return hint('That item is covered.')
    }
    explain(target.element)
  }, true)
  window.addEventListener('click', event => {
    if (!event.detail || !suppress.size) return
    if (!event.pointerType) return consume(event)
    const id = pointer(event)
    const contact = suppress.get(id)
    if (!contact) return
    consume(event)
    if (!contact.down) suppress.delete(id)
  }, true)
  window.addEventListener('pointercancel', event => {
    const id = pointer(event)
    const contact = suppress.get(id)
    if (contact) contact.down = false
    if (stroke?.pointer === id) resetInk()
  }, true)
  for (const name of ['blur','resize','scroll']) window.addEventListener(name,resetInk,true)
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    // Dismissing help must not also clear a focused catalog search field.
    if (held()) consume(event)
    else if (document.querySelector('[data-cu-annotation]')) event.preventDefault()
    resetInk()
    clear()
  }, true)
}
