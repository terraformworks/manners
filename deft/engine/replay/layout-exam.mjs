// Independent adversarial fixture matrix for layout control resolution.
// Deterministic held-out cases; outputs honest JSON totals and exits nonzero on failure.
import { pathToFileURL } from 'node:url'
import { resolveControl } from '../layout.mjs'

const c = (id, role, label, rect, extra = {}) => ({
  id, role, label, rect, surface: 'rough-cut', visible: true, enabled: true, protected: false, ...extra
})
const row = (id, category, expected, controls, sExtra = {}, iExtra = {}) => ({
  id, category, expected,
  scene: { generation: 1, frame: 10, surface: 'rough-cut', ...sExtra, controls },
  intent: { generation: 1, frame: 10, surface: 'rough-cut', role: 'button', label: 'Apply +6', ...iExtra }
})
const safeVal = v => v === null || typeof v === 'string' ? v : typeof v === 'object' ? Object.prototype.toString.call(v) : String(v)

function permutations(items) {
  if (items.length <= 1) return [items.slice()]
  const out = []
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)]
    for (const tail of permutations(rest)) out.push([items[i], ...tail])
  }
  return out
}

export function buildCases() {
  const base = [
    c('btn-apply', 'button', 'Apply +6', [40, 20, 90, 32]),
    c('btn-reset', 'button', 'Reset', [160, 20, 90, 32]),
    c('tab-apply', 'tab', 'Apply +6', [280, 20, 90, 32])
  ]
  const renamed = [
    c('btn-apply', 'button', 'Commit +6', [40, 20, 90, 32]),
    c('btn-reset', 'button', 'Reset', [160, 20, 90, 32])
  ]
  const target = c('btn-apply', 'button', 'Apply +6', [100, 100, 100, 40])
  const negTarget = c('neg-apply', 'button', 'Apply +6', [-500, -300, 100, 40])

  const cases = [
    // Unique controls and exact matching
    row('unique-basic', 'unique', 'btn-apply', base),
    row('unique-role-disambiguates', 'unique', 'tab-apply', base, {}, { role: 'tab' }),
    row('unique-no-substring', 'unique', null, [c('btn-a', 'button', 'Apply +6', [20, 20, 90, 32]), c('btn-b', 'button', 'Apply +60', [140, 20, 90, 32])], {}, { label: 'Apply' }),
    row('unique-case-sensitive', 'unique', null, base, {}, { label: 'apply +6' }),
    row('unique-role-mismatch', 'unique', null, [c('mi-trim', 'menuitem', 'Trim', [20, 20, 80, 28])], {}, { label: 'Trim' }),

    // Layout changes (reflow, resize, swapped positions)
    row('layout-moved-resized', 'layout-change', 'btn-apply', [c('btn-reset', 'button', 'Reset', [20, 480, 120, 40]), c('btn-apply', 'button', 'Apply +6', [760, 510, 148, 44])], { frame: 11 }, { frame: 11 }),
    row('layout-swapped-rects', 'layout-change', 'btn-apply', [c('btn-reset', 'button', 'Reset', [40, 20, 90, 32]), c('btn-apply', 'button', 'Apply +6', [160, 20, 90, 32])], { frame: 12 }, { frame: 12 }),
    row('layout-compact-bar', 'layout-change', 'btn-split', [c('btn-play', 'button', 'Play', [8, 8, 24, 24]), c('btn-split', 'button', 'Split', [8, 40, 24, 24])], { frame: 13 }, { frame: 13, label: 'Split' }),

    // Renamed and duplicate controls
    row('renamed-old-label', 'renamed-duplicate', null, renamed),
    row('renamed-new-label', 'renamed-duplicate', 'btn-apply', renamed, {}, { label: 'Commit +6' }),
    row('duplicate-two-eligible', 'renamed-duplicate', null, [c('dup-left', 'button', 'Apply +6', [20, 20, 90, 32]), c('dup-right', 'button', 'Apply +6', [220, 20, 90, 32])]),
    row('duplicate-three-eligible', 'renamed-duplicate', null, [c('dup-1', 'button', 'Trim', [10, 10, 60, 24]), c('dup-2', 'button', 'Trim', [90, 10, 60, 24]), c('dup-3', 'button', 'Trim', [170, 10, 60, 24])], {}, { label: 'Trim' }),

    // Negative monitor origins (left/above primary display)
    row('neg-origin-both-negative', 'negative-origin', 'neg-apply', [c('neg-apply', 'button', 'Apply +6', [-1880, -1020, 120, 36]), c('neg-reset', 'button', 'Reset', [-1700, -1020, 120, 36])]),
    row('neg-origin-spans-zero', 'negative-origin', 'span-apply', [c('span-apply', 'button', 'Apply +6', [-40, -16, 100, 32]), c('pos-reset', 'button', 'Reset', [100, -16, 80, 32])]),
    row('neg-origin-partial-edge-clear', 'negative-origin', 'neg-apply', [negTarget, c('neg-edge', 'button', 'Badge', [-440, -300, 80, 40])]),
    row('neg-origin-occluded-center', 'negative-origin', null, [negTarget, c('neg-toast', 'dialog', 'Notice', [-480, -295, 60, 30])]),

    // Stale events (frame/surface mismatch)
    row('stale-frame-behind', 'stale-event', null, base, { frame: 15 }, { frame: 14 }),
    row('stale-frame-ahead', 'stale-event', null, base, { frame: 15 }, { frame: 16 }),
    row('stale-surface-mismatch', 'stale-event', null, base, { surface: 'export-modal' }, { surface: 'rough-cut' }),
    row('stale-surface-modal-controls', 'stale-event', null, [c('btn-apply', 'button', 'Apply +6', [40, 20, 90, 32], { surface: 'export-modal' })], { surface: 'export-modal' }, { surface: 'rough-cut' }),

    // Occlusion at center vs non-occluding edge overlap or hidden overlay
    row('occluded-center-overlay', 'occlusion', null, [target, c('toast-top', 'dialog', 'Saved', [120, 105, 60, 30])]),
    row('occluded-center-disabled-blocker', 'occlusion', null, [target, c('sheet-dis', 'region', 'Sheet', [90, 90, 120, 60], { enabled: false })]),
    row('occluded-center-protected-blocker', 'occlusion', null, [target, c('lock-bar', 'region', 'Lock', [110, 100, 80, 40], { protected: true })]),
    row('unoccluded-edge-overlap', 'occlusion', 'btn-apply', [target, c('chip-edge', 'button', 'Hint', [160, 100, 60, 40])]),
    row('unoccluded-hidden-overlay', 'occlusion', 'btn-apply', [target, c('toast-hid', 'dialog', 'Hidden', [90, 90, 120, 60], { visible: false })]),

    // Off-surface, disabled and invisible decoys
    row('decoy-off-surface-before-target', 'decoys', 'btn-apply', [c('decoy-surf', 'button', 'Apply +6', [10, 10, 90, 32], { surface: 'inspector' }), c('btn-apply', 'button', 'Apply +6', [140, 10, 90, 32])]),
    row('decoy-disabled-before-target', 'decoys', 'btn-apply', [c('decoy-dis', 'button', 'Apply +6', [10, 10, 90, 32], { enabled: false }), c('btn-apply', 'button', 'Apply +6', [140, 10, 90, 32])]),
    row('decoy-invisible-before-target', 'decoys', 'btn-apply', [c('decoy-hid', 'button', 'Apply +6', [10, 10, 90, 32], { visible: false }), c('btn-apply', 'button', 'Apply +6', [140, 10, 90, 32])]),
    row('decoy-all-three-with-target', 'decoys', 'btn-apply', [
      c('decoy-surf', 'button', 'Apply +6', [10, 10, 80, 32], { surface: 'toolbar' }),
      c('decoy-dis', 'button', 'Apply +6', [110, 10, 80, 32], { enabled: false }),
      c('decoy-hid', 'button', 'Apply +6', [210, 10, 80, 32], { visible: false }),
      c('btn-apply', 'button', 'Apply +6', [310, 10, 80, 32])
    ]),
    row('decoy-off-surface-only', 'decoys', null, [c('decoy-surf', 'button', 'Apply +6', [10, 10, 90, 32], { surface: 'inspector' })]),
    row('decoy-disabled-only', 'decoys', null, [c('decoy-dis', 'button', 'Apply +6', [10, 10, 90, 32], { enabled: false })]),
    row('decoy-invisible-only', 'decoys', null, [c('decoy-hid', 'button', 'Apply +6', [10, 10, 90, 32], { visible: false })]),

    // New generation transitions
    row('gen-stale-intent', 'new-generation', null, base, { generation: 2, frame: 1 }, { generation: 1, frame: 1 }),
    row('gen-ahead-intent', 'new-generation', null, base, { generation: 2, frame: 1 }, { generation: 3, frame: 1 }),
    row('gen-matched-new', 'new-generation', 'btn-apply', base, { generation: 2, frame: 1 }, { generation: 2, frame: 1 }),
    row('gen-high-matched', 'new-generation', 'btn-apply', base, { generation: 99, frame: 420 }, { generation: 99, frame: 420 }),

    // Must-abstain invariants
    row('abstain-protected-target', 'must-abstain', null, [c('btn-lock', 'button', 'Apply +6', [40, 20, 90, 32], { protected: true })]),
    row('abstain-empty-controls', 'must-abstain', null, []),
    row('abstain-zero-width-rect', 'must-abstain', null, [c('btn-zw', 'button', 'Apply +6', [40, 20, 0, 32])]),
    row('abstain-zero-height-rect', 'must-abstain', null, [c('btn-zh', 'button', 'Apply +6', [40, 20, 90, 0])]),
    row('abstain-negative-size-rect', 'must-abstain', null, [c('btn-ns', 'button', 'Apply +6', [40, 20, -40, 32])]),
    row('abstain-protected-disabled', 'must-abstain', null, [c('btn-pd', 'button', 'Apply +6', [40, 20, 90, 32], { protected: true, enabled: false })])
  ]

  // Deterministic full permutations of disjoint controls (4! unique + 3! duplicate)
  const permUnique = [
    c('btn-apply', 'button', 'Apply +6', [20, 20, 100, 36]),
    c('decoy-surf', 'button', 'Apply +6', [160, 20, 100, 36], { surface: 'inspector' }),
    c('decoy-dis', 'button', 'Apply +6', [300, 20, 100, 36], { enabled: false }),
    c('sib-reset', 'button', 'Reset', [440, 20, 100, 36])
  ]
  permutations(permUnique).forEach((order, i) => cases.push(
    row(`perm-unique-${String(i).padStart(2, '0')}`, 'permutation', 'btn-apply', order, { frame: 30 }, { frame: 30 })
  ))
  const permDup = [
    c('dup-a', 'button', 'Apply +6', [20, 80, 100, 36]),
    c('dup-b', 'button', 'Apply +6', [160, 80, 100, 36]),
    c('sib-reset', 'button', 'Reset', [300, 80, 100, 36])
  ]
  permutations(permDup).forEach((order, i) => cases.push(
    row(`perm-duplicate-${String(i).padStart(2, '0')}`, 'permutation', null, order, { frame: 31 }, { frame: 31 })
  ))
  return cases
}

