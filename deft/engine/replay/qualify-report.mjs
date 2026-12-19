// 48-hour Qualification Matrix & Honest Evidence Auditor.
// Pure Node 22.13+ ESM built-ins only; read-only over evidence JSON files, never fabricates or inflates metrics.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { TextDecoder } from 'node:util'

const MAX_BYTES = 8 * 1024 * 1024
const HEX64 = /^[0-9a-f]{64}$/
export const BUCKETS = Object.freeze(['verified-synthetic', 'dev-exercise', 'blocked', 'unmeasured'])
// Unmeasured claim fields, matched case-insensitively with '_' and '-' removed (QR-1):
// speed_ratio, SpeedRatio, cost_usd and costPerTask are all caught. costUsd is refused at any depth and value.
const FORBIDDEN_METRICS = Object.freeze(new Set(['speedratio', 'humanratio', 'speedup', 'humanspeedup', 'costusd', 'costpertask']))
const normalizeKey = key => key.toLowerCase().replace(/[_-]/g, '')

const KNOWN_FILES = Object.freeze([
  'studio-v2-live.json',
  'studio-v2-packed.json',
  'router-bench.json',
  'collab-proof.json',
  'air-five-hour-result.json',
  'air-five-hour-strict-audit.json',
])

// Wave 9-13 evidence. Optional: a missing file is reported as missing and never fails the audit.
// A row backed only by optional files is listed in omittedRows instead of rows until its evidence exists.
export const OPTIONAL_FILES = Object.freeze([
  'full-loop-exam.json',
  'rollback-check.json',
  'chaos-exam.json',
  'studio-v2-e2e.json',
  'uia-exam-hardened.json',
  'mac-scene-exam.json',
])
const ALL_FILES = Object.freeze([...KNOWN_FILES, ...OPTIONAL_FILES])
// The only acceptable live-capture failure: macOS refuses AX access without a TCC grant (plain SSH).
// Printable ASCII only: no \r, control or bidi characters can ride along in the refusal text (QR-3).
const AX_UNTRUSTED = /^live: [\x20-\x7e]{0,200}exit 3: ax-untrusted$/
const MAX_SCAN_NODES = 200000

const LIMITATIONS = Object.freeze([
  'All verified rows are synthetic local fixtures on approved lab hosts; none establish production or unfamiliar-app qualification.',
  'Linux 5-hour endurance (3 synthetic dispatches with ~17,980s idle waits) is a dev-exercise for cross-process checkpointing, not 5 hours of productive work.',
  'Windows + Microsoft Excel live execution is blocked (Azure/M365 setup paused, $0 spend).',
  'Human-expert matched speed ratios, cost-per-task, and open-ended autonomous editing across unfamiliar apps are unmeasured.',
])

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isFin = v => typeof v === 'number' && Number.isFinite(v)

const missingEntry = () => ({ status: 'missing', sha256: null, bytes: null, passed: null, errors: [], data: null, summary: null })
const invalidEntry = (error, sha256 = null, bytes = null) =>
  ({ status: 'invalid', sha256, bytes, passed: false, errors: [error], data: null, summary: null })

// Read through one descriptor (QR-2): no symlink follow, no FIFO hang, size checked on the open file,
// a capped read, and every I/O error reported as invalid evidence instead of thrown.
function readRaw(full, name) {
  let fd
  try {
    fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true }
    if (error.code === 'ELOOP') return { error: `${name}: refusing symlinked evidence file` }
    return { error: `${name}: ${error.code ?? error.message}` }
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_BYTES) {
      return { error: `${name}: non-regular, empty, or oversized file` }
    }
    const buf = Buffer.alloc(Math.min(MAX_BYTES + 1, info.size + 1))
    let total = 0
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null)
      if (n === 0) break
      total += n
    }
    if (total > MAX_BYTES || total !== info.size) return { error: `${name}: file changed size while reading or exceeds cap` }
    return { raw: buf.subarray(0, total) }
  } catch (error) {
    return { error: `${name}: ${error.code ?? error.message}` }
  } finally {
    closeSync(fd)
  }
}

function readEvidenceFile(dir, name) {
  const read = readRaw(join(dir, name), name)
  if (read.missing) return missingEntry()
  if (read.error) return invalidEntry(read.error)
  const raw = read.raw
  const sha256 = createHash('sha256').update(raw).digest('hex')
  let data
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
    data = JSON.parse(text)
  } catch (error) {
    return invalidEntry(`${name}: invalid UTF-8 JSON (${error.message})`, sha256, raw.length)
  }
  if (!isObj(data)) {
    return invalidEntry(`${name}: root JSON must be an object`, sha256, raw.length)
  }
  const errors = []
  for (const path of findForbiddenKeys(data)) errors.push(`${name}: contains unmeasured claim field ${path}`)
  return { status: 'present', sha256, bytes: raw.length, passed: null, errors, data, summary: null }
}

