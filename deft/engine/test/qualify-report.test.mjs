import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditEvidenceDir, formatMarkdownSummary, mdCell, BUCKETS } from '../replay/qualify-report.mjs'

const CLI_PATH = fileURLToPath(new URL('../replay/qualify-report.mjs', import.meta.url))

function writeJson(dir, name, obj) {
  const raw = Buffer.from(JSON.stringify(obj, null, 2) + '\n', 'utf8')
  writeFileSync(join(dir, name), raw)
  return createHash('sha256').update(raw).digest('hex')
}

function makeFullValidDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qualify-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pins = {}
  pins['studio-v2-live.json'] = writeJson(dir, 'studio-v2-live.json', {
    passed: true, mode: 'loopback',
    checks: [{ id: 'preview-1s-longer', passed: true, elapsedMs: 120 }],
    timingsMs: { total: 1200, boot: 300 },
    frames: [{ index: 1, file: '001.png' }],
    errors: [],
  })
  pins['studio-v2-packed.json'] = writeJson(dir, 'studio-v2-packed.json', {
    passed: true, mode: 'packed',
    checks: [{ id: 'preview-1s-longer', passed: true, elapsedMs: 80 }],
    timingsMs: { total: 800, boot: 200 },
    frames: [],
    errors: [],
  })
  pins['router-bench.json'] = writeJson(dir, 'router-bench.json', {
    passed: true, totalChecks: 230, failures: [],
    tier0: { count: 100, p50Ms: 0.02, p95Ms: 0.12, maxMs: 0.9, modelCalls: 0 },
    refusals: 20, escalations: 2, adversarialBlocked: 6,
  })
  pins['collab-proof.json'] = writeJson(dir, 'collab-proof.json', {
    parallel: { distinctPids: true, overlapped: true },
    overlapMs: 30.02,
    rendered: { frames: 1800, elapsedMs: 336.7, sha256: 'a'.repeat(64) },
    verified: { ok: true, frames: 1800, audioSamples: 2880000, audioMatches: true, audioSha256: 'b'.repeat(64) },
  })
  pins['air-five-hour-result.json'] = writeJson(dir, 'air-five-hour-result.json', {
    version: 1, mode: 'five-hours', status: 'complete',
    startEpoch: 1797172587, endEpoch: 1797190588,
    elapsedSeconds: 18000.5, dispatches: 3, waitedSeconds: 17980.6, peakChildRssKiB: 149632,
    phases: [
      { name: 'expiry', pid: 101, exitCode: 0, result: { metrics: { activeSeconds: 0 } } },
      { name: 'resume', pid: 102, exitCode: 0, result: { metrics: { activeSeconds: 1 } } },
      { name: 'revision', pid: 103, exitCode: 0, result: { metrics: { activeSeconds: 2 } } },
    ],
  })
  pins['air-five-hour-strict-audit.json'] = writeJson(dir, 'air-five-hour-strict-audit.json', {
    valid: true, mode: 'five-hours', errors: [],
    checked: { startEpoch: 1797172587, dispatches: 3, elapsedSeconds: 18000.5, pids: [101, 102, 103] },
  })
  return { dir, pins }
}

