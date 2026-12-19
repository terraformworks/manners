'use strict'

const $ = (selector) => document.querySelector(selector)
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const behavior = () => (motion.matches ? 'instant' : 'smooth')


// Local illustration only. Both devices have the same underlying grant.
const initialDevices = () => ({
  laptop: { stopped: false, blocked: false },
  desktop: { stopped: false, blocked: false },
})
let devices = initialDevices()
let device = 'laptop'
let repo = 'gateway'
const pressed = (button, value) => button.setAttribute('aria-pressed', String(value))
function select(group, update) {
  const buttons = document.querySelectorAll('[data-' + group + ']')
  for (const button of buttons)
    button.addEventListener('click', () => {
      for (const option of buttons) pressed(option, button === option)
      update(button.dataset[group])
    })
}

function updateExample() {
  const { stopped, blocked } = devices[device]
  $('#caller').textContent = 'Maya’s ' + device
  $('#stop').textContent = (stopped ? 'Resume ' : 'Stop ') + device
  $('#block').textContent = blocked ? 'Remove GitHub block' : 'Block GitHub'
  $('#device-state').textContent =
    (stopped ? 'Stopped' : 'Active') + ' · GitHub ' + (blocked ? 'blocked on this device' : 'inherited')
  $('#command').textContent = 'licit github issues list acme/' + repo + ' --limit 1'
  $('#outcome').textContent = 'Run this example to check access. No request leaves this page.'
}

select('device', (value) => {
  device = value
  updateExample()
})
select('repo', (value) => {
  repo = value
  updateExample()
})
for (const [id, flag] of [
  ['stop', 'stopped'],
  ['block', 'blocked'],
]) {
  $('#' + id).onclick = () => {
    devices[device][flag] = !devices[device][flag]
    updateExample()
  }
}
$('#read').onclick = () => {
  const { stopped, blocked } = devices[device]
  const reason = stopped
    ? 'This device is stopped.'
    : blocked
      ? 'GitHub is blocked on this device.'
      : repo !== 'gateway'
        ? 'Payroll is outside Maya’s grant.'
        : ''
  $('#outcome').textContent = reason ? 'Refused. ' + reason : 'Issue #42 · Make gateway live by 18 Dec'
  const row = document.createElement('li')
  const status = document.createElement('b')
  if (reason) row.className = 'denied'
  status.textContent = reason ? 'Refused' : 'Allowed'
  row.append(device + ' / ' + repo, status)
  const history = $('#history')
  history.prepend(row)
  if (history.children.length > 3) history.lastElementChild.remove()
}
$('#reset').onclick = () => {
  devices = initialDevices()
  $('#history').replaceChildren()
  $('[data-device=laptop]').click()
  $('[data-repo=gateway]').click()
}
updateExample()
select('test', (kind) => {
  const full = kind === 'full'
  $('#size-readout').textContent = full ? '369' : '65'
  $('.meter i').style.transform = 'scaleX(' + (full ? 1 : 65 / 369) + ')'
  $('#response-code').textContent = full
    ? 'licit github issues list acme/gateway --limit 1'
    : '--fields issues.number,issues.title'
  $('#response-description').textContent = full
    ? 'Number, title, labels, dates, author and other details.'
    : 'Issue #42 and its title.'
})
select('host', (where) => {
  const isLocal = where === 'local'
  $('#local-run').hidden = !isLocal
  $('#aws-run').hidden = isLocal
  $('#login-example').textContent =
    'npm i -g github:terraformworks/licit\nlicit login --url ' +
    (isLocal ? 'http://127.0.0.1:8080' : 'https://licit.example.com')
})
const clients = {
  codex: ['After pairing this computer, add Licit to Codex.', 'codex mcp add licit -- licit mcp'],
  cli: ['Find your connections and look up an issue command.', 'licit tools\nlicit search issues'],
  claude: ['After pairing this computer, add Licit to Claude Code.', 'claude mcp add licit -- licit mcp'],
  mcp: [
    'Add a local MCP server. Use licit as the command and mcp as its argument. If your client uses JSON, adapt this example to its format.',
    JSON.stringify({ mcpServers: { licit: { command: 'licit', args: ['mcp'] } } }, null, 2),
  ],
}
select('client', (client) => {
  $('#client-description').textContent = clients[client][0]
  $('#client-example').textContent = clients[client][1]
})
select('filter', (group) => {
  for (const panel of document.querySelectorAll('[data-kind]'))
    panel.hidden = group !== 'all' && panel.dataset.kind !== group
})
document.querySelectorAll('.copy-btn').forEach((b) => {
  const original = b.textContent
  let t
  b.onclick = async () => {
    const code = b.parentNode.querySelector('code')
    try {
      await navigator.clipboard.writeText(code.textContent)
      b.textContent = 'Copied ✓'
    } catch {
      const r = document.createRange(),
        s = window.getSelection()
      r.selectNodeContents(code)
      s.removeAllRanges()
      s.addRange(r)
      b.textContent = 'Text selected · Copy with ⌘C or Ctrl+C'
    }
    clearTimeout(t)
    t = setTimeout(() => (b.textContent = original), 2600)
  }
})
// The section has no box, heading or nav item until there is approved copy.
const quotes = []
const wall = $('.voice-cloud'),
  readAll = $('.show-quotes')
const published = quotes.filter(
  (item) => item.approved === true && item.quote?.trim() && item.attribution?.trim(),
)
function renderQuotes(full) {
  wall.replaceChildren()
  const clipped = !full && published.length > 4
  $('.voices').classList.toggle('clipped', clipped)
  const lanes = Array.from({ length: clipped ? Math.min(3, Math.ceil(published.length / 3)) : 1 }, () => {
    const lane = document.createElement('div')
    lane.className = 'voice-row'
    wall.append(lane)
    return lane
  })
  const list = clipped ? published.slice(0, 12) : published
  for (const [i, item] of list.entries()) {
    const box = document.createElement('figure'),
      heading = document.createElement('figcaption')
    const avatar = document.createElement('span'),
      name = document.createElement('strong')
    const handle = document.createElement('span'),
      words = document.createElement('blockquote')
    avatar.className = 'quote-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    if (/^data:image\/(png|webp|jpeg);base64,/.test(item.avatar || '')) {
      const img = document.createElement('img')
      img.alt = ''
      img.src = item.avatar
      avatar.append(img)
    } else avatar.textContent = item.attribution.trim()[0].toUpperCase()
    name.textContent = item.attribution
    handle.textContent = item.handle || ''
    words.textContent = item.quote
    heading.append(avatar, name, handle)
    box.append(heading, words)
    lanes[i % lanes.length].append(box)
  }
  readAll.hidden = published.length <= 4
  readAll.textContent = full ? 'Show fewer ↑' : 'Read all ' + published.length + ' testimonials ↗'
  readAll.setAttribute('aria-expanded', String(full))
}
if (published.length) {
  $('.voices').hidden = false
  renderQuotes(false)
  readAll.onclick = () => {
    const full = readAll.getAttribute('aria-expanded') !== 'true'
    renderQuotes(full)
    $('.voices').scrollIntoView({ behavior: behavior(), block: 'start' })
  }
}
