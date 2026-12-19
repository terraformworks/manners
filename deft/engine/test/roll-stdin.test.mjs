import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import { MAX_ROLL_PACKET_BYTES, readRollInput } from '../replay/roll-stdin.mjs'

const sha256 = buf => createHash('sha256').update(buf).digest('hex')

function fakePng(width = 640, height = 360) {
  const b = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b, 0)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b.toString('base64')
}

function makePacket(overrides = {}) {
  const pkt = {
    request: {
      before: 180,
      after: 186,
      generation: 1,
      nonce: 'a'.repeat(32),
      digest: 'b'.repeat(64),
      ...overrides.request,
    },
    frames: overrides.frames ?? [fakePng(), fakePng()],
  }
  const raw = Buffer.from(JSON.stringify(pkt), 'utf8')
  return { pkt, raw, pin: sha256(raw) }
}

describe('replay/roll-stdin.readRollInput', () => {
  it('checks both ends of an earlier roll including the discarded proposal', async () => {
    for(const [before,after,original,allowed] of [
      [126,120,240,true], [240,234,126,true], [125,119,150,false],
      [241,235,150,false], [150,144,120,false], [150,143,180,false]
    ]){
      const {raw,pin,pkt}=makePacket({request:{before,after,original,generation:2}})
      const stream=new PassThrough()
      const pending=readRollInput(stream,pin)
      stream.end(raw)
      if(allowed)assert.deepEqual(await pending,pkt)
      else await assert.rejects(pending)
    }
  })

  it('binds a discarded proposal only to a later, different cut', async () => {
    function receive(request) {
      const { raw, pin } = makePacket({ request })
      const stream = new PassThrough()
      const pending = readRollInput(stream, pin)
      stream.end(raw)
      return pending
    }
    const correction = { original:150, generation:2 }
    assert.equal((await receive(correction)).request.original,150)
    assert.equal(Object.hasOwn((await receive({generation:2})).request,'original'),false)
    await assert.rejects(receive({ ...correction, generation:1 }))
    for(const original of [180, false, 235, 119, '150', null])
      await assert.rejects(receive({ ...correction, original }))
  })

  it('reassembles split binary chunks through EOF and validates exact raw digest', async () => {
    const { pkt, raw, pin } = makePacket()
    const stream = new PassThrough()
    const pending = readRollInput(stream, pin)

    const cuts = [0, 7, 19, 19, 64, raw.length - 5, raw.length]
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      stream.write(raw.subarray(cuts[i], cuts[i + 1]))
      await new Promise(r => setImmediate(r))
    }
    stream.end()

    assert.deepEqual(await pending, pkt)
  })

  it('preserves received bytes when a producer reuses the same backing store', async () => {
    const { pkt, raw, pin } = makePacket()
    const stream = new PassThrough()
    const pending = readRollInput(stream, pin)
    const block = Buffer.alloc(17)
    for (let offset = 0; offset < raw.length; offset += block.length) {
      const size = raw.copy(block, 0, offset, offset + block.length)
      await new Promise((resolve, reject) => {
        stream.write(block.subarray(0, size), err => err ? reject(err) : resolve())
      })
      block.fill(0)
    }
    stream.end()
    assert.deepEqual(await pending, pkt)
  })

  it('accepts an exact MAX_ROLL_PACKET_BYTES packet and rejects any byte over the cap', async () => {
    const { pkt, raw } = makePacket()
    const padded = Buffer.concat([raw, Buffer.alloc(MAX_ROLL_PACKET_BYTES - raw.length, 0x20)])
    assert.equal(padded.length, MAX_ROLL_PACKET_BYTES)
    const okStream = new PassThrough()
    const okPending = readRollInput(okStream, sha256(padded))
    okStream.end(padded)
    assert.deepEqual(await okPending, pkt)

    const overStream = new PassThrough()
    const overPending = readRollInput(overStream, 'c'.repeat(64))
    overStream.write(Buffer.alloc(1_000_000, 0x20))
    overStream.write(Buffer.alloc(1_000_000, 0x20))
    overStream.write(Buffer.alloc(1, 0x20))
    await assert.rejects(overPending, RangeError)
    assert.equal(overStream.isPaused(), true)
    assert.equal(overStream.destroyed, false)
  })

  it('rejects wrong pin, raw-byte whitespace drift, and malformed pin arguments', async () => {
    const { raw, pin } = makePacket()

    const wrongPinStream = new PassThrough()
    const p1 = readRollInput(wrongPinStream, '0'.repeat(64))
    wrongPinStream.end(raw)
    await assert.rejects(p1, /Unrecognized preview packet/)

    const driftStream = new PassThrough()
    const p2 = readRollInput(driftStream, pin)
    driftStream.end(Buffer.concat([raw, Buffer.from('\n')]))
    await assert.rejects(p2, /Unrecognized preview packet/)

    for (const badPin of ['', 'short', 'g'.repeat(64), 'A'.repeat(64), null, undefined]) {
      await assert.rejects(() => readRollInput(new PassThrough(), badPin), TypeError)
    }
  })

  it('rejects empty, truncated, schema-invalid, prematurely closed, and non-binary streams', async () => {
    const empty = new PassThrough()
    const pEmpty = readRollInput(empty, 'a'.repeat(64))
    empty.end()
    await assert.rejects(pEmpty, /Empty roll packet/)

    const { raw } = makePacket()
    const trunc = raw.subarray(0, 25)
    const truncStream = new PassThrough()
    const pTrunc = readRollInput(truncStream, sha256(trunc))
    truncStream.end(trunc)
    await assert.rejects(pTrunc, SyntaxError)

    const badSchema = makePacket({ request: { after: 187 } })
    const badSchemaStream = new PassThrough()
    const pSchema = readRollInput(badSchemaStream, badSchema.pin)
    badSchemaStream.end(badSchema.raw)
    await assert.rejects(pSchema, assert.AssertionError)

    const badDims = makePacket({ frames: [fakePng(640, 360), fakePng(320, 180)] })
    const badDimsStream = new PassThrough()
    const pDims = readRollInput(badDimsStream, badDims.pin)
    badDimsStream.end(badDims.raw)
    await assert.rejects(pDims, assert.AssertionError)

    const closed = new PassThrough()
    const pClosed = readRollInput(closed, 'a'.repeat(64))
    closed.write(raw.subarray(0, 10))
    closed.destroy()
    await assert.rejects(pClosed, /closed before EOF/)

    const strStream = new PassThrough()
    strStream.setEncoding('utf8')
    const pStr = readRollInput(strStream, 'a'.repeat(64))
    strStream.write(raw.toString('utf8'))
    await assert.rejects(pStr, /Binary chunk required/)

    await assert.rejects(() => readRollInput(new PassThrough({ objectMode: true }), 'a'.repeat(64)), TypeError)
  })

  it('propagates stream errors and honors pre-aborted and in-flight AbortSignal', async () => {
    const { raw, pin } = makePacket()

    const errStream = new PassThrough()
    const pErr = readRollInput(errStream, pin)
    errStream.write(raw.subarray(0, 12))
    errStream.destroy(new Error('pipe broken'))
    await assert.rejects(pErr, /pipe broken/)

    const preAc = new AbortController()
    preAc.abort(new Error('pre-cancelled'))
    await assert.rejects(() => readRollInput(new PassThrough(), pin, { signal: preAc.signal }), /pre-cancelled/)

    const midAc = new AbortController()
    const midStream = new PassThrough()
    const pMid = readRollInput(midStream, pin, { signal: midAc.signal })
    midStream.write(raw.subarray(0, 12))
    midAc.abort(new Error('mid-cancelled'))
    await assert.rejects(pMid, /mid-cancelled/)
    assert.equal(midStream.listenerCount('data'), 0)
    assert.equal(midStream.listenerCount('end'), 0)
    assert.equal(midStream.isPaused(), true)
    assert.equal(midStream.destroyed, false)
    assert.equal(getEventListeners(midAc.signal, 'abort').length, 0)
  })

  it('rejects malformed cancellation signals before attaching stream listeners', async () => {
    const stream = new PassThrough()
    const { pin } = makePacket()
    const signal = { aborted: false, throwIfAborted() {} }
    await assert.rejects(readRollInput(stream, pin, { signal }), TypeError)
    for (const event of ['data', 'end', 'error', 'close']) assert.equal(stream.listenerCount(event), 0)
  })
})
