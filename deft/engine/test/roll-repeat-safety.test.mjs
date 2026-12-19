// Adversarial checks for repeatRoll and verifyRoll (CU lead brief, 13 Dec 2026).
// Every bundle is synthetic and built here, independently of roll-link.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repeatRoll, verifyRoll } from '../replay/verify-roll.mjs'

const sha = text => createHash('sha256').update(text).digest('hex')
const TRACKS = ['Ridge followed by Afterglow', 'Fixed music']
const BRIEFS = { [-6]: 'Bring Afterglow in 200 ms sooner.', 6: 'Let Ridge linger 200 ms longer.' }
const LIVE = 'f0'.repeat(16)

// The transport reads only a 640x360 PNG header. Blender owns the pixels.
const header = Buffer.alloc(24)
header.write('89504e470d0a1a0a0000000d49484452', 'hex')
header.writeUInt32BE(640, 16)
header.writeUInt32BE(360, 20)
const STILL = header.toString('base64')

// The live question the Air would ask on a fresh selection. It never derives from the evidence.
const ask = (delta = -6, change = {}) => ({ nonce: LIVE, cut: 201, fps: 30, total: 360,
  tracks: [...TRACKS], request: BRIEFS[delta], ...change })

function parts({ cut = 150, delta = -6, seed = 'a', planner = true, original, reusedFrom } = {}) {
  const hex = (label, size) => sha(seed + label).slice(0, size)
  const after = cut + delta
  const corrected = original !== undefined
  const generation = corrected ? 2 : 1
  const request = { nonce: hex('screen', 32), digest: hex('digest', 64), generation, before: cut, after,
    ...(corrected ? { original } : {}) }
  const decision = { action: 'preview', next: after }
  const proposal = planner
    ? { question: ask(delta, { nonce: hex('plan', 32), cut }), decision: { ...decision }, relayMs: 41.5,
        ...(reusedFrom ? { reusedFrom } : {}) }
    : undefined
  const result = {
    originalPreserved: true, sequenceVerified: true, wrongCutRejected: true, previewReadOnly: true,
    editDispatched: true, generation, delta, control: { split: cut }, check: { split: after },
    screen: { matched: true, currentCut: cut, proposedCut: after, frame: Math.min(cut, after) },
    decode: { pass: true, frames: 360, split: after, errors: [] },
    timeline: { pass: true, expectedFrames: 360, actualFrames: 360, mismatches: 0, details: [] },
    frozenControl: { pass: false, expectedFrames: 360, actualFrames: 360, mismatches: 1,
      details: [{ frame: 72, expected: [1, 72], observed: [1, 71], reason: 'wrong source frame' }] },
    ...(corrected
      ? { correctedPreserved: true, correction: { original, supersededTarget: original + delta,
          corrected: cut, proposed: after, generation, source: 'corrected.blend', rearmed: true,
          originalSha256: hex('original', 64), correctedSha256: hex('corrected', 64) } }
      : {}),
  }
  // proposal goes into the screen packet, reportProposal into the Air report.
  return { request, decision, proposal, reportProposal: proposal, result,
    receipt: { before: cut, after, delta, frames: 360, originalPreserved: true, correctedPreserved: corrected },
    reply: { ...request, status: 'previewed', revision: 0, visible: true } }
}

// Hash the pieces the way a real run chains them, so a tampered part is still internally consistent.
function seal(p) {
  const carry = (body, proposal) => (proposal === undefined ? body : { ...body, proposal })
  const screen = JSON.stringify(carry({ request: p.request, frames: [STILL, STILL] }, p.proposal)) + '\n'
  const packetSha256 = sha(screen)
  const receipt = JSON.stringify({ receipt: p.receipt, frames: [STILL, STILL], packetSha256 })
  const report = { ...p.result, screen: { ...p.result.screen, packetSha256 }, receiptSha256: sha(receipt) }
  return { result: JSON.stringify(carry(report, p.reportProposal), null, 2), screen, receipt,
    reply: JSON.stringify(p.reply) + '\n',
    display: JSON.stringify({ packetSha256, decision: p.decision }) + '\n' }
}

function stage(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'roll-repeat-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name + '.json'), text, { flag: 'wx', mode: 0o600 })
  }
  return dir
}

function forge(t, options, tamper = () => {}) {
  const p = parts(options)
  tamper(p)
  const files = seal(p)
  return { p, files, pin: sha(files.result), dir: stage(t, files) }
}

// The audit and the repeat must refuse the same bundle for the same reason.
function refuses(dir, pin, reason, label) {
  assert.throws(() => verifyRoll(dir, pin), reason, label)
  assert.throws(() => repeatRoll(dir, pin, ask()), reason, label)
}