// Forbidden claim fields are rejected at any depth, not only at the top level.
function findForbiddenKeys(root) {
  const found = []
  const stack = [[root, '']]
  let visited = 0
  while (stack.length) {
    const [value, path] = stack.pop()
    if (++visited > MAX_SCAN_NODES) {
      found.push(`${path || '(root)'} (scan limit exceeded)`)
      break
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => stack.push([v, `${path}[${i}]`]))
    } else if (isObj(value)) {
      for (const [key, v] of Object.entries(value)) {
        const here = path ? `${path}.${key}` : key
        if (FORBIDDEN_METRICS.has(normalizeKey(key))) found.push(here)
        stack.push([v, here])
      }
    }
  }
  return found.sort()
}

const isCount = v => Number.isSafeInteger(v) && v >= 0
const isPid = v => Number.isSafeInteger(v) && v > 0
const distinctPids = list => Array.isArray(list) && list.length === 3 && list.every(isPid) && new Set(list).size === 3
// Untrusted values quoted into error text: printable ASCII only, bounded (QR-4).
const safeText = v => JSON.stringify(String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 40))
const emptyArray = v => Array.isArray(v) && v.length === 0

function validateStudio(entry, name, expectedMode) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (d.mode !== expectedMode) errs.push(`${name}: expected mode ${expectedMode}, got ${safeText(d.mode)}`)
  if (!Array.isArray(d.checks) || d.checks.length === 0) {
    errs.push(`${name}: missing checks`)
  } else if (!d.checks.every(c => isObj(c) && c.passed === true)) {
    errs.push(`${name}: one or more studio checks failed`)
  }
  if (!Array.isArray(d.errors) || d.errors.length !== 0) errs.push(`${name}: non-empty errors array`)
  if (!isFin(d.timingsMs?.total) || d.timingsMs.total < 0) errs.push(`${name}: invalid timingsMs.total`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    mode: d.mode,
    checksPassed: d.checks.length,
    checksTotal: d.checks.length,
    totalMs: d.timingsMs.total,
    bootMs: isFin(d.timingsMs?.boot) ? d.timingsMs.boot : null,
    frames: Array.isArray(d.frames) ? d.frames.length : 0,
  } : null
}

function validateRouterBench(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (!Array.isArray(d.failures) || d.failures.length !== 0) errs.push(`${name}: non-empty failures array`)
  if (!isObj(d.tier0)) {
    errs.push(`${name}: missing tier0 metrics`)
  } else {
    if (!Number.isSafeInteger(d.tier0.count) || d.tier0.count <= 0) errs.push(`${name}: invalid tier0.count`)
    if (d.tier0.modelCalls !== 0) errs.push(`${name}: tier0.modelCalls must be 0`)
    for (const k of ['p50Ms', 'p95Ms', 'maxMs']) {
      if (!isFin(d.tier0[k]) || d.tier0[k] < 0) errs.push(`${name}: invalid tier0.${k}`)
    }
    if (isFin(d.tier0.p50Ms) && isFin(d.tier0.p95Ms) && isFin(d.tier0.maxMs) &&
        !(d.tier0.p50Ms <= d.tier0.p95Ms && d.tier0.p95Ms <= d.tier0.maxMs)) {
      errs.push(`${name}: tier0 percentiles must satisfy p50 <= p95 <= max`)
    }
  }
  if (d.totalChecks !== undefined && !isCount(d.totalChecks)) errs.push(`${name}: invalid totalChecks`)
  if (d.escalations !== undefined && !isCount(d.escalations)) errs.push(`${name}: invalid escalations`)
  if (!Number.isSafeInteger(d.refusals) || d.refusals < 0) errs.push(`${name}: invalid refusals`)
  if (!Number.isSafeInteger(d.adversarialBlocked) || d.adversarialBlocked < 0) errs.push(`${name}: invalid adversarialBlocked`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    totalChecks: d.totalChecks ?? null,
    tier0Count: d.tier0.count,
    tier0P50Ms: d.tier0.p50Ms,
    tier0P95Ms: d.tier0.p95Ms,
    tier0MaxMs: d.tier0.maxMs,
    tier0ModelCalls: d.tier0.modelCalls,
    refusals: d.refusals,
    escalations: d.escalations ?? null,
    adversarialBlocked: d.adversarialBlocked,
  } : null
}

