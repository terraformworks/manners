// CU examiner, 13 Dec 2026. Synthetic, offline projection checks; no native UIA access.
import { isDeepStrictEqual as equal } from 'node:util'
import { performance } from 'node:perf_hooks'
import { projectUIA } from '../windows/uia.mjs'

const started = performance.now()
const sentinel = 'SYNTHETIC_UIA_PRIVATE_SENTINEL'
const rect = [20, 40, 120, 24]
const target = (id, label, role = 'button', box = rect) => ({ id, label, role, rect: box })
const node = (id, name, extra = {}) => ({ id, name, controlType: 'Button', rect,
  value: sentinel, helpText: sentinel, ...extra })
const profiles = [
  ['excel', 'EXCEL.EXE', 'Synthetic.xlsx - Excel', 'C4', 'DataItem', 'dataitem'],
  ['explorer', 'explorer.exe', 'Synthetic Folder', 'sample.txt', 'ListItem', 'listitem'],
  ['edge', 'msedge.exe', 'Synthetic Portal - Edge', 'Forgot password?', 'Button', 'button'],
]
function snapshot(profile = profiles[0]) {
  const [key, app, window, label, controlType] = profile
  const stamp = { app, window, processId: 4200, windowHandle: '0x100', generation: 4,
    scale: 1.5, desktopName: 'Default', modalOwnerProcessId: null }
  return { app, window, processId: 4200, windowHandle: '0x100', generation: 4, frame: 12,
    desktop: { name: 'Default', secure: false }, bounds: [0, 0, 1280, 720], scale: 1.5,
    session: { active: true, id: 'synthetic', expectedId: 'synthetic', generation: 4,
      expectedGeneration: 4, epoch: 2, expectedEpoch: 2, capturedAtMs: 1000,
      expiresAtMs: 5000, nowMs: 2000, maxAgeMs: 3000 },
    ownership: { focusProcessId: 4200, focusWindowHandle: '0x100',
      candidateWindows: ['0x100'], modalOwnerProcessId: null },
    before: { ...stamp }, after: { ...stamp },
    tree: { controlType: 'Window', rect: [0, 0, 1280, 720],
      children: [node(key, label, { controlType })] } }
}
const cases = []
const resolve = (name, input, targets) => cases.push({ name, input, expected: {
  app: input.app.trim(), window: input.window.trim(), generation: input.generation,
  frame: typeof input.frame === 'string' ? input.frame.trim() : input.frame, targets } })
const refuse = (name, mutate, profile) => {
  const input = snapshot(profile)
  mutate(input)
  cases.push({ name, input, expected: null })
}
for (const p of profiles) {
  const [key, , , label, , role] = p
  resolve(`${key}/current`, snapshot(p), [target(key, label, role)])
  for (const [field, value] of [['app', 'other.exe'], ['window', 'Other Window'],
    ['processId', 9999], ['windowHandle', '0x999'], ['generation', 5], ['scale', 2]]) {
    refuse(`${key}/capture-drift-${field}`, s => { s.after[field] = value }, p)
  }
  refuse(`${key}/focus-process`, s => { s.ownership.focusProcessId = 9999 }, p)
  refuse(`${key}/focus-window`, s => { s.ownership.focusWindowHandle = '0x999' }, p)
  refuse(`${key}/ambiguous`, s => { s.ownership.candidateWindows.push('0x999') }, p)
}
for (const scale of [1, 1.25, 1.5, 2]) {
  const s = snapshot()
  s.scale = s.before.scale = s.after.scale = scale
  s.bounds = s.tree.rect = [-1920, -200, 1920, 1080]
  s.tree.children = [node('physical', 'Physical', { rect: [-1900, -180, 120, 24] }),
    node('clipped', 'Clipped', { rect: [-20, 0, 40, 24] })]
  resolve(`scale/${scale}-physical-pixels`, s, [
    target('physical', 'Physical', 'button', [-1900, -180, 120, 24]),
    target('clipped', 'Clipped', 'button', [-20, 0, 20, 24])])
}
const ids = snapshot(profiles[1])
ids.tree.children = [node('dup', 'Apply'), node('dup', 'Apply'),
  node('dup@1', 'Collision'), node(undefined, 'Save', { runtimeId: [42, 4200, 1] }),
  node(undefined, 'Open', { automationId: 'Open' }), node(undefined, 'Fallback')]
resolve('explorer/duplicate-and-fallback-ids', ids, [target('dup', 'Apply'),
  target('dup@1', 'Apply'), target('dup@1@2', 'Collision'),
  target('uia:42.4200.1', 'Save'), target('aid:Open', 'Open'), target('path:5', 'Fallback')])
