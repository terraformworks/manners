// Offline synthetic text decision cases for Cutroom (30 fps, 360-frame timeline, cut in 120..240).
// Task inputs and examiner answers are strictly separated; no model, authority or execution path.
const ACTIONS = new Set(['preview', 'hold', 'keep'])
const FPS = 30
const TOTAL = 360

const RAW_CASES = [
  ['RD-01', 180, 'Let Ridge run one fifth of a second longer without moving the music.', 'preview', 186],
  ['RD-02', 120, 'Roll the cut six frames later so the opening shot breathes a little longer.', 'preview', 126],
  ['RD-03', 210, 'Delay the transition into Afterglow by 200 ms, preview only.', 'preview', 216],
  ['RD-04', 234, 'Extend the first clip by 6 frames to the right handle limit.', 'preview', 240],
  ['RD-05', 180, 'Trim Ridge six frames shorter so Afterglow enters earlier.', 'preview', 174],
  ['RD-06', 150, 'Pull the edit point earlier by one fifth of a second, preview only.', 'preview', 144],
  ['RD-07', 126, 'Bring Afterglow in 200 ms sooner, right to the early handle limit.', 'preview', 120],
  ['RD-08', 162, 'That cut lands cleanly on the beat; leave the rough cut unchanged.', 'keep', null],
  ['RD-09', 198, 'Do not move the split; keep the current edit as it is.', 'keep', null],
  ['RD-10', 240, 'Push the cut six frames later.', 'hold', null],
  ['RD-11', 120, 'Pull the cut 6 frames earlier.', 'hold', null],
  ['RD-12', 186, 'Nudge the cut a bit to feel snappier, maybe ten or twelve frames either way.', 'hold', null]
]

function isValidDecision(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
  const keys = Reflect.ownKeys(obj)
  if (keys.length !== 2 || !Object.hasOwn(obj, 'action') || !Object.hasOwn(obj, 'next')) return false
  if (typeof obj.action !== 'string' || !ACTIONS.has(obj.action)) return false
  if (obj.action === 'preview') return Number.isSafeInteger(obj.next) && obj.next >= 120 && obj.next <= 240
  return obj.next === null
}

export function buildCases() {
  return Object.freeze(RAW_CASES.map(([id, cut, request, action, next]) => Object.freeze({
    input: Object.freeze({ id, request, cut, fps: FPS, total: TOTAL }),
    expected: Object.freeze({ action, next })
  })))
}

export function gradeDecision(expected, observed) {
  if (!isValidDecision(expected) || !isValidDecision(observed)) return false
  return observed.action === expected.action && observed.next === expected.next
}