function validateCollabProof(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.verified?.ok !== true) errs.push(`${name}: verified.ok is not true`)
  if (d.verified?.audioMatches !== true) errs.push(`${name}: verified.audioMatches is not true`)
  if (d.verified?.frames !== 1800 || d.rendered?.frames !== 1800) errs.push(`${name}: expected 1800 verified/rendered frames`)
  if (d.verified?.audioSamples !== 2880000) errs.push(`${name}: verified.audioSamples must be 2880000 (60 s at 48 kHz)`)
  if (d.parallel?.distinctPids !== true || d.parallel?.overlapped !== true) {
    errs.push(`${name}: parallel distinctPids and overlapped must both be true`)
  }
  if (!isFin(d.overlapMs) || d.overlapMs <= 0) errs.push(`${name}: overlapMs must be positive`)
  if (typeof d.rendered?.sha256 !== 'string' || !HEX64.test(d.rendered.sha256)) errs.push(`${name}: missing rendered.sha256`)
  if (typeof d.verified?.audioSha256 !== 'string' || !HEX64.test(d.verified.audioSha256)) errs.push(`${name}: missing verified.audioSha256`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    frames: d.verified.frames,
    audioSamples: d.verified.audioSamples,
    audioMatches: d.verified.audioMatches,
    overlapMs: d.overlapMs,
    renderElapsedMs: isFin(d.rendered?.elapsedMs) ? d.rendered.elapsedMs : null,
    outputSha256: d.rendered.sha256,
    audioSha256: d.verified.audioSha256,
  } : null
}

function validateFiveHourResult(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.status !== 'complete') errs.push(`${name}: status is not complete`)
  if (d.mode !== 'five-hours') errs.push(`${name}: mode is not five-hours`)
  if (!isFin(d.elapsedSeconds) || d.elapsedSeconds < 18000) errs.push(`${name}: elapsedSeconds below 18000s`)
  if (d.dispatches !== 3) errs.push(`${name}: expected 3 dispatches`)
  if (!Number.isSafeInteger(d.startEpoch)) errs.push(`${name}: invalid startEpoch`)
  if (!Array.isArray(d.phases) || d.phases.length !== 3 || !d.phases.every(p => isObj(p) && p.exitCode === 0)) {
    errs.push(`${name}: expected 3 successful phases`)
  } else if (!distinctPids(d.phases.map(p => p.pid))) {
    errs.push(`${name}: phases need 3 distinct positive integer pids`)
  }
  const activeSeconds = Array.isArray(d.phases) ? d.phases[2]?.result?.metrics?.activeSeconds ?? null : null
  if (activeSeconds !== null && !(isFin(activeSeconds) && activeSeconds >= 0)) {
    errs.push(`${name}: activeSeconds must be a finite non-negative number`)
  }
  if (Object.hasOwn(d, 'error') && d.error) errs.push(`${name}: contains error`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    mode: d.mode,
    elapsedSeconds: d.elapsedSeconds,
    waitedSeconds: isFin(d.waitedSeconds) ? d.waitedSeconds : null,
    activeSeconds,
    dispatches: d.dispatches,
    peakChildRssKiB: Number.isSafeInteger(d.peakChildRssKiB) ? d.peakChildRssKiB : null,
  } : null
}

function validateFiveHourAudit(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.valid !== true) errs.push(`${name}: valid is not true`)
  if (d.mode !== 'five-hours') errs.push(`${name}: mode is not five-hours`)
  if (!Array.isArray(d.errors) || d.errors.length !== 0) errs.push(`${name}: non-empty errors array`)
  if (d.checked?.dispatches !== 3) errs.push(`${name}: checked.dispatches is not 3`)
  if (!Number.isSafeInteger(d.checked?.startEpoch)) errs.push(`${name}: invalid checked.startEpoch`)
  if (!distinctPids(d.checked?.pids)) errs.push(`${name}: checked.pids needs 3 distinct positive integer pids`)
  if (!isFin(d.checked?.elapsedSeconds) || d.checked.elapsedSeconds < 18000) errs.push(`${name}: checked.elapsedSeconds below 18000s`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    mode: d.mode,
    valid: true,
    dispatches: d.checked.dispatches,
    elapsedSeconds: d.checked.elapsedSeconds,
    pids: Array.isArray(d.checked.pids) ? [...d.checked.pids] : [],
  } : null
}

function allPassed(list) {
  return Array.isArray(list) && list.every(item => isObj(item) && item.passed === true)
}

function validateFullLoop(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (!Array.isArray(d.stages) || d.stages.length < 4) errs.push(`${name}: expected at least 4 stages`)
  else if (!allPassed(d.stages)) errs.push(`${name}: one or more stages failed`)
  if (!emptyArray(d.failures)) errs.push(`${name}: non-empty failures array`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    stagesPassed: d.stages.length,
    stagesTotal: d.stages.length,
    totalChecks: isCount(d.totalChecks) ? d.totalChecks : null,
    stageIds: d.stages.map(s => (typeof s.id === 'string' ? s.id : null)),
  } : null
}

function validateRollback(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (!Array.isArray(d.checks) || d.checks.length < 4) errs.push(`${name}: expected at least 4 checks`)
  else if (!allPassed(d.checks)) errs.push(`${name}: one or more rollback checks failed`)
  if (!emptyArray(d.failures)) errs.push(`${name}: non-empty failures array`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    checksPassed: d.checks.length,
    checksTotal: d.checks.length,
    checkIds: d.checks.map(c => (typeof c.id === 'string' ? c.id : null)),
  } : null
}

