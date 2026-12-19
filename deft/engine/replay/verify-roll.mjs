// Offline check only. The Air supplies the report hash over a trusted channel.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { matchesRollLink } from './roll-link.mjs'
import { decodeRollPacket, decodeRollReceipt } from './screen-roll.mjs'

function read(dir, name, limit) {
  const path = join(dir, name + '.json')
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid file')
  const bytes = readFileSync(path)
  assert.equal(bytes.length, stat.size)
  return bytes
}

// These files are always emitted by the mini as one compact JSON line.
// Enforce that representation so duplicate keys cannot override a cancellation.
function browserRecord(dir, name) {
  const bytes = read(dir, name, 2048)
  const value = JSON.parse(bytes)
  assert(bytes.equals(Buffer.from(JSON.stringify(value) + '\n')), 'Malformed browser record')
  return value
}

function checkedEvidence(dir, reportPin) {
  const bytes = read(dir, 'result', 64 * 1024)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), reportPin, 'Unrecognized report')
  const result = JSON.parse(bytes)
  const pin = result.screen.packetSha256
  const { request, proposal } = decodeRollPacket(read(dir, 'screen', 2_000_000), pin)
  assert.deepEqual(proposal, result.proposal, 'Different planner evidence')
  const packet = decodeRollReceipt(read(dir, 'receipt', 2_000_000), result.receiptSha256)
  assert.equal(packet.packetSha256, pin, 'Receipt for another preview')
  const display = browserRecord(dir, 'display')
  assert.deepEqual(Object.keys(display).sort(), ['decision', 'packetSha256'])
  assert.equal(display.packetSha256, pin, 'Display for another preview')
  if (proposal) assert.deepEqual(display.decision, proposal.decision, 'Different displayed proposal')
  const reply = browserRecord(dir, 'reply')
  assert(matchesRollLink(request, display.decision, reply, result, packet.receipt), 'Unmatched roll')
  return { request, proposal, frames: packet.receipt.frames }
}

export function verifyRoll(dir, reportPin) {
  const { request, frames } = checkedEvidence(dir, reportPin)
  return { before: request.before, after: request.after, frames }
}

// Reuse one verified relative move, never a saved destination or a browser reply.
export function repeatRoll(dir, reportPin, question) {
  const { request, proposal } = checkedEvidence(dir, reportPin)
  assert(proposal && !Object.hasOwn(proposal, 'reusedFrom'), 'Expected a first-hand planner decision')
  const { cut, nonce } = question
  assert.match(nonce, /^[0-9a-f]{32}$/)
  assert.notEqual(nonce, proposal.question.nonce)
  assert.notEqual(nonce, request.nonce)
  assert(Number.isSafeInteger(cut) && cut >= 120 && cut <= 240)
  assert.deepEqual(question, { ...proposal.question, nonce, cut }, 'Changed planning context')
  const delta = proposal.decision.next - proposal.question.cut
  const next = cut + delta
  assert(next >= 120 && next <= 240, 'Move outside the available handles')
  return { action: 'preview', next, nonce }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [dir, pin, flag] = process.argv.slice(2)
    if (flag === '--repeat' && process.argv.length === 5) {
      // The isolated Air runner closes stdin after writing one synthetic question.
      const raw = Buffer.alloc(2048)
      let size = 0
      for await (const chunk of process.stdin) {
        assert(size + chunk.length <= raw.length)
        size += chunk.copy(raw, size)
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(0, size))
      const question = JSON.parse(text)
      console.log(JSON.stringify(repeatRoll(dir, pin, question)))
    } else {
      assert.equal(process.argv.length, 4)
      console.log(JSON.stringify({ linked: true, ...verifyRoll(dir, pin) }))
    }
  } catch {
    console.log(JSON.stringify({ linked: false }))
    process.exitCode = 1
  }
}
