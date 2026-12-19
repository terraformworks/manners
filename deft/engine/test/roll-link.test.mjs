import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matchesRollLink } from '../replay/roll-link.mjs'
import { verifyRoll, repeatRoll } from '../replay/verify-roll.mjs'

function makeFixture({ before = 180, delta = 6, generation = 1, original } = {}) {
  const after = before + delta
  const corrected = original !== undefined
  const request = {
    before, after, generation,
    nonce: 'a'.repeat(32),
    digest: 'b'.repeat(64),
    ...(corrected ? { original } : {}),
  }
  const decision = { action: 'preview', next: after }
  const reply = { ...request, status: 'previewed', revision: 0, visible: true }
  const result = {
    originalPreserved: true,
    sequenceVerified: true,
    wrongCutRejected: true,
    previewReadOnly: true,
    editDispatched: true,
    generation,
    delta,
    control: { split: before, frames: {} },
    check: { split: after, frames: {} },
    screen: {
      matched: true,
      packetSha256: 'c'.repeat(64),
      currentCut: before,
      proposedCut: after,
      frame: Math.min(before, after),
    },
    decode: { pass: true, frames: 360, split: after, errors: [] },
    timeline: { pass: true, expectedFrames: 360, actualFrames: 360, mismatches: 0, details: [] },
    frozenControl: { pass: false, expectedFrames: 360, actualFrames: 360, mismatches: 1,
      details: [{frame: 72, expected: [1,72], observed: [1,71], reason: 'wrong source frame'}] },
    receiptSha256: 'd'.repeat(64),
    ...(corrected
      ? {
          correctedPreserved: true,
          correction: {
            original,
            supersededTarget: original + delta,
            corrected: before,
            proposed: after,
            generation,
            source: 'corrected.blend',
            rearmed: true,
            originalSha256: '1'.repeat(64),
            correctedSha256: '2'.repeat(64),
          },
        }
      : {}),
  }
  const receipt = {
    before, after, delta, frames: 360,
    originalPreserved: true,
    correctedPreserved: corrected,
  }
  return { request, decision, reply, result, receipt }
}