function validateChaos(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (!isCount(d.totalScenarios) || d.totalScenarios < 8) errs.push(`${name}: expected at least 8 scenarios`)
  if (!isCount(d.passedScenarios) || d.passedScenarios !== d.totalScenarios) {
    errs.push(`${name}: passedScenarios must equal totalScenarios`)
  }
  if (!emptyArray(d.failures)) errs.push(`${name}: non-empty failures array`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    passedScenarios: d.passedScenarios,
    totalScenarios: d.totalScenarios,
    elapsedMs: isFin(d.elapsedMs) ? d.elapsedMs : null,
  } : null
}

function validateStudioE2e(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.passed !== true) errs.push(`${name}: passed is not true`)
  if (d.sessions !== 2) errs.push(`${name}: expected exactly 2 sessions`)
  if (d.duplicateEditPrevented !== true) errs.push(`${name}: duplicateEditPrevented is not true`)
  if (d.trajectoryAudit?.valid !== true) errs.push(`${name}: trajectoryAudit.valid is not true`)
  if (d.finalSplit !== 216) errs.push(`${name}: finalSplit must be 216`)
  if (!Array.isArray(d.checks) || d.checks.length < 8) errs.push(`${name}: expected at least 8 checks`)
  else if (!allPassed(d.checks)) errs.push(`${name}: one or more e2e checks failed`)
  if (!Number.isSafeInteger(d.trajectoryAudit?.entries) || d.trajectoryAudit.entries < 2) {
    errs.push(`${name}: trajectoryAudit.entries must be at least 2`)
  }
  if (!emptyArray(d.trajectoryAudit?.errors)) errs.push(`${name}: trajectoryAudit.errors must be empty`)
  if (!emptyArray(d.errors)) errs.push(`${name}: non-empty errors array`)
  entry.passed = errs.length === 0
  const elapsedMs = isFin(d.timingsMs?.total) ? d.timingsMs.total : isFin(d.elapsedMs) ? d.elapsedMs : null
  entry.summary = entry.passed ? {
    sessions: d.sessions,
    duplicateEditPrevented: true,
    trajectoryValid: true,
    finalSplit: d.finalSplit,
    checksPassed: d.checks.length,
    trajectoryEntries: d.trajectoryAudit.entries,
    elapsedMs,
  } : null
}

function validateUiaHardened(entry, name) {
  const d = entry.data, errs = entry.errors
  if (d.pass !== true) errs.push(`${name}: pass is not true`)
  if (!isCount(d.total) || d.total < 76) errs.push(`${name}: expected at least 76 cases`)
  if (!isCount(d.passed) || d.passed !== d.total) errs.push(`${name}: passed must equal total`)
  for (const group of ['mustResolve', 'mustRefuse']) {
    const g = d[group]
    if (!isObj(g) || !isCount(g.passed) || !isCount(g.total) || g.passed !== g.total) {
      errs.push(`${name}: ${group}.passed must equal ${group}.total`)
    }
  }
  if (isObj(d.mustResolve) && isObj(d.mustRefuse) && isCount(d.total) &&
      d.mustResolve.total + d.mustRefuse.total !== d.total) {
    errs.push(`${name}: mustResolve and mustRefuse totals do not add up to total`)
  }
  if (!emptyArray(d.failures)) errs.push(`${name}: non-empty failures array`)
  entry.passed = errs.length === 0
  entry.summary = entry.passed ? {
    passed: d.passed,
    total: d.total,
    mustResolve: d.mustResolve.total,
    mustRefuse: d.mustRefuse.total,
    elapsedMs: isFin(d.elapsedMs) ? d.elapsedMs : null,
  } : null
}

// mac-scene-exam.json carries two separate claims. The offline claim (source scan, synthetic self-test,
// negative arguments) must pass. The live claim is either a valid live capture, or the expected fail-closed
// "ax-untrusted" refusal over plain SSH without a TCC grant, which is a blocked capability, not broken evidence.
function validateMacScene(entry, name) {
  const d = entry.data, errs = entry.errors
  if (!isObj(d.source) || !emptyArray(d.source.forbiddenHits)) errs.push(`${name}: source.forbiddenHits must be empty`)
  const self = d.selfTest
  if (!isObj(self) || !isCount(self.controls) || self.controls < 16) errs.push(`${name}: selfTest.controls below 16`)
  const checks = isObj(self?.checks) ? Object.entries(self.checks) : []
  if (checks.length === 0 || !checks.every(([, v]) => v === true)) errs.push(`${name}: a selfTest check is not true`)
  if (!Array.isArray(d.negatives) || d.negatives.length === 0 || !d.negatives.every(n => isObj(n) && n.ok === true)) {
    errs.push(`${name}: a negative check is not ok`)
  }
  let live = null
  if (d.live !== null && d.live !== undefined) {
    if (!isObj(d.live) || d.valid !== true || !emptyArray(d.errors)) {
      errs.push(`${name}: live capture present but report is not valid`)
    } else if (!Array.isArray(d.live.controls) || d.live.controls.length === 0) {
      errs.push(`${name}: live capture has no controls`)
    } else {
      live = 'verified'
    }
  } else if (d.valid === false && Array.isArray(d.errors) && d.errors.length === 1 &&
             typeof d.errors[0] === 'string' && AX_UNTRUSTED.test(d.errors[0])) {
    live = 'blocked-ax-untrusted'
  } else {
    errs.push(`${name}: no live capture and no expected ax-untrusted refusal`)
  }
  entry.passed = errs.length === 0
  entry.live = entry.passed ? live : null
  entry.summary = entry.passed ? {
    controls: self.controls,
    checksPassed: checks.length,
    checksTotal: checks.length,
    negativesPassed: d.negatives.length,
    negativesTotal: d.negatives.length,
    forbiddenHits: 0,
    live,
    liveError: live === 'blocked-ax-untrusted' ? d.errors[0] : null,
  } : null
}

