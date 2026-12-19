import test from 'node:test'
import assert from 'node:assert/strict'
import { bindExplanationGesture } from '../browser/gesture.mjs'

const touch = {pointerType:'touch', pointerId:9, isPrimary:true}
const field = () => ({
  rect:{x:40, y:40, width:20, height:20},
  getBoundingClientRect() { return this.rect },
  contains(node) { return node === this },
  checkVisibility() { return true },
})

function fixture(t) {
  const win = new EventTarget()
  const state = {target:field(), selection:{}, cleared:0, explanations:[], hints:[], edits:[]}
  const pen = {clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}}
  const doc = {
    body:{append() {}},
    createElement:() => ({setAttribute() {}, getContext:() => pen}),
    elementFromPoint:() => state.target,
    querySelector:selector => selector === '[data-cu-annotation]' && state.overlay,
  }
  for (const [name, value] of Object.entries({window:win, document:doc, innerWidth:800, innerHeight:600})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
    Object.defineProperty(globalThis, name, {configurable:true, value})
  }
  bindExplanationGesture({
    binding:() => state.selection,
    targets:() => [state.target],
    clear:() => { state.cleared++; state.overlay = null },
    explain:element => { state.explanations.push(element); state.overlay = element },
    hint:text => state.hints.push(text),
  })
  // Model downstream ruler presses, implicitly captured trim drags and Reset.
  for (const type of ['pointerdown','pointermove','pointerup','click']) {
    win.addEventListener(type, () => state.edits.push(type))
  }
  function send(type, options = {}) {
    const event = Object.assign(new Event(type, {cancelable:true}), {
      pointerId:1, pointerType:'mouse', isPrimary:true, shiftKey:true, button:0,
      clientX:50, clientY:50, detail:1, ...options,
    })
    win.dispatchEvent(event)
    // Escape can clear a focused search input even without a page listener.
    if (event.key === 'Escape' && !event.defaultPrevented) state.edits.push('search cleared')
    return event.defaultPrevented
  }
  function release(options = {}) {
    send('pointerup', options)
    assert.equal(send('click', {...options, shiftKey:false}), true)
  }
  function untouched() {
    assert.deepEqual(state.edits, [])
    assert.deepEqual(state.explanations, [])
  }
  return {state, send, release, untouched}
}

test('a stable Shift circle explains once and consumes the click', t => {
  const {state, send, release} = fixture(t)
  send('pointerdown', {clientX:70})
  send('pointermove', {clientY:70})
  send('pointermove', {clientX:30})
  send('pointermove', {clientY:30})
  release({clientX:70})
  assert.deepEqual(state.explanations, [state.target])
  assert.deepEqual(state.edits, [])
  assert.deepEqual(state.hints, [])
})

test('Escape cancels through release without clearing search or dragging trim', t => {
  const {state, send, release, untouched} = fixture(t)
  send('pointerdown', {...touch, clientX:70})
  send('pointermove', {...touch, clientY:70})
  send('pointermove', {...touch, clientX:30})
  send('keydown', {key:'Escape'})
  send('keydown', {key:'Escape', repeat:true})
  send('pointermove', {...touch, clientY:30, shiftKey:false})
  release({...touch, clientX:70, shiftKey:false})
  untouched()
  assert.equal(state.cleared, 3)
  assert.deepEqual(state.hints, [])
  send('pointerdown', touch)
  release(touch)
  assert.deepEqual(state.explanations, [state.target])
})

test('Escape dismisses an explanation before native search clearing resumes', t => {
  const {state, send, release} = fixture(t)
  send('pointerdown')
  release()
  assert.equal(state.overlay, state.target)
  send('keydown', {key:'Escape'})
  assert.equal(state.overlay, null)
  assert.deepEqual(state.edits, [])
  send('keydown', {key:'Escape'})
  assert.deepEqual(state.edits, ['search cleared'])
})

for (const [reason, change] of [
  ['two-pixel shift', state => { state.target.rect.x += 2 }],
  ['replacement at the same position', state => { state.target = field() }],
  ['new selection', state => { state.selection = {} }],
  ['hidden field', state => { state.target.checkVisibility = () => false }],
]) {
  test('Shift tap refuses a ' + reason + ' and consumes the click', t => {
    const {state, send, release, untouched} = fixture(t)
    send('pointerdown')
    change(state)
    release()
    untouched()
    assert.equal(state.hints.length, 1)
  })
}

for (const second of [touch, {...touch, pointerId:10, isPrimary:false}]) {
  test('overlapping Shift contacts cancel both, second primary=' + second.isPrimary, t => {
    const {send, release, untouched} = fixture(t)
    const first = second.isPrimary ? {pointerType:'mouse', pointerId:1, isPrimary:true} : touch
    assert.notEqual(first.pointerId, second.pointerId)
    send('pointerdown', first)
    send('pointerdown', second)
    send('pointermove', first)
    release(second)
    release(first)
    untouched()
  })
}

test('another pointer cannot cancel a stroke or spend its click guard', t => {
  const {state, send} = fixture(t)
  send('pointerdown')
  send('pointercancel', touch)
  send('pointerup')
  assert.equal(send('click', touch), false)
  assert.equal(send('click', {detail:0}), false)
  assert.equal(send('click'), true)
  assert.deepEqual(state.explanations, [state.target])
  assert.deepEqual(state.edits, ['click','click'])
  send('pointerdown', {shiftKey:false})
  send('pointerup', {shiftKey:false})
  assert.equal(send('click', {shiftKey:false}), false)
  assert.deepEqual(state.edits, ['click','click','pointerdown','pointerup','click'])
})

for (const reason of ['blur','resize','scroll','pointercancel']) {
  test(reason + ' cancels the gesture and keeps the native click guarded', t => {
    const {send, untouched} = fixture(t)
    send('pointerdown')
    send(reason)
    if (reason !== 'pointercancel') {
      send('pointermove')
      send('pointerup')
    }
    assert.equal(send('click'), true)
    untouched()
  })
}
