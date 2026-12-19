import { isDeepStrictEqual } from 'node:util'
import { interpret } from '../browser/intent.mjs'

// Exact synthetic cases from media/roll_brief.py. The examiner supplies the request.
export const REQUESTS = Object.freeze({
  linger: 'Hold the first shot a fifth of a second longer. Keep the music fixed. Save a copy.',
  sooner: 'Bring Afterglow in 200 ms sooner. Leave the music alone and save a copy.',
})

const studio = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/\?studio=1$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/

// Return evidence only. The receiving examiner independently pins the bytes
// and the case and decides whether to authorize a new edit.
export function buildHandoff(evidence) {
  const { before, preview, after, request } = evidence ?? {}
  const delta = request === REQUESTS.linger ? 6 : request === REQUESTS.sooner ? -6 : null
  if (delta === null || interpret(request, 30) !== delta) return null

  const { url, generation, lockedDigest } = before ?? {}
  const match = typeof url === 'string' && studio.exec(url)
  if (!match || Number(match[1]) > 65535 || match[1] === '80' ||
      typeof generation !== 'string' || !uuid.test(generation) ||
      typeof lockedDigest !== 'string' || !digest.test(lockedDigest)) return null

  const snapshot = (split, revision) => ({
    url, generation, app: 'Cutroom', surface: 'rough-cut', visible: true, locked: false,
    revision, split, total: 360, firstEnd: split, secondStart: split, rendered: split, lockedDigest,
  })
  const next = 180 + delta
  if (!isDeepStrictEqual(before, snapshot(180, 0)) ||
      !isDeepStrictEqual(after, snapshot(next, 1))) return null

  const first = Math.min(180, next)
  const still = cut => ({
    label: (first < cut ? 'Ridge' : 'Afterglow') + ' at frame ' + first,
    cool: first < cut,
  })
  if (!isDeepStrictEqual(preview, {
    request, span: [first, first + 6], stills: [still(180), still(next)], apply: true,
  })) return null

  // Fixed ASCII briefs and bounded identifiers keep the UTF-8 JSON under 2048 bytes.
  return {
    version: 1, generation, revision: 1, before: 180, after: next,
    fps: 30, total: 360, request, waveformSha256: lockedDigest,
  }
}
