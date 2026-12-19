// One row per handoff with ready follow-on work. A worker can move on while
// someone else checks the previous result. Unknown observations stay null.
import assert from 'node:assert/strict'

function requireFields(value, fields) {
  assert(value && typeof value === 'object' && !Array.isArray(value))
  for (const field of fields) assert(Object.hasOwn(value, field), 'Missing ' + field)
}

export function summarizeQueue(sample) {
  requireFields(sample, ['nowMs', 'lanes'])
  const { nowMs, lanes } = sample
  assert(Number.isSafeInteger(nowMs) && nowMs >= 0 && Array.isArray(lanes))
  const counts = { completed: 0, active: 0, verificationPending: 0, idleWithWork: 0,
    oldestIdleMs: 0, assignmentWaitMs: [], verificationWaitMs: [], refillWaitMs: [] }
  const seen = new Set()
  const times = ['readyMs', 'startedMs', 'finishedMs', 'verifiedMs', 'nextStartedMs']
  for (const lane of lanes) {
    requireFields(lane, ['id', ...times])
    const { id, readyMs, startedMs, finishedMs, verifiedMs, nextStartedMs } = lane
    assert(typeof id === 'string' && id.length && id.trim() === id && !seen.has(id))
    seen.add(id)
    for (const key of times) {
      const t = lane[key]
      if (key !== 'readyMs' && t === null) continue
      assert(Number.isSafeInteger(t) && t >= 0 && t <= nowMs, 'Invalid ' + key)
    }
    if (startedMs !== null) {
      assert(startedMs >= readyMs)
      counts.assignmentWaitMs.push(startedMs - readyMs)
      if (finishedMs === null) counts.active++
    }
    if (finishedMs !== null) {
      assert(startedMs !== null && finishedMs >= startedMs)
      if (verifiedMs === null) counts.verificationPending++
    }
    if (verifiedMs !== null) {
      assert(finishedMs !== null && verifiedMs >= finishedMs)
      counts.completed++
      counts.verificationWaitMs.push(verifiedMs - finishedMs)
    }
    if (nextStartedMs !== null) {
      assert(finishedMs !== null && nextStartedMs >= finishedMs)
      counts.refillWaitMs.push(nextStartedMs - finishedMs)
    } else if (finishedMs !== null || startedMs === null) {
      counts.idleWithWork++
      counts.oldestIdleMs = Math.max(counts.oldestIdleMs, nowMs - (finishedMs ?? readyMs))
    }
  }
  for (const key of ['assignmentWaitMs','verificationWaitMs','refillWaitMs']) {
    counts[key].sort((a,b) => a-b)
  }
  return counts
}