describe('repeatRoll and verifyRoll under adversarial evidence', () => {
  it('re-derives the audited direction at a fresh cut and echoes only the live nonce', t => {
    for (const delta of [-6, 6]) {
      const { files, pin, dir } = forge(t, { delta, cut: 174 })
      const audit = verifyRoll(dir, pin)
      assert.deepEqual(audit, { before: 174, after: 174 + delta, frames: 360 })
      const edge = delta < 0 ? 120 : 240
      // The original cut again, the last cut that still fits, and the opposite limit.
      for (const cut of [174, edge - delta, 360 - edge]) {
        assert.deepEqual(repeatRoll(dir, pin, ask(delta, { cut })),
          { action: 'preview', next: cut + audit.after - audit.before, nonce: LIVE })
      }
      assert.throws(() => repeatRoll(dir, pin, ask(delta, { cut: edge })), /outside the available handles/)
      assert.throws(() => repeatRoll(dir, pin, ask(-delta)), /Changed planning context/)
      for (const [name, text] of Object.entries(files)) {
        assert.equal(readFileSync(join(dir, name + '.json'), 'utf8'), text, name + ' changed')
      }
    }
  })

  it('audits scripted, corrected and reused runs but never repeats from them', t => {
    const source = 'd'.repeat(64)
    for (const options of [{ planner: false }, { planner: false, original: 180 }, { reusedFrom: source }]) {
      const { pin, dir } = forge(t, options)
      assert.deepEqual(verifyRoll(dir, pin), { before: 150, after: 144, frames: 360 })
      assert.throws(() => repeatRoll(dir, pin, ask()), /first-hand planner decision/)
    }
    // Dropping the marker on one side, or attaching a decision to a superseded preview, launders nothing.
    const strip = ({ reusedFrom, ...rest }) => rest
    for (const [options, tamper, reason] of [
      [{ reusedFrom: source }, p => { p.reportProposal = strip(p.proposal) }, /Different planner evidence/],
      [{ reusedFrom: source }, p => { p.proposal = strip(p.proposal) }, /Different planner evidence/],
      [{ original: 180 }],
      [{}, p => { p.request.generation = p.reply.generation = p.result.generation = 2 }],
    ]) {
      const { pin, dir } = forge(t, options, tamper)
      refuses(dir, pin, reason)
    }
  })

  it('rejects each stale file from a twin run at the same generation, cut and brief', t => {
    const a = forge(t, { seed: 'a' })
    const b = forge(t, { seed: 'b' })
    for (const run of [a, b]) {
      assert.deepEqual(repeatRoll(run.dir, run.pin, ask()), { action: 'preview', next: 195, nonce: LIVE })
    }
    const reasons = { result: /Unrecognized report/, screen: /Unrecognized preview packet/,
      receipt: /Unrecognized preview packet/, display: /Display for another preview/, reply: /Unmatched roll/ }
    for (const [name, reason] of Object.entries(reasons)) {
      assert.notEqual(a.files[name], b.files[name])
      refuses(stage(t, { ...a.files, [name]: b.files[name] }), a.pin, reason, name)
    }
    refuses(b.dir, a.pin, /Unrecognized report/)
  })

  it('rejects a wrong display, receipt or report decision even when every hash lines up', t => {
    const cases = [
      [p => { p.decision.next = p.request.before + 6 }, /Different displayed proposal/],
      [p => { p.decision = { action: 'hold', next: null } }, /Different displayed proposal/],
      [p => { p.decision.next = String(p.decision.next) }, /Different displayed proposal/],
      [p => { p.decision.shown = true }, /Different displayed proposal/],
      [p => { p.receipt.originalPreserved = false }, /Invalid post-edit summary/],
      [p => { p.receipt.frames = 359 }, /Invalid post-edit summary/],
      [p => { p.receipt.verifiedBy = 'air' }, /Invalid post-edit summary/],
      [p => { p.receipt.correctedPreserved = true }, /Unmatched roll/],
      [p => { p.receipt.after = p.receipt.before + 6; p.receipt.delta = 6 }, /Unmatched roll/],
      [p => { p.receipt.before += 6; p.receipt.after += 6 }, /Unmatched roll/],
      [p => { p.reportProposal = { ...p.proposal, decision: { action: 'preview', next: p.request.before + 6 } } },
        /Different planner evidence/],
      [p => { p.reportProposal = { ...p.proposal, relayMs: p.proposal.relayMs + 1 } }, /Different planner evidence/],
    ]
    cases.forEach(([tamper, reason], index) => {
      const { pin, dir } = forge(t, {}, tamper)
      refuses(dir, pin, reason, 'forgery ' + index)
    })
  })

  it('rejects evidence bytes altered after the report was pinned', t => {
    const { files, pin } = forge(t)
    const cases = [
      // A first-wins reader would see the hold. The last key wins here, so the record must be canonical.
      [{ display: files.display.replace('{', '{"decision":{"action":"hold","next":null},') }, /Malformed browser record/],
      [{ display: files.display.replace('"next":144', '"next":144.0') }, /Malformed browser record/],
      [{ display: files.display.trimEnd() }, /Malformed browser record/],
      [{ receipt: files.receipt.replace('"correctedPreserved":false', '"correctedPreserved":true') },
        /Unrecognized preview packet/],
      [{ receipt: files.receipt.replace('"frames":360', '"frames": 360') }, /Unrecognized preview packet/],
      [{ reply: '' }, /Invalid file/],
    ]
    cases.forEach(([change, reason], index) => {
      const [name] = Object.keys(change)
      assert.notEqual(change[name], files[name])
      refuses(stage(t, { ...files, ...change }), pin, reason, 'bytes ' + index)
    })
  })

  it('treats the live question as hostile data', t => {
    const { p, pin, dir } = forge(t)
    const good = ask()
    // Valid on the first read, different on every later read.
    const flip = (key, first, later) => {
      let reads = 0
      return Object.defineProperty({ ...good }, key, { enumerable: true, get: () => (reads++ ? later : first) })
    }
    const hostile = [
      null, undefined, JSON.stringify(good), [good], Object.entries(good),
      Object.create(good), Object.assign(Object.create(null), good), Object.assign(new (class Question {})(), good),
      JSON.parse(JSON.stringify(good).replace('{', '{"__proto__":{"apply":true},')),
      { ...good, [Symbol('apply')]: true },
      flip('cut', 201, 150), flip('cut', 201, 240), flip('nonce', LIVE, p.proposal.question.nonce),
      ...[LIVE.toUpperCase(), LIVE.slice(1), LIVE + '0', LIVE + '\n', ' ' + LIVE, new String(LIVE), [LIVE], 0]
        .map(nonce => ({ ...good, nonce })),
      ...['201', 201.5, NaN, Infinity, 2 ** 53, -201, null, undefined, 201n, [201], { valueOf: () => 201 }]
        .map(cut => ({ ...good, cut })),
      ...[
        { tracks: [...TRACKS, 'Applied'] }, { tracks: { 0: TRACKS[0], 1: TRACKS[1], length: 2 } },
        { tracks: TRACKS.join() }, { request: good.request.toLowerCase() }, { request: [good.request] },
        { fps: '30' }, { total: 361 }, { next: 240 }, { decision: { action: 'preview', next: 240 } },
        { action: 'apply' }, { reusedFrom: pin }, { original: 150 },
      ].map(change => ({ ...good, ...change })),
    ]
    hostile.forEach((question, index) => {
      assert.throws(() => repeatRoll(dir, pin, question), 'hostile question ' + index)
    })
    // The table fails on the questions alone: the same evidence still answers an honest one.
    assert.deepEqual(good, ask())
    assert.deepEqual(repeatRoll(dir, pin, good), { action: 'preview', next: 195, nonce: LIVE })
  })

  it('fails closed on a loose pin or a padded report', t => {
    const { files, pin, dir } = forge(t)
    for (const loose of [pin.toUpperCase(), pin + '\n', pin.slice(1), Buffer.from(pin, 'hex'), undefined]) {
      refuses(dir, loose, /Unrecognized report/)
    }
    // Still valid JSON with a matching hash, but beyond the 64 KiB report limit.
    const padded = files.result + ' '.repeat(64 * 1024)
    refuses(stage(t, { ...files, result: padded }), sha(padded), /Invalid file/)
  })

  it('refuses an evidence file that is a link to valid bytes', t => {
    const { files, pin, dir } = forge(t)
    const { display, ...rest } = files
    const linked = stage(t, rest)
    try {
      symlinkSync(join(dir, 'display.json'), join(linked, 'display.json'))
    } catch {
      return t.skip('symbolic links unavailable')
    }
    refuses(linked, pin, /Invalid file/)
  })

  it('treats the earlier screen exchange nonce as stale too', t => {
    const { p, pin, dir } = forge(t)
    assert.throws(() => repeatRoll(dir, pin, ask(-6, { nonce: p.request.nonce })))
  })
})