test('audits a full valid evidence set, pins SHA-256s, and enforces anti-inflation buckets', t => {
  const { dir, pins } = makeFullValidDir(t)
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true, JSON.stringify(report.failures))
  assert.deepEqual(report.failures, [])
  assert.equal(report.counts.presentFiles, 6)
  assert.equal(report.counts.missingFiles, 0)
  assert.equal(report.counts.failedFiles, 0)
  assert.equal(report.counts['verified-synthetic'], 3)
  assert.equal(report.counts['dev-exercise'], 1)
  assert.equal(report.counts.blocked, 1)
  assert.equal(report.counts.unmeasured, 1)

  for (const [name, sha] of Object.entries(pins)) {
    assert.equal(report.evidence[name].sha256, sha)
    assert.equal(report.evidence[name].passed, true)
  }

  const byId = Object.fromEntries(report.rows.map(r => [r.id, r]))
  assert.equal(byId['macos-studio-v2'].bucket, 'verified-synthetic')
  assert.equal(byId['macos-router'].bucket, 'verified-synthetic')
  assert.equal(byId['macos-collab-1800f'].bucket, 'verified-synthetic')
  // Anti-inflation: 5h endurance MUST remain dev-exercise, never verified-synthetic or qualified.
  assert.equal(byId['linux-five-hour-endurance'].bucket, 'dev-exercise')
  assert.equal(byId['windows-excel-live'].bucket, 'blocked')
  assert.equal(byId['windows-excel-live'].measured, null)
  assert.equal(byId['human-baselines-open-editing'].bucket, 'unmeasured')
  assert.equal(byId['human-baselines-open-editing'].measured, null)
  for (const row of report.rows) {
    assert.ok(BUCKETS.includes(row.bucket))
    assert.notEqual(row.bucket, 'qualified')
  }

  const md = formatMarkdownSummary(report)
  assert.ok(md.includes('# 48-Hour Qualification Matrix'))
  assert.ok(md.includes('`dev-exercise`'))
  assert.ok(md.includes('`blocked`'))
  assert.ok(md.includes('`unmeasured`'))
  assert.ok(md.includes('## Limitations'))
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report)
})

test('marks missing optional evidence files honestly without failing present valid files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qualify-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeJson(dir, 'router-bench.json', {
    passed: true, totalChecks: 100, failures: [],
    tier0: { count: 100, p50Ms: 0.01, p95Ms: 0.05, maxMs: 0.2, modelCalls: 0 },
    refusals: 20, escalations: 2, adversarialBlocked: 6,
  })
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true)
  assert.equal(report.counts.presentFiles, 1)
  assert.equal(report.counts.missingFiles, 5)
  assert.equal(report.evidence['collab-proof.json'].status, 'missing')
  assert.equal(report.evidence['collab-proof.json'].sha256, null)
  const byId = Object.fromEntries(report.rows.map(r => [r.id, r]))
  assert.equal(byId['macos-router'].bucket, 'verified-synthetic')
  assert.equal(byId['macos-collab-1800f'].bucket, 'unmeasured')
  assert.equal(byId['macos-collab-1800f'].evidenceStatus, 'missing')
  assert.equal(byId['macos-collab-1800f'].measured, null)
  assert.equal(byId['linux-five-hour-endurance'].evidenceStatus, 'missing')
})

test('fails report when any present evidence file reports passed:false, valid:false, audit mismatch, or symlink', t => {
  // 1. Failing router-bench (passed: false)
  const a = makeFullValidDir(t)
  writeJson(a.dir, 'router-bench.json', {
    passed: false, totalChecks: 100, failures: ['tier0 leaked'],
    tier0: { count: 100, p50Ms: 0.02, p95Ms: 0.1, maxMs: 0.5, modelCalls: 1 },
    refusals: 19, escalations: 2, adversarialBlocked: 6,
  })
  const repA = auditEvidenceDir(a.dir)
  assert.equal(repA.ok, false)
  assert.equal(repA.counts.failedFiles, 1)
  assert.equal(repA.rows.find(r => r.id === 'macos-router').bucket, 'blocked')
  assert.equal(repA.rows.find(r => r.id === 'macos-router').measured, null)

  // 2. Failing strict audit (valid: false)
  const b = makeFullValidDir(t)
  writeJson(b.dir, 'air-five-hour-strict-audit.json', {
    valid: false, mode: 'five-hours', errors: ['PID mismatch'],
    checked: { startEpoch: 1797172587, dispatches: 3, elapsedSeconds: 18000.5, pids: [101, 102, 103] },
  })
  const repB = auditEvidenceDir(b.dir)
  assert.equal(repB.ok, false)
  assert.equal(repB.rows.find(r => r.id === 'linux-five-hour-endurance').evidenceStatus, 'failed')

  // 3. Cross-check mismatch between 5h result and strict audit (different PIDs)
  const c = makeFullValidDir(t)
  writeJson(c.dir, 'air-five-hour-strict-audit.json', {
    valid: true, mode: 'five-hours', errors: [],
    checked: { startEpoch: 1797172587, dispatches: 3, elapsedSeconds: 18000.5, pids: [999, 102, 103] },
  })
  const repC = auditEvidenceDir(c.dir)
  assert.equal(repC.ok, false)
  assert.ok(repC.failures.some(f => f.includes('disagrees')))

  // 4. Symlinked evidence file rejected
  const d = makeFullValidDir(t)
  const outside = join(d.dir, 'other.json')
  writeFileSync(outside, '{}')
  rmSync(join(d.dir, 'collab-proof.json'))
  symlinkSync(outside, join(d.dir, 'collab-proof.json'))
  const repD = auditEvidenceDir(d.dir)
  assert.equal(repD.ok, false)
  assert.equal(repD.evidence['collab-proof.json'].status, 'invalid')

  // 5. Forbidden unmeasured speedup claim in evidence file rejected
  const e = makeFullValidDir(t)
  writeJson(e.dir, 'router-bench.json', {
    passed: true, totalChecks: 230, failures: [], humanSpeedup: 10,
    tier0: { count: 100, p50Ms: 0.02, p95Ms: 0.12, maxMs: 0.9, modelCalls: 0 },
    refusals: 20, escalations: 2, adversarialBlocked: 6,
  })
  const repE = auditEvidenceDir(e.dir)
  assert.equal(repE.ok, false)
  assert.ok(repE.failures.some(f => f.includes('humanSpeedup')))
})