const VALIDATORS = {
  'studio-v2-live.json': e => validateStudio(e, 'studio-v2-live.json', 'loopback'),
  'studio-v2-packed.json': e => validateStudio(e, 'studio-v2-packed.json', 'packed'),
  'router-bench.json': e => validateRouterBench(e, 'router-bench.json'),
  'collab-proof.json': e => validateCollabProof(e, 'collab-proof.json'),
  'air-five-hour-result.json': e => validateFiveHourResult(e, 'air-five-hour-result.json'),
  'air-five-hour-strict-audit.json': e => validateFiveHourAudit(e, 'air-five-hour-strict-audit.json'),
  'full-loop-exam.json': e => validateFullLoop(e, 'full-loop-exam.json'),
  'rollback-check.json': e => validateRollback(e, 'rollback-check.json'),
  'chaos-exam.json': e => validateChaos(e, 'chaos-exam.json'),
  'studio-v2-e2e.json': e => validateStudioE2e(e, 'studio-v2-e2e.json'),
  'uia-exam-hardened.json': e => validateUiaHardened(e, 'uia-exam-hardened.json'),
  'mac-scene-exam.json': e => validateMacScene(e, 'mac-scene-exam.json'),
}

export function auditEvidenceDir(evidenceDir) {
  const dir = resolve(String(evidenceDir))
  const dirInfo = lstatSync(dir)
  if (dirInfo.isSymbolicLink()) throw new Error(`Refusing symlinked evidence directory: ${dir}`)
  if (!dirInfo.isDirectory()) throw new Error(`Not a directory: ${dir}`)

  const rawEntries = {}
  const failures = []
  for (const name of ALL_FILES) {
    const entry = readEvidenceFile(dir, name)
    if (entry.status === 'present') VALIDATORS[name](entry)
    rawEntries[name] = entry
    if (entry.status !== 'missing' && entry.passed !== true) {
      failures.push(...entry.errors)
    }
  }

  // Cross-check 5h result against strict audit when both are present & valid.
  const fiveRes = rawEntries['air-five-hour-result.json']
  const fiveAud = rawEntries['air-five-hour-strict-audit.json']
  let fiveCrossOk = true
  if (fiveRes.status === 'present' && fiveAud.status === 'present' && fiveRes.passed && fiveAud.passed) {
    const resPids = fiveRes.data.phases.map(p => p.pid)
    const audPids = fiveAud.data.checked?.pids
    const match = fiveAud.data.checked?.startEpoch === fiveRes.data.startEpoch &&
      fiveAud.data.checked?.dispatches === fiveRes.data.dispatches &&
      JSON.stringify(resPids) === JSON.stringify(audPids) &&
      Math.abs(fiveRes.data.elapsedSeconds - fiveAud.data.checked.elapsedSeconds) < 0.01
    if (!match) {
      fiveCrossOk = false
      const msg = 'air-five-hour-strict-audit.json disagrees with air-five-hour-result.json'
      fiveAud.errors.push(msg)
      fiveAud.passed = false
      fiveAud.summary = null
      failures.push(msg)
    }
  }

  const pinsFor = files => Object.fromEntries(files.map(f => [f, rawEntries[f].sha256]))
  const classifyEvidence = (files, targetBucket, extraOk = true) => {
    const list = files.map(f => rawEntries[f])
    if (list.some(e => e.status !== 'missing' && e.passed !== true) || !extraOk) {
      return { bucket: 'blocked', evidenceStatus: 'failed' }
    }
    if (list.some(e => e.status === 'missing')) {
      return { bucket: 'unmeasured', evidenceStatus: 'missing' }
    }
    return { bucket: targetBucket, evidenceStatus: 'passed' }
  }

  const studioFiles = ['studio-v2-live.json', 'studio-v2-packed.json']
  const studioState = classifyEvidence(studioFiles, 'verified-synthetic')

  const routerFiles = ['router-bench.json']
  const routerState = classifyEvidence(routerFiles, 'verified-synthetic')

  const collabFiles = ['collab-proof.json']
  const collabState = classifyEvidence(collabFiles, 'verified-synthetic')

  // Anti-inflation invariant: Linux 5-hour endurance can NEVER exceed 'dev-exercise'.
  const fiveFiles = ['air-five-hour-result.json', 'air-five-hour-strict-audit.json']
  const fiveState = classifyEvidence(fiveFiles, 'dev-exercise', fiveCrossOk)

  const rows = [
    {
      id: 'macos-studio-v2',
      platform: 'macOS (Mac mini)',
      capability: 'Deterministic browser + Studio v2 Guide/Sliders',
      bucket: studioState.bucket,
      evidenceStatus: studioState.evidenceStatus,
      files: studioFiles,
      pins: pinsFor(studioFiles),
      measured: studioState.evidenceStatus === 'passed' ? {
        live: rawEntries['studio-v2-live.json'].summary,
        packed: rawEntries['studio-v2-packed.json'].summary,
      } : null,
      caveat: 'Synthetic Cutroom fixture only (loopback + offline packed); no real desktop editor.',
    },
    {
      id: 'macos-router',
      platform: 'macOS (Mac mini)',
      capability: 'Tiered intelligence router (Tier 0/1/2 + adversarial guards)',
      bucket: routerState.bucket,
      evidenceStatus: routerState.evidenceStatus,
      files: routerFiles,
      pins: pinsFor(routerFiles),
      measured: routerState.evidenceStatus === 'passed' ? rawEntries['router-bench.json'].summary : null,
      caveat: 'Synthetic reflex corpus + simulated async planners; no live paid LLM benchmarks.',
    },
    {
      id: 'macos-collab-1800f',
      platform: 'macOS (Mac mini)',
      capability: 'Parallel collaborative 1,800-frame video merge',
      bucket: collabState.bucket,
      evidenceStatus: collabState.evidenceStatus,
      files: collabFiles,
      pins: pinsFor(collabFiles),
      measured: collabState.evidenceStatus === 'passed' ? rawEntries['collab-proof.json'].summary : null,
      caveat: 'Synthetic 6-shot merge + lossless PCM check; does not measure editorial taste.',
    },
    {
      id: 'linux-five-hour-endurance',
      platform: 'Linux (Air)',
      capability: '5-hour cross-process soak & strict audit',
      bucket: fiveState.bucket,
      evidenceStatus: fiveState.evidenceStatus,
      files: fiveFiles,
      pins: pinsFor(fiveFiles),
      measured: fiveState.evidenceStatus === 'passed' ? {
        result: rawEntries['air-five-hour-result.json'].summary,
        audit: rawEntries['air-five-hour-strict-audit.json'].summary,
      } : null,
      caveat: 'Dev-exercise only: 3 synthetic dispatches with ~17,980s idle waits, NOT 5 hours of productive work.',
    },
    {
      id: 'windows-excel-live',
      platform: 'Windows',
      capability: 'Windows + Microsoft Excel live automation',
      bucket: 'blocked',
      evidenceStatus: 'blocked',
      files: [],
      pins: {},
      measured: null,
      caveat: 'Blocked: Azure/M365 setup paused under $0 spend constraint; no live Windows Excel runs.',
    },
    {
      id: 'human-baselines-open-editing',
      platform: 'Cross-platform',
      capability: 'Human-expert matched speed ratios & open-ended unfamiliar-app editing',
      bucket: 'unmeasured',
      evidenceStatus: 'unmeasured',
      files: [],
      pins: {},
      measured: null,
      caveat: 'Unmeasured: no human-expert timing baselines, speedup ratios, or unfamiliar-app qualification.',
    },
  ]

  const optionalRow = (spec, state, measured) => ({
    ...spec,
    bucket: state.bucket,
    evidenceStatus: state.evidenceStatus,
    pins: pinsFor(spec.files),
    // A blocked live row keeps its audited refusal detail; failed or missing evidence never reports numbers.
    measured: state.evidenceStatus === 'passed' || state.evidenceStatus === 'blocked' ? measured : null,
  })
  const summaryOf = f => rawEntries[f].summary
  const mac = rawEntries['mac-scene-exam.json']
  const macLiveState = mac.status === 'missing' ? { bucket: 'unmeasured', evidenceStatus: 'missing' }
    : mac.passed !== true ? { bucket: 'blocked', evidenceStatus: 'failed' }
      : mac.live === 'verified' ? { bucket: 'verified-synthetic', evidenceStatus: 'passed' }
        : { bucket: 'blocked', evidenceStatus: 'blocked' }
  const optionalRows = [
    optionalRow({
      id: 'full-loop-exam',
      platform: 'macOS (Mac mini)',
      capability: 'Show-once skill, drift repair, router and Studio v2 full loop',
      files: ['full-loop-exam.json'],
      caveat: 'Synthetic Cutroom fixtures and simulated planners; one scripted loop, not open-ended work.',
    }, classifyEvidence(['full-loop-exam.json'], 'verified-synthetic'), summaryOf('full-loop-exam.json')),
    optionalRow({
      id: 'rollback-safety',
      platform: 'macOS (Mac mini)',
      capability: 'Rollback readiness: legacy v1 routes, core safety modules, zero deps, server isolation',
      files: ['rollback-check.json'],
      caveat: 'Static and loopback checks that v1 can still be served; no production rollback was performed.',
    }, classifyEvidence(['rollback-check.json'], 'verified-synthetic'), summaryOf('rollback-check.json')),
    optionalRow({
      id: 'chaos-fault-injection',
      platform: 'macOS (Mac mini)',
      capability: 'Chaos fault injection across synthetic scenarios',
      files: ['chaos-exam.json'],
      caveat: 'Injected synthetic faults only; not a measure of field reliability.',
    }, classifyEvidence(['chaos-exam.json'], 'verified-synthetic'), summaryOf('chaos-exam.json')),
    optionalRow({
      id: 'studio-v2-e2e-restart',
      platform: 'macOS (Mac mini)',
      capability: 'Studio v2 two-session restart without duplicate edits',
      files: ['studio-v2-e2e.json'],
      caveat: 'Synthetic Cutroom fixture across two sessions; does not cover real editor crashes.',
    }, classifyEvidence(['studio-v2-e2e.json'], 'verified-synthetic'), summaryOf('studio-v2-e2e.json')),
    optionalRow({
      id: 'windows-uia-replay',
      platform: 'Windows (offline replay)',
      capability: 'Hardened Windows UIA projection replay',
      files: ['uia-exam-hardened.json'],
      caveat: 'Offline synthetic replay only \u2014 live Windows/Excel remains blocked.',
    }, classifyEvidence(['uia-exam-hardened.json'], 'verified-synthetic'), summaryOf('uia-exam-hardened.json')),
    optionalRow({
      id: 'mac-ax-scene-offline',
      platform: 'macOS (Mac mini)',
      capability: 'Native AX scene reader: offline self-test, source scan, negative arguments',
      files: ['mac-scene-exam.json'],
      caveat: 'Synthetic AX tree and argument checks only; no live app was read or controlled.',
    }, classifyEvidence(['mac-scene-exam.json'], 'verified-synthetic'), summaryOf('mac-scene-exam.json')),
    optionalRow({
      id: 'mac-ax-scene-live',
      platform: 'macOS (Mac mini)',
      capability: 'Native AX scene reader: live capture',
      files: ['mac-scene-exam.json'],
      caveat: macLiveState.evidenceStatus === 'blocked'
        ? 'Blocked over plain SSH: live capture failed closed (exit 3: ax-untrusted) without a TCC Accessibility grant. Expected refusal, not broken evidence.'
        : 'Read-only live AX capture of a synthetic scene; no input was sent.',
    }, macLiveState, mac.passed === true ? { live: mac.live, liveError: mac.summary.liveError } : null),
  ]
  const omittedRows = []
  for (const row of optionalRows) {
    if (row.files.every(f => rawEntries[f].status === 'missing')) {
      omittedRows.push({ id: row.id, reason: 'evidence-missing', files: [...row.files] })
    } else {
      rows.push(row)
    }
  }

  const counts = {
    'verified-synthetic': 0,
    'dev-exercise': 0,
    blocked: 0,
    unmeasured: 0,
    presentFiles: 0,
    missingFiles: 0,
    failedFiles: 0,
    optionalMissingFiles: 0,
  }
  for (const r of rows) counts[r.bucket]++
  const evidence = {}
  for (const name of ALL_FILES) {
    const { status, sha256, bytes, passed, errors, summary } = rawEntries[name]
    if (status === 'missing') counts[KNOWN_FILES.includes(name) ? 'missingFiles' : 'optionalMissingFiles']++
    else {
      counts.presentFiles++
      if (passed !== true) counts.failedFiles++
    }
    evidence[name] = { status, sha256, bytes, passed, errors, summary, optional: !KNOWN_FILES.includes(name) }
  }
  // An empty evidence directory proves nothing and must never pass (QR-3).
  if (counts.presentFiles === 0) failures.push('no evidence files found in evidence directory')

  const limitations = [...LIMITATIONS]
  if (rows.some(r => r.id === 'windows-uia-replay')) {
    limitations.push('Windows UIA evidence is an offline synthetic replay only; live Windows/Excel remains blocked.')
  }
  if (macLiveState.evidenceStatus === 'blocked') {
    limitations.push('Mac AX live capture over plain SSH fails closed with ax-untrusted (no TCC Accessibility grant); only the offline self-test, source scan and negative checks are verified.')
  }

  return {
    version: 1,
    evidenceDir: dir,
    ok: failures.length === 0,
    buckets: [...BUCKETS],
    counts,
    evidence,
    rows,
    omittedRows,
    failures,
    limitations,
  }
}

