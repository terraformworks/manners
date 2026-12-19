// Read-only explanations for the current selection in the local catalog.
import { annotate } from './annotation.mjs'
import { describeCatalogSelection } from './catalog-explain.mjs'
import { bindExplanationGesture } from './gesture.mjs'

const $ = id => document.getElementById(id)
const app = $('catalog-app'), pane = $('detail-pane'), list = $('results-list')
const preview = $('document-preview')
const defaultHint = $('gesture-hint').textContent
const hint = text => { $('gesture-hint').textContent = text }
const tools = Array.from(pane.querySelectorAll('.selection-tools button'))
let selection, dispose

function clear() {
  hint(defaultHint)
  dispose?.()
  dispose = null
  preview.hidden = true
  for (const p of preview.querySelectorAll('p')) p.textContent = ''
  for (const button of tools) button.setAttribute('aria-pressed','false')
}

function invalidate() {
  clear()
  selection = null
}

function visible(element) {
  return element && !element.closest('[hidden],[inert],[data-cu-confidential],[data-confidential],[data-cu-protected],[data-protected]') &&
    element.checkVisibility({opacityProperty:true, visibilityProperty:true})
}

function current() {
  if (!selection || list.inert || list.dataset.state !== 'ready' ||
      list.getAttribute('aria-busy') !== 'false' || !visible($('detail-content'))) return false
  const { code, revision, title, quantity, sourceRevision, key, seq } = selection
  const pressed = list.querySelectorAll('.row-btn[aria-pressed="true"]')
  const fields = {code, revision, title, quantity:String(quantity), 'source-revision':sourceRevision,
    heading:code+' · '+revision, 'selected-key':key}
  return Object.entries(fields).every(([field, value]) => {
    const nodes = pane.querySelectorAll('[data-field="'+field+'"]')
    const id = field === 'selected-key' ? field : 'detail-'+field
    return nodes.length === 1 && nodes[0] === $(id) && visible(nodes[0]) && nodes[0].textContent === value
  }) && Boolean(seq) && seq === pane.dataset.detailSeq && seq === list.dataset.searchSeq &&
    $('code-input')?.value === list.dataset.committedCode &&
    $('rev-input')?.value === list.dataset.committedRevision &&
    seq === list.dataset.pendingSeq && key === code+'@'+revision &&
    key === app.dataset.selectedKey && key === pane.dataset.selectedKey &&
    pressed.length === 1 && visible(pressed[0]) && pressed[0].dataset.recordKey === key &&
    pressed[0].querySelector('.cell-code')?.textContent === code &&
    pressed[0].querySelector('.cell-rev')?.textContent === revision &&
    pressed[0].querySelector('.cell-title')?.textContent === title
}

app.addEventListener('catalog:select', event => {
  clear()
  selection = {...event.detail, seq:pane.dataset.detailSeq}
})
app.addEventListener('input', invalidate)
app.addEventListener('catalog:search-start', invalidate)
new MutationObserver(() => {
  if (selection && !current()) invalidate()
}).observe(app, {subtree:true, attributes:true, childList:true, characterData:true})

function show(kind, field) {
  clear()
  if (!current()) return
  const answer = describeCatalogSelection(selection, kind, field?.dataset.field)
  if (!answer) return hint('Point to the item code, revision, title or quantity.')
  if (kind === 'plan') {
    const [first,second] = preview.querySelectorAll('p')
    first.textContent = selection.title
    second.textContent = selection.quantity + (selection.quantity === 1 ? ' unit' : ' units')
    preview.hidden = false
  }
  const row = list.querySelector('.row-btn[aria-pressed="true"]')
  const anchor = {explain:field ?? $('detail-quantity'), plan:preview, review:row}[kind]
  if (!visible(anchor)) return clear()
  $(kind).setAttribute('aria-pressed','true')
  const preferredSide = kind === 'review' ? 'bottom' : 'left'
  dispose = annotate(anchor, {...answer, preferredSide, onDismiss:clear})
}

for (const button of tools) button.addEventListener('click', () => show(button.id))

bindExplanationGesture({
  clear, hint,
  binding: () => current() ? selection : null,
  targets: () => pane.querySelectorAll('.detail-grid dd, #detail-title'),
  explain: field => show('explain', field)
})