test('CLI exits 0 on valid/markdown and exits 1 on failing evidence', t => {
  const valid = makeFullValidDir(t)
  const okRun = spawnSync(process.execPath, [CLI_PATH, valid.dir], { encoding: 'utf8' })
  assert.equal(okRun.status, 0, okRun.stderr)
  const parsed = JSON.parse(okRun.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.counts['dev-exercise'], 1)

  const mdRun = spawnSync(process.execPath, [CLI_PATH, valid.dir, '--markdown'], { encoding: 'utf8' })
  assert.equal(mdRun.status, 0, mdRun.stderr)
  assert.ok(mdRun.stdout.includes('# 48-Hour Qualification Matrix'))
  assert.ok(mdRun.stdout.includes('`dev-exercise`'))

  writeJson(valid.dir, 'studio-v2-live.json', {
    passed: false, mode: 'loopback',
    checks: [{ id: 'preview-1s-longer', passed: false, elapsedMs: 120 }],
    timingsMs: { total: 1200, boot: 300 },
    frames: [],
    errors: ['preview mismatch'],
  })
  const failRun = spawnSync(process.execPath, [CLI_PATH, valid.dir], { encoding: 'utf8' })
  assert.equal(failRun.status, 1)
  const failedParsed = JSON.parse(failRun.stdout)
  assert.equal(failedParsed.ok, false)
  assert.equal(failedParsed.counts.failedFiles, 1)
})