describe('replay/roll-link.matchesRollLink', () => {
  it('accepts matching uncorrected and corrected forward/backward rolls', () => {
    for (const cfg of [
      { before: 180, delta: 6, generation: 1 },
      { before: 180, delta: -6, generation: 1 },
      { before: 192, delta: 6, generation: 2, original: 180 },
      { before: 168, delta: -6, generation: 3, original: 180 },
    ]) {
      const { request, decision, reply, result, receipt } = makeFixture(cfg)
      assert.equal(matchesRollLink(request, decision, reply, result, receipt), true)
    }
  })

  it('rejects keep/hold/extra-key decisions and wrong cut direction', () => {
    const f = makeFixture({ before: 180, delta: 6 })
    assert.equal(matchesRollLink(f.request, { action: 'keep', next: 186 }, f.reply, f.result, f.receipt), false)
    assert.equal(matchesRollLink(f.request, { action: 'hold', next: 186 }, f.reply, f.result, f.receipt), false)
    assert.equal(matchesRollLink(f.request, { action: 'preview', next: 174 }, f.reply, f.result, f.receipt), false)
    assert.equal(matchesRollLink(f.request, { action: 'preview', next: 186, extra: 1 }, f.reply, f.result, f.receipt), false)

    const back = makeFixture({ before: 180, delta: -6 })
    assert.equal(matchesRollLink(f.request, f.decision, f.reply, back.result, back.receipt), false)
  })

  it('rejects cancelled, altered, swapped, or stale replies', () => {
    const f = makeFixture({ before: 180, delta: 6, generation: 2, original: 174 })
    const badReplies = [
      { ...f.reply, status: 'cancelled', visible: false },
      { ...f.reply, revision: 1 },
      { ...f.reply, visible: false },
      { ...f.reply, nonce: 'f'.repeat(32) },
      { ...f.reply, digest: 'e'.repeat(64) },
      { ...f.reply, generation: 1 },
      { ...f.reply, original: 168 },
      { ...f.reply, extra: true },
    ]
    for (const reply of badReplies) {
      assert.equal(matchesRollLink(f.request, f.decision, reply, f.result, f.receipt), false)
    }
  })

  it('rejects held results, un-rearmed corrections, screen mismatches, and incomplete 360 exports', () => {
    const corr = makeFixture({ before: 192, delta: 6, generation: 2, original: 180 })
    const mutators = [
      r => { r.status = 'held' },
      r => { r.editDispatched = false },
      r => { r.generation = 3 },
      r => { r.delta = -6 },
      r => { r.control.split = 190 },
      r => { r.check.split = 196 },
      r => { r.screen.matched = false },
      r => { r.screen.frame = 198 },
      r => { r.correction.rearmed = false },
      r => { r.correction.original = 186 },
      r => { r.correction.correctedSha256 = r.correction.originalSha256 },
      r => { r.correctedPreserved = false },
      r => { r.decode.frames = 359 },
      r => { r.decode.errors = ['gap'] },
      r => { r.timeline.mismatches = 1 },
      r => { r.timeline.actualFrames = 359 },
      r => { r.frozenControl.pass = true },
      r => { r.frozenControl.details = [] },
      r => { r.frozenControl.details[0].observed = [1,70] },
      r => { r.frozenControl.details[0].expected = [2,72] },
      r => { delete r.receiptSha256 },
    ]
    for (const mutate of mutators) {
      const f = makeFixture({ before: 192, delta: 6, generation: 2, original: 180 })
      mutate(f.result)
      assert.equal(matchesRollLink(f.request, f.decision, f.reply, f.result, f.receipt), false)
    }
    assert.equal(matchesRollLink(corr.request, corr.decision, corr.reply, corr.result, corr.receipt), true)
  })

  it('rejects mixed runs and wrapped or mismatched inner receipts', () => {
    const plain = makeFixture({ before: 180, delta: 6, generation: 1 })
    const corr = makeFixture({ before: 180, delta: 6, generation: 2, original: 174 })

    // Mixing uncorrected request/reply with corrected result or receipt (and vice versa)
    assert.equal(matchesRollLink(plain.request, plain.decision, plain.reply, corr.result, corr.receipt), false)
    assert.equal(matchesRollLink(corr.request, corr.decision, corr.reply, plain.result, plain.receipt), false)
    assert.equal(matchesRollLink(plain.request, plain.decision, plain.reply, plain.result, corr.receipt), false)
    assert.equal(matchesRollLink(corr.request, corr.decision, corr.reply, corr.result, plain.receipt), false)

    // Outer packet wrapper instead of inner receipt must fail
    assert.equal(matchesRollLink(plain.request, plain.decision, plain.reply, plain.result, { receipt: plain.receipt, frames: [] }), false)
    // Mutated inner receipt fields
    assert.equal(matchesRollLink(plain.request, plain.decision, plain.reply, plain.result, { ...plain.receipt, after: 174, delta: -6 }), false)
    assert.equal(matchesRollLink(plain.request, plain.decision, plain.reply, plain.result, { ...plain.receipt, frames: 359 }), false)
  })
})

function files(nonce, proposal) {
  const f = makeFixture({ before: 150, delta: -6, ...(proposal ? {} : { generation: 2, original: 180 }) })
  f.request.nonce = f.reply.nonce = nonce.repeat(32)
  // Only the PNG header participates in the transport test. Blender checks the pixels.
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000028000000168', 'hex').toString('base64')
  const frames = [header, header]
  if (proposal) f.result.proposal = proposal
  const screen = JSON.stringify({ request: f.request, frames, proposal }) + '\n'
  const packetSha256 = sha(screen)
  const receipt = JSON.stringify({ receipt: f.receipt, frames, packetSha256 })
  f.result.screen.packetSha256 = packetSha256
  f.result.receiptSha256 = sha(receipt)
  return { screen, receipt, result: JSON.stringify(f.result), reply: JSON.stringify(f.reply) + '\n',
    display: JSON.stringify({ packetSha256, decision: f.decision }) + '\n' }
}

const sha = s => createHash('sha256').update(s).digest('hex')

