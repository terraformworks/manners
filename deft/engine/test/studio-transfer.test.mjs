import test from 'node:test'
import assert from 'node:assert/strict'
import { buildHandoff } from '../replay/studio-transfer.mjs'

const generation = 'd16725c3-ff81-4ff0-a729-1a5b0c7f94a1'
const waveformSha256 = 'ab12'.repeat(16)
const linger = 'Hold the first shot a fifth of a second longer. Keep the music fixed. Save a copy.'
const sooner = 'Bring Afterglow in 200 ms sooner. Leave the music alone and save a copy.'

function snapshot(split, revision) {
  return {
    url: 'http://127.0.0.1:48123/?studio=1', app: 'Cutroom', surface: 'rough-cut',
    generation, revision, split, total: 360, locked: false, visible: true,
    firstEnd: split, secondStart: split, rendered: split, lockedDigest: waveformSha256
  }
}

function evidence(request = linger) {
  const later = request === linger
  const stills = later
    ? [{ label: 'Afterglow at frame 180', cool: false }, { label: 'Ridge at frame 180', cool: true }]
    : [{ label: 'Ridge at frame 174', cool: true }, { label: 'Afterglow at frame 174', cool: false }]
  return {
    request, before: snapshot(180, 0), after: snapshot(later ? 186 : 174, 1),
    preview: { request, span: later ? [180, 186] : [174, 180], stills, apply: true }
  }
}

for (const [name, request, after] of [['linger', linger, 186], ['sooner', sooner, 174]]) {
  test(`${name} produces exactly the nine evidence fields without changing the observations`, () => {
    const input = evidence(request)
    const original = structuredClone(input)

    const result = buildHandoff(input)

    assert.deepEqual(result, {
      version: 1, generation, revision: 1, before: 180, after, fps: 30, total: 360,
      request, waveformSha256
    })
    assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 2048)
    assert.deepEqual(input, original)
  })
}

for (const [reason, change] of [
  ['unclear brief', x => { x.preview.request = x.request = 'Can you improve the timing here?' }],
  ['equivalent wording outside the named cases', x => { x.preview.request = x.request = 'Move the cut 6 frames later' }],
  ['opposite signed edit', x => { x.preview.request = x.request = sooner }],
  ['request changed after preview', x => { x.request = sooner }],
  ['wrong preview brief', x => { x.preview.request = sooner }],
  ['disabled Apply', x => { x.preview.apply = false }],
  ['hidden span', x => { x.preview.span = null }],
  ['shifted span', x => { x.preview.span = [181, 187] }],
  ['hidden canvas', x => { x.preview.stills[0] = null }],
  ['reversed canvases', x => { x.preview.stills.reverse() }],
  ['wrong frame label', x => { x.preview.stills[1].label = 'Ridge at frame 181' }],
  ['wrong canvas color', x => { x.preview.stills[0].cool = true }],
  ['hidden before', x => { x.before.visible = false }],
  ['hidden after', x => { x.after.visible = false }],
  ['locked timeline', x => { x.before.locked = x.after.locked = true }],
  ['wrong view', x => { x.before.url = x.after.url = 'http://127.0.0.1:48123/' }],
  ['non-loopback studio', x => { x.before.url = x.after.url = 'http://example.invalid/?studio=1' }],
  ['changed generation', x => { x.after.generation = 'ef1016f2-840d-49f7-903d-45fe3826dcf1' }],
  ['invalid UUID version', x => { x.before.generation = x.after.generation = generation.replace('-4ff0-', '-5ff0-') }],
  ['skipped revision', x => { x.after.revision = 2 }],
  ['changed waveform', x => { x.after.lockedDigest = 'c'.repeat(64) }],
  ['noncanonical waveform', x => { x.before.lockedDigest = x.after.lockedDigest = waveformSha256.toUpperCase() }],
  ['different initial cut', x => { x.before = snapshot(179, 0) }],
  ['different final cut', x => { x.after = snapshot(185, 1) }],
  ['render drift', x => { x.after.rendered = 180 }],
  ['clip gap', x => { x.after.secondStart = 187 }],
  ['duration drift', x => { x.after.total = 361 }]
]) {
  test(`refuses ${reason}`, () => {
    const input = evidence()
    change(input)
    assert.equal(buildHandoff(input), null)
  })
}