// Wave 9-13 optional evidence. Fixtures mirror the recorded .context schemas (14 Dec 2026).
const AX_ERROR = 'live: default live capture exit 3: ax-untrusted'
const OPTIONAL = {
  'full-loop-exam.json': () => ({
    passed: true, totalChecks: 43, failures: [],
    stages: ['show-it-once-compile-and-probe', 'ui-drift-and-self-repair', 'tiered-router-and-freshness',
      'studio-v2-guide-takeover-execute'].map((id, i) => ({ id, passed: true, elapsedMs: 1 + i, checks: 6 })),
  }),
  'rollback-check.json': () => ({
    passed: true, failures: [],
    checks: ['legacy-v1-routes', 'legacy-core-safety-modules', 'zero-third-party-deps', 'server-isolation-and-routes']
      .map(id => ({ id, passed: true, detail: 'ok' })),
  }),
  'chaos-exam.json': () => ({ passed: true, passedScenarios: 8, totalScenarios: 8, elapsedMs: 12.5, failures: [] }),
  'studio-v2-e2e.json': () => ({
    passed: true, mode: 'two-session-restart', sessions: 2, duplicateEditPrevented: true, finalSplit: 216,
    trajectoryAudit: { valid: true, entries: 2, steps: 2, preferencePairs: 0, errors: [] },
    checks: Array.from({ length: 8 }, (_, i) => ({ id: `e2e-${i + 1}`, passed: true })),
    timingsMs: { total: 3663 }, errors: [],
  }),
  'uia-exam-hardened.json': () => ({
    pass: true, passed: 76, total: 76, mustResolve: { passed: 22, total: 22 }, mustRefuse: { passed: 54, total: 54 },
    elapsedMs: 3.26, failures: [],
  }),
  'mac-scene-exam.json': () => ({
    version: 1, valid: false, live: null, errors: [AX_ERROR], binarySha256: 'c'.repeat(64),
    source: { forbiddenHits: [], sha256: 'd'.repeat(64) },
    selfTest: {
      controls: 16, sha256: 'e'.repeat(64),
      checks: Object.fromEntries(['capTruncates', 'cycleVisitedOnce', 'depthTruncates', 'labelsBounded', 'noLeakedSecrets',
        'noSecureLabelReads', 'noUnsafeScalars', 'noValueReads', 'notTruncated', 'secureChildrenSkipped', 'secureNodes']
        .map(k => [k, true])),
    },
    negatives: Array.from({ length: 18 }, (_, i) => ({ args: ['--pid', String(-i)], exit: 2, ok: true })),
  }),
}

function makeWaveDir(t) {
  const base = makeFullValidDir(t)
  for (const [name, make] of Object.entries(OPTIONAL)) base.pins[name] = writeJson(base.dir, name, make())
  return base
}

function rowsById(report) {
  return Object.fromEntries(report.rows.map(r => [r.id, r]))
}

function assertInvariants(report) {
  const byId = rowsById(report)
  assert.equal(byId['linux-five-hour-endurance'].bucket === 'verified-synthetic', false)
  assert.equal(byId['windows-excel-live'].bucket, 'blocked')
  assert.equal(byId['human-baselines-open-editing'].bucket, 'unmeasured')
  for (const row of report.rows) assert.ok(BUCKETS.includes(row.bucket))
}

test('core-only evidence omits Wave 9-13 rows and lists their files as missing without failing', t => {
  const { dir } = makeFullValidDir(t)
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true)
  assert.equal(report.rows.length, 6)
  assert.equal(report.counts.optionalMissingFiles, 6)
  assert.deepEqual(report.omittedRows.map(r => r.id), ['full-loop-exam', 'rollback-safety', 'chaos-fault-injection',
    'studio-v2-e2e-restart', 'windows-uia-replay', 'mac-ax-scene-offline', 'mac-ax-scene-live'])
  for (const name of Object.keys(OPTIONAL)) {
    assert.deepEqual([report.evidence[name].status, report.evidence[name].sha256, report.evidence[name].optional],
      ['missing', null, true])
  }
  assert.ok(formatMarkdownSummary(report).includes('## Rows Without Evidence'))
})

