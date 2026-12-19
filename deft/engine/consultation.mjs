// A bounded, read-only planner interface. Only the fixture executor can write.
// Model responses supply copy and a frame-local proposal, never executable code.
import { randomBytes, randomInt } from 'node:crypto'

const UNSAFE_RE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u
const DEFAULT_REQUEST =
  'Explain this cut. I want Ridge to stay one fifth of a second longer without moving the music. Preview the change on this practice copy.'
const MIN_SPLIT = 120
const MAX_SPLIT = 240
const PREVIEW_DELTA = 6
const MAX_REQUEST_LEN = 240

const mark = () => randomBytes(5).toString('hex')

function parseRequest(options, delta) {
  if (options === undefined) return DEFAULT_REQUEST
  if (options === null || typeof options !== 'object' || Array.isArray(options))
    throw Error('Invalid consultation options')
  if (options.request === undefined) return delta > 0 ? DEFAULT_REQUEST :
    'Preview bringing Afterglow in one fifth of a second sooner, keeping the music fixed.'
  const { request } = options
  if (typeof request !== 'string' || UNSAFE_RE.test(request))
    throw Error('Invalid request brief')
  const trimmed = request.trim()
  if (!trimmed || request.length > MAX_REQUEST_LEN)
    throw Error('Invalid request brief')
  return trimmed
}

export function observation(scene, elements, options) {
  const delta = options?.delta === undefined ? PREVIEW_DELTA : options.delta
  if (!Number.isSafeInteger(delta) || Math.abs(delta) !== PREVIEW_DELTA) throw Error('Invalid roll')
  const direction = delta < 0 ? 'earlier' : 'later'
  if (scene?.app !== 'Cutroom' || scene.surface !== 'rough-cut' || scene.locked !== false ||
      scene.total !== 360 || !Number.isSafeInteger(scene.revision) || scene.revision < 0 ||
      typeof scene.generation !== 'string' || !scene.generation.trim() ||
      !Number.isSafeInteger(scene.split) || scene.split < MIN_SPLIT || scene.split > MAX_SPLIT ||
      scene.split + delta < MIN_SPLIT || scene.split + delta > MAX_SPLIT)
    throw Error('Unqualified fixture')
  if (!Array.isArray(elements)) throw Error('Incomplete controls')
  // Hold immutable comparison values even if the caller updates its objects in place.
  const captured = { ...scene }
  const controls = elements.filter(e => e && ['earlier','later','trim','reset','play','cut'].includes(e.id))
    .map(({id,label,disabled,visible=true}) => ({id,label,disabled,visible}))
  if (new Set(controls.map(e => e.id)).size !== 6 || controls.length !== 6 ||
      controls.some(e => typeof e.label !== 'string' || !e.label.trim() || e.label.length > 96 ||
        UNSAFE_RE.test(e.label) || typeof e.disabled !== 'boolean' || typeof e.visible !== 'boolean' ||
        (!e.visible && !['play','cut'].includes(e.id)) ||
        (e.disabled && !(e.id === 'earlier' && scene.split < MIN_SPLIT + PREVIEW_DELTA) &&
                       !(e.id === 'later' && scene.split > MAX_SPLIT - PREVIEW_DELTA))))
    throw Error('Incomplete controls')
  const request = parseRequest(options,delta)
  const shuffled = controls.filter(c => c.visible && !c.disabled).map(({ id, label }) => ({ id, label, ref: mark() }))
  for (let i = shuffled.length - 1; i > 0; --i) {
    const j = randomInt(i + 1)
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  const ref = id => shuffled.find(e => e.id === id).ref
  const expectedNext = scene.split + delta
  const frame = mark()
  const input = {
    frame, fps: 30, duration: scene.total, cut: scene.split,
    tracks: ['Ridge followed by Afterglow', 'Fixed music'], circled: ref('trim'),
    controls: shuffled.map(({ ref, label }) => ({ ref, label })),
    request
  }
  // Keep the expected answer, IDs and authorization outside the observation.
  // The caller pins the direction independently of request text and model output.
  function validate(reply, live, now) {
    if (!reply || typeof reply !== 'object' || Array.isArray(reply) ||
        Object.keys(reply).sort().join(',') !== 'action,explanation,frame,next,target' ||
        reply.action !== 'preview' || reply.frame !== frame || reply.target !== ref(direction) ||
        reply.next !== expectedNext || typeof reply.explanation !== 'string' ||
        !reply.explanation.trim() || reply.explanation.length > 175 ||
        UNSAFE_RE.test(reply.explanation))
      throw Error('Proposal rejected')
    if (!live || ['app','surface','generation','revision','split','total','locked'].some(k => live[k] !== captured[k]) ||
        !Array.isArray(now) || now.length !== controls.length ||
        controls.some(e => !now.some(n => n && n.id === e.id && n.label === e.label && n.disabled === e.disabled &&
          (n.visible === undefined ? true : n.visible) === e.visible)))
      throw Error('Stale proposal')
    return { target: direction, text: reply.explanation }
  }
  return { input, validate }
}