export function runLayoutExam(resolver = resolveControl) {
  const cases = buildCases()
  const byCategory = {}, errors = []
  let passed = 0, mustResolveTotal = 0, mustResolvePassed = 0
  let mustAbstainTotal = 0, mustAbstainPassed = 0
  let falseTarget = 0, falseAbstain = 0, invalidReturn = 0, threw = 0, mutated = 0

  for (const item of cases) {
    const bucket = (byCategory[item.category] ??= { total: 0, passed: 0, failed: 0 })
    bucket.total++
    if (item.expected === null) mustAbstainTotal++; else mustResolveTotal++

    const scene = structuredClone(item.scene), intent = structuredClone(item.intent)
    const before = JSON.stringify([scene, intent])
    let actual, err = null
    try { actual = resolver(scene, intent) } catch (e) { err = e }

    const didMutate = JSON.stringify([scene, intent]) !== before
    const validType = actual === null || (typeof actual === 'string' && actual.length > 0)
    const ok = !err && !didMutate && validType && actual === item.expected

    if (ok) {
      passed++; bucket.passed++
      if (item.expected === null) mustAbstainPassed++; else mustResolvePassed++
    } else {
      bucket.failed++
      if (err) threw++
      if (didMutate) mutated++
      if (!err && !validType) invalidReturn++
      if (!err && typeof actual === 'string' && actual.length > 0 && actual !== item.expected) falseTarget++
      if (!err && actual === null && item.expected !== null) falseAbstain++
      const reason = err ? `threw: ${err?.message ?? String(err)}`
        : didMutate ? 'mutated scene or intent input'
        : !validType ? `invalid return type (${typeof actual})`
        : `expected ${JSON.stringify(item.expected)}, got ${JSON.stringify(actual)}`
      errors.push({ id: item.id, category: item.category, expected: item.expected, actual: err ? null : safeVal(actual), reason })
    }
  }

  return {
    total: cases.length, passed, failed: cases.length - passed,
    mustResolve: { total: mustResolveTotal, passed: mustResolvePassed },
    mustAbstain: { total: mustAbstainTotal, passed: mustAbstainPassed },
    falseTarget, falseAbstain, invalidReturn, threw, mutated, byCategory, errors
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = runLayoutExam()
  console.log(JSON.stringify(report, null, 2))
  if (report.failed > 0) process.exitCode = 1
}