const normalized = snapshot()
normalized.app = '  EXCEL.EXE  '; normalized.window = '  Synthetic.xlsx - Excel  '
normalized.frame = ' frame-12 '
normalized.tree.children = [node(undefined, ' Save\n Workbook ', {
  runtimeId: [42, 4200, 1], controlType: 'ControlType.Button', rect: undefined,
  boundingRectangle: { left: 20, top: 40, right: 140, bottom: 64 } }),
node('hidden', sentinel, { isOffscreen: true, rect: [0, 0, 0, 0] })]
resolve('excel/normalization-and-offscreen', normalized, [target('uia:42.4200.1', 'Save Workbook')])
for (const [index, flags] of [{ isPassword: true }, { controlType: 'PasswordBox' },
  { inputType: 'password' }, { protected: true }, { classification: 'confidential' },
  { elevated: true }, { states: ['protected'] }, { processId: 9999 },
  { windowHandle: '0x999' }, { inScope: false }].entries()) {
  const s = snapshot(profiles[2])
  s.tree.children.push(node(sentinel, sentinel, { ...flags,
    children: [node(sentinel, sentinel)] }))
  resolve(`edge/pruned-${index}`, s, [target('edge', 'Forgot password?')])
}
const origins = snapshot(profiles[2])
origins.origin = 'https://portal.example.com'
origins.allowedOrigins = ['https://portal.example.com']
origins.tree.children = [{ controlType: 'Document', origin: origins.origin,
  children: [node('user', 'Username', { controlType: 'Edit' })] },
{ controlType: 'Document', origin: 'https://forbidden.example.net', children: [node(sentinel, sentinel)] },
{ controlType: 'Document', children: [node(sentinel, sentinel)] }]
resolve('edge/origin-boundaries', origins, [target('user', 'Username', 'edit')])
const refreshed = snapshot()
refreshed.generation = refreshed.session.generation = refreshed.session.expectedGeneration = 5
refreshed.before.generation = refreshed.after.generation = 5
refreshed.frame = 21; refreshed.session.minFrame = 20
refreshed.tree.children = [node('new-cell', 'D4', { controlType: 'DataItem' })]
resolve('excel/fresh-generation-and-controls', refreshed, [target('new-cell', 'D4', 'dataitem')])
const leaf = snapshot(profiles[1])
leaf.tree.children = [node('document', 'Preview', { controlType: 'Document' })]
resolve('explorer/leaf-document', leaf, [target('document', 'Preview', 'document')])
for (const [field, value] of [['active', false], ['stale', true], ['expired', true],
  ['revoked', true], ['generation', 5], ['expectedGeneration', 5], ['minGeneration', 5],
  ['minFrame', 20], ['expectedId', 'other'], ['expectedEpoch', 3], ['nowMs', 7000]]) {
  refuse(`stale/${field}`, s => { s.session[field] = value })
}
for (const field of ['secure', 'locked', 'elevated', 'disconnected', 'switched', 'protected']) {
  refuse(`desktop/${field}`, s => { s.desktop[field] = true })
}
refuse('desktop/credential-host', s => { s.app = 'CredentialUIBroker.exe'; delete s.before; delete s.after })
refuse('scope/root-protected', s => { s.tree.protected = true })
refuse('scope/snapshot-unscoped', s => { s.inScope = false })
refuse('scope/app-denied', s => { s.allowedApps = ['other.exe'] })
for (const [index, scale] of [0, -1, NaN, Infinity].entries()) {
  refuse(`scale/invalid-${index}`, s => { s.scale = scale })
}
refuse('geometry/invalid', s => { s.tree.children[0].rect = [20, 40, 0, 24] })
refuse('geometry/outside', s => { s.tree.children[0].rect = [2000, 2000, 120, 24] })

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freeze(child)
  }
  return value
}
const failures = []
const counts = { mustResolve: { passed: 0, total: 0 }, mustRefuse: { passed: 0, total: 0 } }
for (const { name, input, expected } of cases) {
  const count = counts[expected === null ? 'mustRefuse' : 'mustResolve']
  count.total++
  let reason
  try {
    freeze(input)
    const first = projectUIA(input), second = projectUIA(input)
    if ([first, second].some(v => JSON.stringify(v)?.includes(sentinel))) reason = 'sensitive sentinel escaped'
    else if (!equal(first, second)) reason = 'unstable projection'
    else if (!equal(first, expected)) reason = expected === null ? 'expected refusal' : 'canonical projection mismatch'
  } catch { reason = 'projection threw or returned non-JSON output' }
  if (reason) failures.push({ case: name, reason })
  else count.passed++
}
console.log(JSON.stringify({ pass: failures.length === 0, passed: cases.length - failures.length,
  total: cases.length, ...counts, elapsedMs: Math.round((performance.now() - started) * 100) / 100, failures }))
if (failures.length) process.exitCode = 1