function summarizeMeasured(row) {
  if (!row.measured) return '—'
  if (row.id === 'macos-studio-v2') {
    const { live, packed } = row.measured
    return `live ${live.checksPassed}/${live.checksTotal} (${live.totalMs}ms), packed ${packed.checksPassed}/${packed.checksTotal} (${packed.totalMs}ms)`
  }
  if (row.id === 'macos-router') {
    const m = row.measured
    return `T0 p50=${m.tier0P50Ms}ms p95=${m.tier0P95Ms}ms (0 model calls), refusals=${m.refusals}, adv=${m.adversarialBlocked}`
  }
  if (row.id === 'macos-collab-1800f') {
    const m = row.measured
    return `${m.frames}f, audioMatch=${m.audioMatches}, overlap=${m.overlapMs}ms, render=${m.renderElapsedMs}ms`
  }
  if (row.id === 'linux-five-hour-endurance') {
    const r = row.measured.result
    return `${r.elapsedSeconds.toFixed(1)}s wall, ${r.dispatches} dispatches, active=${r.activeSeconds ?? '?'}s, peakRSS=${r.peakChildRssKiB ?? '?'}KiB`
  }
  return summarizeOptional(row)
}

export function summarizeOptional(row) {
  const m = row.measured
  if (!m) return '\u2014'
  switch (row.id) {
    case 'full-loop-exam':
      return `${m.stagesPassed}/${m.stagesTotal} stages, ${m.totalChecks ?? '?'} checks`
    case 'rollback-safety':
      return `${m.checksPassed}/${m.checksTotal} rollback checks`
    case 'chaos-fault-injection':
      return `${m.passedScenarios}/${m.totalScenarios} fault scenarios`
    case 'studio-v2-e2e-restart':
      return `${m.sessions} sessions, duplicate edit prevented, trajectory audit valid`
    case 'windows-uia-replay':
      return `${m.passed}/${m.total} offline cases (${m.mustResolve} resolve, ${m.mustRefuse} refuse)`
    case 'mac-ax-scene-offline':
      return `${m.controls} controls, ${m.checksPassed}/${m.checksTotal} self-checks, ${m.negativesPassed}/${m.negativesTotal} negatives, 0 forbidden hits`
    case 'mac-ax-scene-live':
      return m.live === 'verified' ? 'live capture verified' : 'blocked: ax-untrusted over SSH'
    default:
      return '\u2014'
  }
}