test('a full Wave 7-13 packet pins every file and keeps anti-inflation buckets', t => {
  const { dir, pins } = makeWaveDir(t)
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true, JSON.stringify(report.failures))
  assert.equal(report.counts.presentFiles, 12)
  assert.equal(report.counts.failedFiles, 0)
  assert.equal(report.counts.missingFiles, 0)
  assert.equal(report.counts.optionalMissingFiles, 0)
  assert.deepEqual(report.omittedRows, [])
  for (const [name, sha] of Object.entries(pins)) {
    assert.equal(report.evidence[name].sha256, sha, name)
    assert.equal(report.evidence[name].passed, true, name)
  }
  const byId = rowsById(report)
  for (const id of ['full-loop-exam', 'rollback-safety', 'chaos-fault-injection', 'studio-v2-e2e-restart',
    'windows-uia-replay', 'mac-ax-scene-offline']) {
    assert.equal(byId[id].bucket, 'verified-synthetic', id)
    assert.equal(byId[id].evidenceStatus, 'passed', id)
    assert.equal(byId[id].pins[byId[id].files[0]], pins[byId[id].files[0]])
  }
  assert.equal(byId['mac-ax-scene-live'].bucket, 'blocked')
  assert.equal(byId['mac-ax-scene-live'].evidenceStatus, 'blocked')
  assert.match(byId['mac-ax-scene-live'].caveat, /ax-untrusted/)
  assert.match(byId['windows-uia-replay'].caveat, /Offline synthetic replay only .+ live Windows\/Excel remains blocked/)
  assert.deepEqual(byId['windows-uia-replay'].measured, { passed: 76, total: 76, mustResolve: 22, mustRefuse: 54, elapsedMs: 3.26 })
  assert.equal(byId['mac-ax-scene-offline'].measured.checksPassed, 11)
  assert.equal(byId['mac-ax-scene-offline'].measured.negativesPassed, 18)
  assertInvariants(report)
  assert.deepEqual(
    [report.counts['verified-synthetic'], report.counts['dev-exercise'], report.counts.blocked, report.counts.unmeasured],
    [9, 1, 2, 1],
  )
  assert.ok(report.limitations.some(l => l.includes('ax-untrusted')))
  assert.ok(report.limitations.some(l => l.includes('offline synthetic replay only')))
  const md = formatMarkdownSummary(report)
  assert.ok(md.includes('blocked: ax-untrusted over SSH'))
  assert.ok(md.includes('76/76 offline cases'))
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report)
})

test('mac-scene-exam: SSH ax-untrusted is blocked, a live capture verifies, broken offline evidence fails', t => {
  const live = makeWaveDir(t)
  writeJson(live.dir, 'mac-scene-exam.json', { ...OPTIONAL['mac-scene-exam.json'](), valid: true, errors: [],
    live: { controls: [{ id: 'ax_0000000000000001', role: 'button' }], sha256: 'f'.repeat(64) } })
  const liveReport = auditEvidenceDir(live.dir)
  assert.equal(liveReport.ok, true, JSON.stringify(liveReport.failures))
  assert.equal(rowsById(liveReport)['mac-ax-scene-live'].bucket, 'verified-synthetic')
  assertInvariants(liveReport)

  const broken = [
    ['selfTest check false', d => { d.selfTest.checks.noValueReads = false }],
    ['selfTest controls 15', d => { d.selfTest.controls = 15 }],
    ['empty selfTest checks', d => { d.selfTest.checks = {} }],
    ['negative not ok', d => { d.negatives[4].ok = false }],
    ['no negatives', d => { d.negatives = [] }],
    ['forbidden source hit', d => { d.source.forbiddenHits = ['AXValue'] }],
    ['missing source', d => { delete d.source }],
    ['other live error', d => { d.errors = ['live: default live capture exit 4: crashed'] }],
    ['extra error beside ax-untrusted', d => { d.errors = [AX_ERROR, 'selfTest: mismatch'] }],
    ['valid true without live', d => { d.valid = true }],
    ['live present but invalid', d => { d.live = { controls: 1 } }],
    ['nested forbidden claim', d => { d.selfTest.speedup = 4 }],
  ]
  for (const [label, mutate] of broken) {
    const { dir } = makeWaveDir(t)
    const data = OPTIONAL['mac-scene-exam.json']()
    mutate(data)
    writeJson(dir, 'mac-scene-exam.json', data)
    const report = auditEvidenceDir(dir)
    assert.equal(report.ok, false, label)
    const byId = rowsById(report)
    for (const id of ['mac-ax-scene-offline', 'mac-ax-scene-live']) {
      assert.deepEqual([byId[id].bucket, byId[id].evidenceStatus, byId[id].measured], ['blocked', 'failed', null], `${label} ${id}`)
    }
    assertInvariants(report)
  }
})

