// Read-only link verifier binding a Cutroom roll preview to a verified Blender receipt.
// Pure JS, no IO; never authorizes input or dispatch.
import { describeRollHistory } from '../browser/roll-history.mjs'
import { describeRollReceipt } from '../browser/roll-receipt.mjs'

const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
const REQ_KEYS = ['after', 'before', 'digest', 'generation', 'nonce']
const DEC_KEYS = ['action', 'next']

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isCut = v => Number.isSafeInteger(v) && v >= 120 && v <= 240
const isHex = (v, re) => typeof v === 'string' && re.test(v)

function hasExactKeys(obj, expected) {
  if (!isPlain(obj)) return false
  const keys = Reflect.ownKeys(obj)
  return keys.length === expected.length && expected.every(k => Object.hasOwn(obj, k))
}

function validRequest(req) {
  if (!isPlain(req)) return null
  const corrected = Object.hasOwn(req, 'original')
  const keys = corrected ? [...REQ_KEYS, 'original'] : REQ_KEYS
  if (!hasExactKeys(req, keys)) return null
  if (!isHex(req.nonce, HEX32) || !isHex(req.digest, HEX64)) return null
  if (!Number.isSafeInteger(req.generation) || req.generation < 1) return null
  if (!isCut(req.before) || !isCut(req.after)) return null
  const delta = req.after - req.before
  if (delta !== 6 && delta !== -6) return null
  if (corrected && !describeRollHistory({ ...req, corrected: req.before })) return null
  return { corrected, delta, keys }
}

function validExport(result, after) {
  const { decode, timeline, frozenControl } = result
  if (!isPlain(decode) || decode.pass !== true || decode.frames !== 360 || decode.split !== after ||
      !Array.isArray(decode.errors) || decode.errors.length !== 0) return false
  if (!isPlain(timeline) || timeline.pass !== true || timeline.expectedFrames !== 360 ||
      timeline.actualFrames !== 360 || timeline.mismatches !== 0 ||
      !Array.isArray(timeline.details) || timeline.details.length !== 0) return false
  if (!isPlain(frozenControl) || frozenControl.pass !== false || frozenControl.expectedFrames !== 360 ||
      frozenControl.actualFrames !== 360 || frozenControl.mismatches !== 1) return false
  const details = frozenControl.details
  if (!Array.isArray(details) || details.length !== 1 ||
      !hasExactKeys(details[0], ['expected', 'frame', 'observed', 'reason'])) return false
  const { frame, expected, observed, reason } = details[0]
  const ridge = (pair, index) => Array.isArray(pair) && pair.length === 2 && pair[0] === 1 && pair[1] === index
  if (frame !== 72 || reason !== 'wrong source frame' || !ridge(expected, 72) || !ridge(observed, 71)) return false
  return isHex(result.receiptSha256, HEX64)
}

function validCorrection(result, req, delta, corrected) {
  const corr = result.correction
  if (!corrected) {
    return (corr === undefined || corr === null) &&
      (result.correctedPreserved === undefined || result.correctedPreserved === false)
  }
  if (result.correctedPreserved !== true || !isPlain(corr)) return false
  return corr.original === req.original &&
    corr.corrected === req.before &&
    corr.proposed === req.after &&
    corr.supersededTarget === req.original + delta &&
    corr.generation === req.generation &&
    corr.rearmed === true &&
    corr.source === 'corrected.blend' &&
    isHex(corr.originalSha256, HEX64) &&
    isHex(corr.correctedSha256, HEX64) &&
    corr.originalSha256 !== corr.correctedSha256
}

export function matchesRollLink(request, decision, reply, result, receipt) {
  const info = validRequest(request)
  if (!info) return false
  const { corrected, delta, keys } = info

  if (!hasExactKeys(decision, DEC_KEYS) || decision.action !== 'preview' || decision.next !== request.after) {
    return false
  }
  if (!hasExactKeys(reply, [...keys, 'revision', 'status', 'visible'])) return false
  if (!keys.every(k => reply[k] === request[k])) return false
  if (reply.status !== 'previewed' || reply.revision !== 0 || reply.visible !== true) return false

  if (!isPlain(result) || Object.hasOwn(result, 'status')) return false
  if (result.originalPreserved !== true || result.sequenceVerified !== true ||
      result.wrongCutRejected !== true || result.previewReadOnly !== true ||
      result.editDispatched !== true) return false
  if (result.generation !== request.generation || result.delta !== delta) return false
  if (!isPlain(result.control) || result.control.split !== request.before) return false
  if (!isPlain(result.check) || result.check.split !== request.after) return false

  const scr = result.screen
  if (!isPlain(scr) || scr.matched !== true || !isHex(scr.packetSha256, HEX64) ||
      scr.currentCut !== request.before || scr.proposedCut !== request.after ||
      scr.frame !== Math.min(request.before, request.after)) return false

  if (!validCorrection(result, request, delta, corrected)) return false
  if (!validExport(result, request.after)) return false

  if (!describeRollReceipt(receipt)) return false
  return receipt.before === request.before &&
    receipt.after === request.after &&
    receipt.delta === delta &&
    receipt.frames === 360 &&
    receipt.originalPreserved === true &&
    receipt.correctedPreserved === corrected
}