function bundle(t, run) {
  const dir = mkdtempSync(join(tmpdir(), 'roll-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, bytes] of Object.entries(run)) {
    writeFileSync(join(dir, name + '.json'), bytes, { flag: 'wx', mode: 0o600 })
  }
  return dir
}

function audit(t, run, pin = sha(run.result)) {
  return verifyRoll(bundle(t, run), pin)
}

describe('offline roll audit', () => {
  it('reuses only a verified relative move on a fresh, otherwise identical question', t => {
    const question = { nonce: 'e'.repeat(32), cut: 150, fps: 30, total: 360,
      tracks: ['Ridge followed by Afterglow', 'Fixed music'], request: 'Bring Afterglow in 200 ms sooner.' }
    const proposal = { question, decision: { action: 'preview', next: 144 }, relayMs: 10 }
    const run = files('a', proposal)
    const dir = bundle(t, run)
    const pin = sha(run.result)
    const live = { ...question, cut: 215, nonce: 'f'.repeat(32) }
    assert.deepEqual(repeatRoll(dir, pin, live), { action: 'preview', next: 209, nonce: live.nonce })
    for (const change of [
      { nonce: question.nonce }, { nonce: '' }, { cut: 125 }, { cut: 241 }, { cut: 151.5 },
      { request: question.request + ' ' }, { tracks: question.tracks.toReversed() },
      { fps: 60 }, { total: 300 }, { apply: true }
    ]) assert.throws(() => repeatRoll(dir, pin, { ...live, ...change }))
    assert.throws(() => repeatRoll(dir, '0'.repeat(64), live))
    for (const invalid of [
      files('a'), files('a', { ...proposal, reusedFrom: pin }),
      { ...run, reply: run.reply.replace('previewed', 'cancelled') },
      { ...run, receipt: run.receipt + ' ' }
    ]) assert.throws(() => repeatRoll(bundle(t, invalid), sha(invalid.result), live))
  })

  it('matches planner evidence to the exact visible cut, target and final report', t => {
    const question = { nonce: 'e'.repeat(32), cut: 150, fps: 30, total: 360,
      tracks: ['Ridge followed by Afterglow', 'Fixed music'], request: 'Bring Afterglow in 200 ms sooner.' }
    const decision = { action: 'preview', next: 144 }
    const proposal = { question, decision, relayMs: 10 }
    const run = files('a', proposal)
    assert.deepEqual(audit(t, run), { before: 150, after: 144, frames: 360 })
    for (const change of [
      { question: { ...question, cut: 149 } }, { question: { ...question, nonce: 'a'.repeat(32) } },
      { decision: { action: 'hold' } }, { decision: { ...decision, next: 156 } },
      { decision: { ...decision, save: true } }, { relayMs: -1 }, { relayMs: 120001 }
    ]) assert.throws(() => audit(t, files('a', { ...proposal, ...change })))
    for (const replacement of [undefined, { ...proposal, question: { ...question, nonce: 'b'.repeat(32) } }]) {
      const result = JSON.stringify({ ...JSON.parse(run.result), proposal: replacement })
      assert.throws(() => audit(t, { ...run, result }), /Different planner evidence/)
    }
  })

  it('rejects each swapped file and a whole replacement at identical cuts', t => {
    const a = files('a'), b = files('b')
    for (const run of [a, b]) assert.deepEqual(audit(t, run), { before: 150, after: 144, frames: 360 })
    for (const name of Object.keys(a)) {
      assert.throws(() => audit(t, { ...a, [name]: b[name] }, sha(a.result)), undefined, name)
    }
    assert.throws(() => audit(t, b, sha(a.result)), /Unrecognized report/)
    assert.throws(() => audit(t, { ...a, result: b.result, receipt: b.receipt }), /Unrecognized preview/)
  })

  it('requires the receipt to identify the exact preview even with a valid receipt hash', t => {
    const run = files('a')
    for (const packetSha256 of [undefined, 'c'.repeat(64)]) {
      const receipt = JSON.stringify({ ...JSON.parse(run.receipt), packetSha256 })
      const result = JSON.stringify({ ...JSON.parse(run.result), receiptSha256: sha(receipt) })
      assert.throws(() => audit(t, { ...run, receipt, result }), /Receipt for another preview/)
    }
  })

  it('refuses malformed, duplicate, oversized, held or missing browser evidence', t => {
    const run = files('a')
    const { display, reply, ...noBrowser } = run
    assert.throws(() => audit(t, noBrowser))
    for (const bad of [
      { reply: reply.replace('{', '{"status":"cancelled",') },
      { reply: reply.replace('previewed', 'cancelled') },
      { reply: ' '.repeat(2049) },
      { display: display.replace('preview', 'hold') },
      { display: display.replace('144', '156') },
      { screen: run.screen.trimEnd() },
      { receipt: run.receipt + '\n' }
    ]) assert.throws(() => audit(t, { ...run, ...bad }))
  })
})