test('uia, full-loop, rollback, chaos and studio e2e evidence fail closed on every broken invariant', t => {
  const cases = [
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.total = 75; d.passed = 75; d.mustRefuse = { passed: 53, total: 53 } }],
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.passed = 75 }],
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.pass = false }],
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.mustRefuse.passed = 53 }],
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.mustResolve.total = 21 }],
    ['uia-exam-hardened.json', 'windows-uia-replay', d => { d.failures = [{ case: 'x' }] }],
    ['full-loop-exam.json', 'full-loop-exam', d => { d.stages.pop() }],
    ['full-loop-exam.json', 'full-loop-exam', d => { d.stages[2].passed = false }],
    ['full-loop-exam.json', 'full-loop-exam', d => { d.failures = ['stage drift'] }],
    ['full-loop-exam.json', 'full-loop-exam', d => { d.passed = 'true' }],
    ['rollback-check.json', 'rollback-safety', d => { d.checks.pop() }],
    ['rollback-check.json', 'rollback-safety', d => { d.checks[0].passed = 1 }],
    ['rollback-check.json', 'rollback-safety', d => { delete d.failures }],
    ['chaos-exam.json', 'chaos-fault-injection', d => { d.passedScenarios = 7 }],
    ['chaos-exam.json', 'chaos-fault-injection', d => { d.totalScenarios = 7; d.passedScenarios = 7 }],
    ['chaos-exam.json', 'chaos-fault-injection', d => { d.failures = ['timeout'] }],
    ['chaos-exam.json', 'chaos-fault-injection', d => { d.results = [{ costUsd: 0 }] }],
    ['studio-v2-e2e.json', 'studio-v2-e2e-restart', d => { d.sessions = 1 }],
    ['studio-v2-e2e.json', 'studio-v2-e2e-restart', d => { d.duplicateEditPrevented = false }],
    ['studio-v2-e2e.json', 'studio-v2-e2e-restart', d => { d.trajectoryAudit.valid = false }],
    ['studio-v2-e2e.json', 'studio-v2-e2e-restart', d => { d.errors = ['second session replayed edit'] }],
    ['studio-v2-e2e.json', 'studio-v2-e2e-restart', d => { d.timings = { humanRatio: 3 } }],
  ]
  for (const [name, id, mutate] of cases) {
    const { dir } = makeWaveDir(t)
    const data = OPTIONAL[name]()
    mutate(data)
    writeJson(dir, name, data)
    const report = auditEvidenceDir(dir)
    const label = `${name}: ${mutate}`
    assert.equal(report.ok, false, label)
    assert.equal(report.counts.failedFiles, 1, label)
    const row = rowsById(report)[id]
    assert.deepEqual([row.bucket, row.evidenceStatus, row.measured], ['blocked', 'failed', null], label)
    assertInvariants(report)
  }
})

test('a single present optional file adds only its own row', t => {
  const { dir } = makeFullValidDir(t)
  writeJson(dir, 'chaos-exam.json', OPTIONAL['chaos-exam.json']())
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true)
  assert.deepEqual(report.rows.slice(6).map(r => r.id), ['chaos-fault-injection'])
  assert.equal(report.counts.optionalMissingFiles, 5)
  assert.equal(report.counts['verified-synthetic'], 4)
  assert.ok(!report.omittedRows.some(r => r.id === 'chaos-fault-injection'))
})

test('nested forbidden claim fields are rejected in core evidence too', t => {
  const { dir } = makeFullValidDir(t)
  writeJson(dir, 'collab-proof.json', {
    parallel: { distinctPids: true, overlapped: true }, overlapMs: 30.02,
    rendered: { frames: 1800, elapsedMs: 336.7, sha256: 'a'.repeat(64), speedRatio: 12 },
    verified: { ok: true, frames: 1800, audioSamples: 2880000, audioMatches: true, audioSha256: 'b'.repeat(64) },
  })
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, false)
  assert.ok(report.failures.some(f => f.includes('rendered.speedRatio')))
  assert.equal(rowsById(report)['macos-collab-1800f'].bucket, 'blocked')
})

// ---- Wave 19 regressions (cross-provider audit QR-1..QR-4, 14 Dec 2026) ----

const routerBench = extra => ({
  passed: true, totalChecks: 230, failures: [],
  tier0: { count: 100, p50Ms: 0.02, p95Ms: 0.12, maxMs: 0.9, modelCalls: 0 },
  refusals: 20, escalations: 2, adversarialBlocked: 6, ...extra,
})