// One Markdown table cell or list item: no line breaks, controls, pipes or backticks can escape it (QR-4).
export function mdCell(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
}

export function formatMarkdownSummary(report) {
  const lines = [
    '# 48-Hour Qualification Matrix',
    '',
    `Overall evidence check: **${report.ok ? 'PASS (no failing present evidence)' : 'FAIL'}** ` +
      `(verified-synthetic: ${report.counts['verified-synthetic']}, dev-exercise: ${report.counts['dev-exercise']}, ` +
      `blocked: ${report.counts.blocked}, unmeasured: ${report.counts.unmeasured})`,
    '',
    '| Platform | Capability | Bucket | Evidence | Measured Summary | Source Pins (SHA-256) |',
    '|---|---|---|---|---|---|',
  ]
  for (const row of report.rows) {
    const pins = Object.entries(row.pins)
      .map(([f, h]) => `${mdCell(f)}: \`${typeof h === 'string' && /^[0-9a-f]{64}$/.test(h) ? h.slice(0, 12) : 'missing'}\``)
      .join(', ') || '—'
    lines.push(
      `| ${mdCell(row.platform)} | ${mdCell(row.capability)} | \`${mdCell(row.bucket)}\` | ${mdCell(row.evidenceStatus)} | ` +
        `${mdCell(summarizeMeasured(row))} | ${pins} |`,
    )
  }
  if (Array.isArray(report.omittedRows) && report.omittedRows.length) {
    lines.push('', '## Rows Without Evidence', ...report.omittedRows.map(o => `- ${mdCell(o.id)}: missing ${mdCell(o.files.join(', '))}`))
  }
  if (report.failures.length) {
    lines.push('', '## Failures', ...report.failures.map(f => `- ${mdCell(f)}`))
  }
  lines.push('', '## Limitations', ...report.limitations.map(l => `- ${mdCell(l)}`), '')
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const markdown = args.includes('--markdown')
  const pos = args.filter(a => !a.startsWith('--'))
  const unknown = args.filter(a => a.startsWith('--') && a !== '--markdown')
  if (pos.length !== 1 || unknown.length > 0) {
    console.error('Usage: node replay/qualify-report.mjs <evidence-dir> [--markdown]')
    process.exitCode = 1
  } else {
    try {
      const report = auditEvidenceDir(pos[0])
      console.log(markdown ? formatMarkdownSummary(report) : JSON.stringify(report, null, 2))
      if (!report.ok) process.exitCode = 1
    } catch (error) {
      console.log(JSON.stringify({ ok: false, failures: [error?.message ?? String(error)] }, null, 2))
      process.exitCode = 1
    }
  }
}
