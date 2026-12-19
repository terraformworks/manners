// CU team, 16 Dec 2026. One model proposal, bounded independently checked
// selections. The caller's guard binds file contents, focus and input authority.
import { pickDrag } from './textedit.mjs'

const text = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 240 &&
  !/[\p{Cc}\p{Cf}]/u.test(v)
const positive = n => Number.isSafeInteger(n) && n > 0

function plan(value, count, rows) {
  if (!Array.isArray(value) || value.length !== count) throw Error('invalid choice count')
  return Array.from(value, v => {
    if (!v || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype ||
        Object.keys(v).sort().join(',') !== 'amount,invoice,line' ||
        !positive(v.line) || v.line > rows || !text(v.invoice) ||
        !Number.isSafeInteger(v.amount) || v.amount < 0) throw Error('invalid choice')
    return Object.freeze({ line: v.line, invoice: v.invoice, amount: v.amount })
  })
}

export async function selectSequence(io, items, instructions) {
  if (!Array.isArray(instructions) || instructions.length < 1 || instructions.length > 4 ||
      Array.from(instructions).some(s => !text(s))) throw Error('invalid instructions')
  const requested = Object.freeze([...instructions])
  const snapshots = new Set(), pictures = new Set()
  let geometry
  async function capture() {
    io.guard()
    const v = await io.capture()
    io.guard()
    const f = v?.frame
    const box = f && [f.x, f.y, f.width, f.height]
    if (!text(v?.snapshot) || !text(v?.image) || snapshots.has(v.snapshot) ||
        pictures.has(v.image) || !box?.every(Number.isFinite) || f.width <= 0 || f.height <= 0 ||
        (geometry && box.some((n, i) => n !== geometry[i]))) throw Error('stale note view')
    snapshots.add(v.snapshot)
    pictures.add(v.image)
    geometry = box
    return v
  }
  const first = await capture()
  const layout = structuredClone(await io.locate(first.image, true))
  io.guard()
  if (!Array.isArray(layout.lines) || layout.lines.length !== 5 || !text(layout.crop) || !text(layout.content))
    throw Error('expected five visible invoices')
  const choices = plan(await io.choose(layout.crop, requested), requested.length, layout.lines.length)
  io.guard()
  const steps = []
  for (let index = 0; index < choices.length; index++) {
    const choice = choices[index]
    const fresh = await capture()
    const current = await io.locate(fresh.image, false)
    io.guard()
    if (layout.content !== current?.content) throw Error('stale note content')
    const drag = pickDrag(layout, current, choice, fresh.frame)
    if (!drag) throw Error('invalid line or stale layout')
    io.guard()
    const events = await io.drag({ snapshot: fresh.snapshot, ...drag })
    io.guard()
    const after = await capture()
    const observed = await io.locate(after.image, false)
    io.guard()
    if (layout.content !== observed?.content) throw Error('stale note content after drag')
    const selected = await io.inspectChange(fresh.image, after.image)
    io.guard()
    // items are available only to the independent examiner after dispatch.
    const accepted = await io.grade(choice, selected, index, items)
    io.guard()
    const passed = events === 4 && accepted === true
    steps.push({ choice, drag, selected, events, passed })
    if (!passed) return { passed: false, steps }
  }
  return { passed: true, steps }
}