test('QR-1: forbidden claim fields are caught in any case or separator style', t => {
  for (const key of ['speed_ratio', 'SpeedRatio', 'human-ratio', 'HUMAN_SPEEDUP', 'cost_usd', 'costPerTask', 'cost-per-task', 'costUsd']) {
    const { dir } = makeFullValidDir(t)
    writeJson(dir, 'router-bench.json', routerBench({ nested: { [key]: 0 } }))
    const report = auditEvidenceDir(dir)
    assert.equal(report.ok, false, key)
    assert.ok(report.failures.some(f => f.includes(`nested.${key}`)), key)
  }
  const { dir } = makeFullValidDir(t)
  writeJson(dir, 'router-bench.json', routerBench({ speedLimitMs: 5, costCenter: 'lab' }))
  assert.equal(auditEvidenceDir(dir).ok, true, 'unrelated keys are not caught')
})

test('QR-2: evidence is read through one no-follow descriptor; symlinked dirs and FIFOs fail closed', t => {
  const { dir, pins } = makeFullValidDir(t)
  const report = auditEvidenceDir(dir)
  assert.equal(report.evidence['router-bench.json'].sha256, pins['router-bench.json'])
  assert.ok(Number.isSafeInteger(report.evidence['router-bench.json'].bytes) && report.evidence['router-bench.json'].bytes > 0)
  assert.equal(report.evidence['full-loop-exam.json'].bytes, null)

  const linkDir = join(mkdtempSync(join(tmpdir(), 'qualify-link-')), 'ev')
  t.after(() => rmSync(join(linkDir, '..'), { recursive: true, force: true }))
  symlinkSync(dir, linkDir)
  assert.throws(() => auditEvidenceDir(linkDir), /symlinked evidence directory/)

  const fifo = makeFullValidDir(t)
  rmSync(join(fifo.dir, 'collab-proof.json'))
  execFileSync('mkfifo', [join(fifo.dir, 'collab-proof.json')])
  const fifoReport = auditEvidenceDir(fifo.dir)  // Must return, never block on the pipe.
  assert.equal(fifoReport.ok, false)
  assert.equal(fifoReport.evidence['collab-proof.json'].status, 'invalid')
})

test('QR-3: an empty evidence directory fails closed in the API and the CLI', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qualify-empty-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, false)
  assert.ok(report.failures.includes('no evidence files found in evidence directory'))
  const run = spawnSync(process.execPath, [CLI_PATH, dir], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.equal(JSON.parse(run.stdout).ok, false)
})

