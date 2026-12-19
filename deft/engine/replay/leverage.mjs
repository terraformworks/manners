// Pure scorer for independently accepted agent work over a fixed run window.
// Computes parallelism and active-human leverage only; never estimates speedup.

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isInt = v => Number.isSafeInteger(v) && v >= 0
const isKey = v => typeof v === 'string' && v.length > 0 && v.trim() === v
const fail = msg => { throw new RangeError(msg) }
const hasAll = (o, keys) => keys.every(k => Object.hasOwn(o, k))

function unionMs(intervals) {
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let total = 0, [start, end] = intervals[0]
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i]
    if (s <= end) end = Math.max(end, e)
    else { total += end - start; start = s; end = e }
  }
  return total + (end - start)
}

export function scoreLeverage(run) {
  if (!isObj(run) || !hasAll(run, ['startMs', 'endMs', 'humanActiveMs', 'work'])) fail('invalid run')
  const { startMs, endMs, humanActiveMs, work } = run
  if (!isInt(startMs) || !isInt(endMs) || endMs <= startMs) fail('invalid run window')
  const wallMs = endMs - startMs
  if (humanActiveMs !== null && (!isInt(humanActiveMs) || humanActiveMs > wallMs)) fail('invalid humanActiveMs')
  if (!Array.isArray(work)) fail('work must be an array')

  const seen = new Set(), byAgent = new Map()
  let accepted = 0, rejected = 0
  for (let i = 0; i < work.length; i++) {
    const w = work[i]
    if (!isObj(w) || !hasAll(w, ['id', 'agent', 'startMs', 'endMs', 'accepted'])) fail(`work[${i}] invalid shape`)
    if (!isKey(w.id) || !isKey(w.agent)) fail(`work[${i}] invalid id or agent`)
    if (seen.has(w.id)) fail(`duplicate deliverable id: ${w.id}`)
    seen.add(w.id)
    if (!isInt(w.startMs) || !isInt(w.endMs) || w.endMs <= w.startMs) fail(`work[${i}] invalid interval`)
    if (w.startMs < startMs || w.endMs > endMs) fail(`work[${i}] out of window`)
    if (typeof w.accepted !== 'boolean') fail(`work[${i}] accepted must be boolean`)
    if (w.accepted) {
      accepted++
      const list = byAgent.get(w.agent)
      if (list) list.push([w.startMs, w.endMs])
      else byAgent.set(w.agent, [[w.startMs, w.endMs]])
    } else rejected++
  }

  let acceptedMs = 0
  for (const intervals of byAgent.values()) {
    acceptedMs += unionMs(intervals)
    if (!Number.isSafeInteger(acceptedMs)) fail('acceptedMs overflow')
  }
  return {
    acceptedMs, wallMs,
    parallelism: acceptedMs / wallMs,
    leverage: humanActiveMs === null || humanActiveMs === 0 ? null : acceptedMs / humanActiveMs,
    accepted, rejected
  }
}
