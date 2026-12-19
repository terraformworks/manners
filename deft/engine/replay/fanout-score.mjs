// CU examiner, 13 Dec 2026. Offline checks of synthetic reports, not authenticated telemetry.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { generateCatalog } from '../browser/catalog.mjs'
import { gradeCatalog } from './catalog-exam.mjs'

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max
const positive = v => Number.isFinite(v) && v > 0
const within = (v, wall) => Number.isFinite(v) && v >= 0 && v <= wall

function gradeRun(run, arm, errors) {
  const fail = reason => errors.push(`${arm}: ${reason}`)
  if (!object(run)) { fail('report must be an object'); return null }
  const countOK = integer(run.count, 1, 300)
  const workersOK = integer(run.workers, 1, 12)
  const wallOK = positive(run.wallMs)
  if (!countOK) fail('count must be an integer from 1 through 300')
  if (!workersOK) fail('workers must be an integer from 1 through 12')
  if (workersOK && (arm === 'serial' ? run.workers !== 1 : run.workers < 2)) {
    fail(arm === 'serial' ? 'requires one worker' : 'requires multiple workers')
  }
  if (!wallOK) fail('wallMs must be positive and finite')
  for (const key of ['lookupP50Ms', 'lookupP95Ms']) {
    if (!within(run[key], run.wallMs)) fail(`${key} must be finite and within wallMs`)
  }
  if (run.lookupP50Ms > run.lookupP95Ms) fail('lookupP50Ms exceeds lookupP95Ms')
  if (!Number.isSafeInteger(run.verified) || run.verified !== run.count) fail('verified must equal count')
  if (run.reopenLookups !== 0) fail('reopenLookups must be zero')
  if (!integer(run.maxInFlight, 0, 12)) fail('maxInFlight must be an integer from 0 through 12')
  if (!Array.isArray(run.rows)) { fail('rows must be an array'); return null }
  if (!countOK || !workersOK || !wallOK) return null
  if (run.rows.length !== run.count) { fail('rows length must equal count'); return null }

  const byWorker = Array.from({ length: run.workers }, () => [])
  const events = []
  let firstStart = Infinity, lastEnd = -Infinity, verified = 0, timingOK = true
  for (let i = 0; i < run.count; i++) {
    const row = run.rows[i], label = `rows[${i}]`
    if (!object(row)) { fail(`${label} must be an object`); timingOK = false; continue }
    const seed = 300 - i
    if (row.seed !== seed) fail(`${label} seed is not in exact request order`)
    if (!gradeCatalog(generateCatalog(seed).target, row).pass) fail(`${label} catalog verification failed`)
    else verified++
    const workerOK = integer(row.worker, 0, run.workers - 1)
    if (!workerOK) fail(`${label} worker is outside the zero-based worker range`)
    if (!within(row.startedMs, run.wallMs) || !within(row.endedMs, run.wallMs) ||
        row.endedMs < row.startedMs) {
      fail(`${label} interval must be finite, ordered and within wallMs`)
      timingOK = false
      continue
    }
    firstStart = Math.min(firstStart, row.startedMs)
    lastEnd = Math.max(lastEnd, row.endedMs)
    // Empty half-open intervals contribute no occupancy or worker conflict.
    if (row.startedMs < row.endedMs) {
      events.push([row.startedMs, 1], [row.endedMs, -1])
      if (workerOK) byWorker[row.worker].push([row.startedMs, row.endedMs])
    }
  }
  if (!timingOK) return null
  for (const [worker, intervals] of byWorker.entries()) {
    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    for (let i = 1; i < intervals.length; i++) {
      if (intervals[i][0] < intervals[i - 1][1]) {
        fail(`worker ${worker} has overlapping intervals`)
        break
      }
    }
  }
  // Ends sort before starts at a tie: [a,b) and [b,c) do not overlap.
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let active = 0, peak = 0
  for (const [, delta] of events) { active += delta; peak = Math.max(peak, active) }
  if (peak !== run.maxInFlight) fail('maxInFlight does not match observed half-open intervals')
  if (peak > run.workers) fail('observed concurrency exceeds workers')
  if (run.workers > 1 && peak < 2) fail('multiple workers require observed overlap')
  const hotMs = lastEnd - firstStart
  if (!positive(hotMs)) fail('hot loop must have a positive finite span')
  return { count: run.count, workers: run.workers, verified, reopenLookups: run.reopenLookups,
    wallMs: run.wallMs, hotMs: positive(hotMs) ? hotMs : null, maxInFlight: peak }
}

export function scoreFanout(serial, parallel) {
  const errors = []
  const single = gradeRun(serial, 'serial', errors)
  const multi = gradeRun(parallel, 'parallel', errors)
  if (single && multi && single.count !== multi.count) errors.push('pair: workloads have different counts')
  let wholeRunRatio = null, hotLoopRatio = null
  if (!errors.length && single && multi) {
    wholeRunRatio = single.wallMs / multi.wallMs
    hotLoopRatio = single.hotMs / multi.hotMs
    if (!positive(wholeRunRatio) || !positive(hotLoopRatio)) errors.push('pair: timing ratio is not representable')
  }
  if (errors.length) wholeRunRatio = hotLoopRatio = null
  return { valid: errors.length === 0, errors, wholeRunRatio, hotLoopRatio, serial: single, parallel: multi }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result
  const paths = process.argv.slice(2)
  if (paths.length !== 2) result = { valid: false, errors: ['Usage: node replay/fanout-score.mjs serial.json parallel.json'] }
  else {
    try { result = scoreFanout(...paths.map(path => JSON.parse(readFileSync(path, 'utf8')))) }
    catch { result = { valid: false, errors: ['Could not read, parse or grade report JSON'] } }
  }
  console.log(JSON.stringify({ wholeRunRatio: null, hotLoopRatio: null, ...result }))
  if (!result.valid) process.exitCode = 1
}