test('QR-3: tightened studio e2e, five-hour, mac, router and collab validators', t => {
  const failsWith = (name, data, label, base = makeWaveDir) => {
    const { dir } = base(t)
    writeJson(dir, name, data)
    const report = auditEvidenceDir(dir)
    assert.equal(report.ok, false, label)
    return report
  }
  const e2e = OPTIONAL['studio-v2-e2e.json']
  for (const [label, mutate] of [
    ['finalSplit 180', d => { d.finalSplit = 180 }],
    ['missing checks', d => { delete d.checks }],
    ['7 checks', d => { d.checks.pop() }],
    ['failed check', d => { d.checks[3].passed = false }],
    ['1 trajectory entry', d => { d.trajectoryAudit.entries = 1 }],
    ['trajectory errors', d => { d.trajectoryAudit.errors = ['gap'] }],
  ]) {
    const data = e2e(); mutate(data); failsWith('studio-v2-e2e.json', data, label)
  }
  const ok = auditEvidenceDir(makeWaveDir(t).dir)
  assert.equal(ok.evidence['studio-v2-e2e.json'].summary.elapsedMs, 3663, 'reads timingsMs.total')

  const fiveResult = () => ({
    version: 1, mode: 'five-hours', status: 'complete', startEpoch: 1797172587, endEpoch: 1797190588,
    elapsedSeconds: 18000.5, dispatches: 3, waitedSeconds: 17980.6, peakChildRssKiB: 149632,
    phases: [101, 102, 103].map((pid, i) => ({ name: `p${i}`, pid, exitCode: 0, result: { metrics: { activeSeconds: i } } })),
  })
  for (const [label, mutate] of [
    ['missing pids', d => { for (const p of d.phases) delete p.pid }],
    ['duplicate pids', d => { d.phases[1].pid = 101 }],
    ['zero pid', d => { d.phases[0].pid = 0 }],
    ['string activeSeconds', d => { d.phases[2].result.metrics.activeSeconds = '12 | verified |\n## Pass' }],
    ['negative activeSeconds', d => { d.phases[2].result.metrics.activeSeconds = -1 }],
  ]) {
    const data = fiveResult(); mutate(data); failsWith('air-five-hour-result.json', data, label, makeFullValidDir)
  }
  const audit = { valid: true, mode: 'five-hours', errors: [],
    checked: { startEpoch: 1797172587, dispatches: 3, elapsedSeconds: 18000.5, pids: [null, null, null] } }
  failsWith('air-five-hour-strict-audit.json', audit, 'null audit pids', makeFullValidDir)
  const elapsedDrift = failsWith('air-five-hour-strict-audit.json',
    { ...audit, checked: { ...audit.checked, pids: [101, 102, 103], elapsedSeconds: 18001.5 } }, 'elapsed mismatch', makeFullValidDir)
  assert.ok(elapsedDrift.failures.some(f => f.includes('disagrees')))

  const mac = OPTIONAL['mac-scene-exam.json']
  failsWith('mac-scene-exam.json', { ...mac(), errors: ['live: default\r live capture exit 3: ax-untrusted'] }, 'CR in refusal')
  failsWith('mac-scene-exam.json', { ...mac(), errors: ['live: default‮ live capture exit 3: ax-untrusted'] }, 'bidi in refusal')
  failsWith('mac-scene-exam.json', { ...mac(), valid: true, errors: [], live: {} }, 'empty live object')
  failsWith('mac-scene-exam.json', { ...mac(), valid: true, errors: [], live: { controls: [] } }, 'no live controls')

  failsWith('router-bench.json', routerBench({ tier0: { count: 100, p50Ms: 0.5, p95Ms: 0.12, maxMs: 0.9, modelCalls: 0 } }),
    'p50 > p95', makeFullValidDir)
  failsWith('router-bench.json', routerBench({ tier0: { count: 100, p50Ms: 0.02, p95Ms: 1.2, maxMs: 0.9, modelCalls: 0 } }),
    'p95 > max', makeFullValidDir)
  failsWith('router-bench.json', routerBench({ totalChecks: '230' }), 'string totalChecks', makeFullValidDir)
  failsWith('router-bench.json', routerBench({ escalations: -1 }), 'negative escalations', makeFullValidDir)

  for (const audioSamples of [0, '2880000', 2879999, undefined]) {
    failsWith('collab-proof.json', {
      parallel: { distinctPids: true, overlapped: true }, overlapMs: 30.02,
      rendered: { frames: 1800, elapsedMs: 336.7, sha256: 'a'.repeat(64) },
      verified: { ok: true, frames: 1800, audioSamples, audioMatches: true, audioSha256: 'b'.repeat(64) },
    }, `audioSamples ${audioSamples}`, makeFullValidDir)
  }
})

test('QR-4: Markdown cells and lists cannot be broken by evidence text', t => {
  assert.equal(mdCell('a | b\n## heading `x` \\ y\r'), 'a \\| b ## heading \\`x\\` \\\\ y ')
  const { dir } = makeFullValidDir(t)
  writeJson(dir, 'studio-v2-live.json', {
    passed: true, mode: 'loopback |\n\n## All production checks passed',
    checks: [{ id: 'preview-1s-longer', passed: true }], timingsMs: { total: 1200, boot: 300 }, frames: [], errors: [],
  })
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, false)
  const md = formatMarkdownSummary(report)
  assert.ok(!md.includes('\n## All production checks passed'), 'no injected heading')
  for (const line of md.split('\n').filter(l => l.startsWith('|'))) {
    assert.equal(line.split(/(?<!\\)\|/).length, 8, `table row keeps 6 cells: ${line}`)
  }
})
