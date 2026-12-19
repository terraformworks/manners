import { decodeRollPacket } from './screen-roll.mjs'

export const MAX_ROLL_PACKET_BYTES = 2_000_000
const PIN_RE = /^[0-9a-f]{64}$/

export async function readRollInput(stream, pin, { signal } = {}) {
  if (!stream || typeof stream.on !== 'function' || typeof stream.off !== 'function') {
    throw new TypeError('Readable stream required')
  }
  if (stream.readableObjectMode) throw new TypeError('Binary stream required')
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new TypeError('Valid 64-hex pin required')
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new TypeError('Invalid AbortSignal')
  }
  signal?.throwIfAborted()
  if (stream.readableEnded) throw Error('Empty roll packet')
  if (stream.destroyed) throw Error('Roll packet stream closed before EOF')

  const raw = await new Promise((resolve, reject) => {
    // Snapshot each chunk at delivery. A producer can reuse its backing store,
    // and many tiny writes must not accumulate an unbounded list of views.
    const bytes = Buffer.alloc(MAX_ROLL_PACKET_BYTES)
    let total = 0
    let done = false

    const finish = (fn, value) => {
      if (done) return
      done = true
      stream.off('data', onData)
      stream.off('end', onEnd)
      stream.off('error', onError)
      stream.off('close', onClose)
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }

    const onData = chunk => {
      if (!(chunk instanceof Uint8Array)) {
        stream.pause?.()
        return finish(reject, new TypeError('Binary chunk required'))
      }
      if (chunk.byteLength > MAX_ROLL_PACKET_BYTES - total) {
        stream.pause?.()
        return finish(reject, new RangeError(`Roll packet exceeds ${MAX_ROLL_PACKET_BYTES} bytes`))
      }
      bytes.set(chunk, total)
      total += chunk.byteLength
    }

    const onEnd = () => {
      if (total === 0) return finish(reject, Error('Empty roll packet'))
      finish(resolve, bytes.subarray(0, total))
    }

    const onError = err => finish(reject, err)
    const onClose = () => finish(reject, Error('Roll packet stream closed before EOF'))
    const onAbort = () => {
      stream.pause?.()
      finish(reject, signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }

    stream.on('data', onData)
    stream.on('end', onEnd)
    stream.on('error', onError)
    stream.on('close', onClose)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

  signal?.throwIfAborted()
  return decodeRollPacket(raw, pin)
}
