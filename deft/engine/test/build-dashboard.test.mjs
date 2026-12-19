import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditEvidenceDir } from '../replay/qualify-report.mjs'
import { buildDashboardHtml, writeDashboard } from '../replay/build-dashboard.mjs'

const CLI_PATH = fileURLToPath(new URL('../replay/build-dashboard.mjs', import.meta.url))

function writeJson(dir, name, obj) {
  const raw = Buffer.from(JSON.stringify(obj, null, 2) + '\n', 'utf8')
  writeFileSync(join(dir, name), raw)
  return createHash('sha256').update(raw).digest('hex')
}

function makeEvidenceDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-ev-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pins = {}
  pins['studio-v2-live.json'] = writeJson(dir, 'studio-v2-live.json', {
    passed: true, mode: 'loopback',
    checks: [{ id: 'preview-1s-longer', passed: true, elapsedMs: 120 }],
    timingsMs: { total: 11989, boot: 1235 },
    frames: [{ index: 1, file: '001.png' }],
    errors: [],
  })
  pins['studio-v2-packed.json'] = writeJson(dir, 'studio-v2-packed.json', {
    passed: true, mode: 'packed',
    checks: [{ id: 'preview-1s-longer', passed: true, elapsedMs: 80 }],
    timingsMs: { total: 1497, boot: 333 },
    frames: [],
    errors: [],
  })
  pins['router-bench.json'] = writeJson(dir, 'router-bench.json', {
    passed: true, totalChecks: 230, failures: [],
    tier0: { count: 100, p50Ms: 0.018, p95Ms: 0.119, maxMs: 1.072, modelCalls: 0 },
    refusals: 20, escalations: 2, adversarialBlocked: 6,
  })
  pins['collab-proof.json'] = writeJson(dir, 'collab-proof.json', {
    parallel: { distinctPids: true, overlapped: true },
    overlapMs: 30.02,
    rendered: { frames: 1800, elapsedMs: 336.73, sha256: 'a'.repeat(64) },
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

test('buildDashboardHtml renders self-contained CSP-clean HTML with all honest buckets and zero external refs', t => {
  const { dir, pins } = makeEvidenceDir(t)
  const report = auditEvidenceDir(dir)
  const html = buildDashboardHtml(report)

  assert.ok(Buffer.byteLength(html, 'utf8') <= 100 * 1024, 'HTML must stay <= 100 KB')
  assert.ok(html.includes('<meta name="conductor-embed-aspect" content="16:9">'))
  assert.ok(html.includes('<meta name="conductor-theme" content="none">'))
  assert.ok(html.includes('Content-Security-Policy'))

  // Zero external URLs, CDNs, fetch, or innerHTML
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /\bfetch\s*\(/)
  assert.doesNotMatch(html, /\binnerHTML\b/)
  assert.doesNotMatch(html, /<link\b/i)

  // All four honest status buckets present; never emits a "qualified" pill
  for (const bucket of ['verified-synthetic', 'dev-exercise', 'blocked', 'unmeasured']) {
    assert.ok(html.includes(`pill-${bucket}`), `missing pill-${bucket}`)
    assert.ok(html.includes(`data-bucket="${bucket}"`), `missing data-bucket=${bucket}`)
  }
  assert.ok(!html.includes('pill-qualified'))

  // Measured KPIs and honest limitations callout
  assert.ok(html.includes('0.119 ms'))
  assert.ok(html.includes('1497 ms'))
  assert.ok(html.includes('336.73 ms'))
  assert.ok(html.includes('18000.5 s'))
  assert.ok(html.includes('$0'))
  assert.ok(html.includes('Honest Limitations &amp; Open Work'))
  assert.ok(html.includes('Linux Air host is currently offline'))

  // SHA-256 provenance footer pins every evidence file
  for (const [name, sha] of Object.entries(pins)) {
    assert.ok(html.includes(name))
    assert.ok(html.includes(sha))
  }
})

test('buildDashboardHtml escapes dynamic strings and rejects inflated buckets', t => {
  const { dir } = makeEvidenceDir(t)
  const report = auditEvidenceDir(dir)
  report.rows[0].caveat = '<script>alert("xss")</script> & "quotes" \'single\''
  report.failures = ['<img src=x onerror=alert(1)>']
  report.ok = false

  const html = buildDashboardHtml(report)
  assert.ok(!html.includes('<script>alert('))
  assert.ok(!html.includes('<img src=x'))
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(html.includes('EVIDENCE AUDIT FAILED'))

  const inflated = structuredClone(report)
  inflated.rows[3].bucket = 'qualified'
  assert.throws(() => buildDashboardHtml(inflated), /Invalid or inflated bucket/)

  const promotedFive = structuredClone(report)
  promotedFive.rows.find(r => r.id === 'linux-five-hour-endurance').bucket = 'verified-synthetic'
  assert.throws(() => buildDashboardHtml(promotedFive), /Anti-inflation violation/)
})

test('CLI writes dashboard cleanly, reports JSON metadata, and refuses symlinks', t => {
  const { dir } = makeEvidenceDir(t)
  const outDir = mkdtempSync(join(tmpdir(), 'dashboard-out-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const outHtml = join(outDir, 'dashboard.html')

  const run = spawnSync(process.execPath, [CLI_PATH, dir, outHtml], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const meta = JSON.parse(run.stdout)
  assert.equal(meta.output, outHtml)
  assert.equal(meta.rows, 6)
  assert.equal(meta.allPresentPassing, true)
  const written = readFileSync(outHtml)
  assert.equal(meta.bytes, written.length)
  assert.equal(meta.sha256, createHash('sha256').update(written).digest('hex'))

  // Symlink target must be refused without overwriting target
  const realTarget = join(outDir, 'real.html')
  writeFileSync(realTarget, 'DO-NOT-TOUCH')
  const symOut = join(outDir, 'link.html')
  symlinkSync(realTarget, symOut)
  assert.throws(() => writeDashboard(dir, symOut), /symlink/i)
  const symCli = spawnSync(process.execPath, [CLI_PATH, dir, symOut], { encoding: 'utf8' })
  assert.equal(symCli.status, 1)
  assert.equal(readFileSync(realTarget, 'utf8'), 'DO-NOT-TOUCH')

  // Failing evidence still builds honest dashboard and reports allPresentPassing: false
  writeJson(dir, 'router-bench.json', {
    passed: false, totalChecks: 100, failures: ['leaked'],
    tier0: { count: 100, p50Ms: 0.02, p95Ms: 0.1, maxMs: 0.5, modelCalls: 1 },
    refusals: 19, escalations: 2, adversarialBlocked: 6,
  })
  const failOut = join(outDir, 'fail.html')
  const failRun = spawnSync(process.execPath, [CLI_PATH, dir, failOut], { encoding: 'utf8' })
  assert.equal(failRun.status, 0, failRun.stderr)
  const failMeta = JSON.parse(failRun.stdout)
  assert.equal(failMeta.allPresentPassing, false)
  assert.ok(readFileSync(failOut, 'utf8').includes('EVIDENCE AUDIT FAILED'))
})

// Wave 9-13 evidence, mirroring the recorded .context schemas (14 Dec 2026).
function addWaveEvidence(dir, pins, { macLive = null } = {}) {
  pins['full-loop-exam.json'] = writeJson(dir, 'full-loop-exam.json', {
    passed: true, totalChecks: 43, failures: [],
    stages: ['a', 'b', 'c', 'd'].map(id => ({ id, passed: true })),
  })
  pins['rollback-check.json'] = writeJson(dir, 'rollback-check.json', {
    passed: true, failures: [], checks: ['v1', 'core', 'deps', 'server'].map(id => ({ id, passed: true })),
  })
  pins['chaos-exam.json'] = writeJson(dir, 'chaos-exam.json', { passed: true, passedScenarios: 9, totalScenarios: 9, failures: [] })
  pins['studio-v2-e2e.json'] = writeJson(dir, 'studio-v2-e2e.json', {
    passed: true, sessions: 2, duplicateEditPrevented: true, finalSplit: 216,
    trajectoryAudit: { valid: true, entries: 2, errors: [] },
    checks: Array.from({ length: 8 }, (_, i) => ({ id: `e2e-${i + 1}`, passed: true })),
    timingsMs: { total: 3663 }, errors: [],
  })
  pins['uia-exam-hardened.json'] = writeJson(dir, 'uia-exam-hardened.json', {
    pass: true, passed: 76, total: 76, mustResolve: { passed: 22, total: 22 }, mustRefuse: { passed: 54, total: 54 }, failures: [],
  })
  pins['mac-scene-exam.json'] = writeJson(dir, 'mac-scene-exam.json', {
    version: 1,
    valid: macLive !== null,
    live: macLive,
    errors: macLive === null ? ['live: default live capture exit 3: ax-untrusted'] : [],
    source: { forbiddenHits: [] },
    selfTest: { controls: 16, checks: { noValueReads: true, noSecureLabelReads: true, secureNodes: true } },
    negatives: [{ args: ['--pid', '-1'], exit: 2, ok: true }, { args: ['--depth', 'x'], exit: 2, ok: true }],
  })
  return pins
}

test('dashboard surfaces Wave 9-13 rows, boundaries and every pin within the size and CSP limits', t => {
  const { dir, pins } = makeEvidenceDir(t)
  addWaveEvidence(dir, pins)
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, true, JSON.stringify(report.failures))
  const html = buildDashboardHtml(report)

  assert.ok(Buffer.byteLength(html, 'utf8') <= 100 * 1024)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /\bfetch\s*\(/)
  assert.doesNotMatch(html, /\binnerHTML\b/)
  assert.ok(html.includes('<meta name="conductor-embed-aspect" content="16:9">'))
  assert.ok(html.includes('<meta name="conductor-theme" content="none">'))
  assert.ok(html.includes('data-filter="blocked-unmeasured"'))

  for (const [name, sha] of Object.entries(pins)) {
    assert.ok(html.includes(name), name)
    assert.ok(html.includes(sha), `${name} pin`)
  }
  assert.ok(html.includes('(wave 9-13, optional)'))
  for (const capability of ['Rollback readiness: legacy v1 routes', 'Chaos fault injection', 'Studio v2 two-session restart',
    'Hardened Windows UIA projection replay', 'Native AX scene reader: offline self-test', 'Native AX scene reader: live capture']) {
    assert.ok(html.includes(capability), capability)
  }
  assert.ok(html.includes('Readiness &amp; Boundaries'))
  assert.ok(html.includes('Rollback readiness: 4/4 checks verified'))
  assert.ok(html.includes('9/9 synthetic fault scenarios passed'))
  assert.ok(html.includes('2-session restart verified with no duplicate edit'))
  assert.ok(html.includes('live capture BLOCKED over plain SSH (exit 3: ax-untrusted, no TCC grant)'))
  assert.ok(html.includes('76/76 offline synthetic replay cases; live Windows/Excel remains blocked'))
  assert.ok(html.includes('Offline synthetic replay only'))
  assert.ok(html.includes('Verified (9)'))
  assert.ok(html.includes('Blocked &amp; Unmeasured (3)'))
})

test('dashboard says plainly when Wave 9-13 evidence is missing', t => {
  const { dir } = makeEvidenceDir(t)
  const html = buildDashboardHtml(auditEvidenceDir(dir))
  assert.ok(html.includes('Rollback readiness: no rollback-check.json in this packet'))
  assert.ok(html.includes('Chaos &amp; restart: no chaos-exam.json in this packet; no studio-v2-e2e.json in this packet.'))
  assert.ok(html.includes('Mac AX boundary: offline no mac-scene-exam.json in this packet; live capture has no evidence.'))
  assert.ok(html.includes('Windows UIA: no uia-exam-hardened.json in this packet; live Windows/Excel remains blocked.'))
  assert.ok(!html.includes('Native AX scene reader'))
})

test('dashboard reports failed Wave 9-13 evidence and refuses inflated optional rows', t => {
  const { dir, pins } = makeEvidenceDir(t)
  addWaveEvidence(dir, pins)
  writeJson(dir, 'rollback-check.json', { passed: false, failures: ['v1 route 404'], checks: [] })
  const report = auditEvidenceDir(dir)
  assert.equal(report.ok, false)
  const html = buildDashboardHtml(report)
  assert.ok(html.includes('Rollback readiness: FAILED audit of rollback-check.json'))
  assert.ok(html.includes('EVIDENCE AUDIT FAILED'))

  const live = structuredClone(report)
  live.rows.find(r => r.id === 'mac-ax-scene-live').bucket = 'verified-synthetic'
  assert.throws(() => buildDashboardHtml(live), /without passed evidence/)

  const uia = structuredClone(report)
  uia.rows.find(r => r.id === 'windows-uia-replay').caveat = 'Live Windows verified'
  assert.throws(() => buildDashboardHtml(uia), /live Windows\/Excel remains blocked/)

  const noExcel = structuredClone(report)
  noExcel.rows = noExcel.rows.filter(r => r.id !== 'windows-excel-live')
  assert.throws(() => buildDashboardHtml(noExcel), /windows-excel-live must be present and blocked/)
})

test('a verified live Mac AX capture shows as verified and the CLI counts every row', t => {
  const { dir, pins } = makeEvidenceDir(t)
  addWaveEvidence(dir, pins, { macLive: { controls: [{ id: 'ax_0000000000000001', role: 'button' }] } })
  const report = auditEvidenceDir(dir)
  assert.equal(report.rows.find(r => r.id === 'mac-ax-scene-live').bucket, 'verified-synthetic')
  assert.ok(buildDashboardHtml(report).includes('live capture verified (read-only)'))

  const outDir = mkdtempSync(join(tmpdir(), 'dashboard-wave-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const run = spawnSync(process.execPath, [CLI_PATH, dir, join(outDir, 'dashboard.html')], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const meta = JSON.parse(run.stdout)
  assert.equal(meta.rows, 13)
  assert.equal(meta.allPresentPassing, true)
})

// ---- Wave 19 regressions (cross-provider audit BD-1..BD-4, 14 Dec 2026) ----

test('BD-1: tab counts come from the rows; spoofed or non-integer counts are refused', t => {
  const { dir } = makeEvidenceDir(t)
  const report = auditEvidenceDir(dir)
  const xss = structuredClone(report)
  xss.counts['verified-synthetic'] = '99</button><script>alert(document.domain)</script><button>'
  assert.throws(() => buildDashboardHtml(xss), /non-negative integer/)
  const inflated = structuredClone(report)
  inflated.counts['verified-synthetic'] = 99
  assert.throws(() => buildDashboardHtml(inflated), /disagrees with the rows/)
  const stringy = structuredClone(report)
  stringy.counts.blocked = '0'
  assert.throws(() => buildDashboardHtml(stringy), /non-negative integer/)
  const noCounts = structuredClone(report)
  delete noCounts.counts
  const html = buildDashboardHtml(noCounts)
  const verified = report.rows.filter(r => r.bucket === 'verified-synthetic').length
  assert.ok(html.includes(`Verified (${verified})`))
  assert.ok(!html.includes('<script>alert'))
})

test('BD-2: required honest rows, unique ids, an earned green badge and no crash on unmeasured rows', t => {
  const { dir } = makeEvidenceDir(t)
  const report = auditEvidenceDir(dir)
  const noHuman = structuredClone(report)
  noHuman.rows = noHuman.rows.filter(r => r.id !== 'human-baselines-open-editing')
  delete noHuman.counts
  assert.throws(() => buildDashboardHtml(noHuman), /human-baselines-open-editing must be present and unmeasured/)
  const dup = structuredClone(report)
  dup.rows.push(structuredClone(dup.rows[0]))
  delete dup.counts
  assert.throws(() => buildDashboardHtml(dup), /Duplicate qualification row id/)

  const spoofedOk = structuredClone(report)
  spoofedOk.rows.find(r => r.id === 'macos-router').evidenceStatus = 'failed'
  spoofedOk.rows.find(r => r.id === 'macos-router').bucket = 'blocked'
  delete spoofedOk.counts
  assert.ok(buildDashboardHtml(spoofedOk).includes('EVIDENCE AUDIT FAILED'), 'a failed row is never green')
  const nothingVerified = structuredClone(report)
  nothingVerified.rows = nothingVerified.rows.filter(r => r.bucket !== 'verified-synthetic')
  delete nothingVerified.counts
  assert.ok(buildDashboardHtml(nothingVerified).includes('EVIDENCE AUDIT FAILED'), 'zero verified rows is never green')
  assert.ok(buildDashboardHtml(report).includes('ALL PRESENT EVIDENCE PASSING'))

  const unmeasured = structuredClone(report)
  delete unmeasured.counts
  for (const id of ['rollback-safety', 'chaos-fault-injection', 'studio-v2-e2e-restart', 'mac-ax-scene-offline', 'windows-uia-replay']) {
    unmeasured.rows.push({ id, platform: 'x', capability: id, bucket: 'unmeasured', evidenceStatus: 'missing', pins: {},
      measured: null, caveat: id === 'windows-uia-replay' ? 'Offline only; live Windows/Excel remains blocked.' : 'missing' })
  }
  const html = buildDashboardHtml(unmeasured)
  assert.ok(html.includes('Rollback readiness: no verified rollback-check.json in this packet'))
  assert.ok(html.includes('Windows UIA: no verified uia-exam-hardened.json in this packet'))
})

test('BD-3: the CSP pins the exact inline script hash and forbids base and form targets', t => {
  const { dir } = makeEvidenceDir(t)
  const html = buildDashboardHtml(auditEvidenceDir(dir))
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  assert.equal(scripts.length, 1)
  const digest = createHash('sha256').update(scripts[0], 'utf8').digest('base64')
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  assert.ok(csp.includes(`script-src 'sha256-${digest}'`), csp)
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp))
  assert.ok(csp.includes("base-uri 'none'") && csp.includes("form-action 'none'") && csp.includes("default-src 'none'"))
  assert.ok(Buffer.byteLength(html, 'utf8') <= 100 * 1024)
  assert.doesNotMatch(html, /https?:\/\//i)
})

test('BD-4: writes atomically through a private temp file and refuses FIFOs', t => {
  const { dir } = makeEvidenceDir(t)
  const outDir = mkdtempSync(join(tmpdir(), 'dashboard-atomic-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const out = join(outDir, 'dashboard.html')
  writeFileSync(out, 'OLD')
  const meta = writeDashboard(dir, out)
  const written = readFileSync(out)
  assert.notEqual(written.toString('utf8'), 'OLD')
  assert.equal(meta.sha256, createHash('sha256').update(written).digest('hex'))
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(outDir), ['dashboard.html'], 'no temp file left behind')

  const fifo = join(outDir, 'pipe.html')
  execFileSync('mkfifo', [fifo])
  assert.throws(() => writeDashboard(dir, fifo), /non-regular/)  // Returns instead of blocking on the pipe.
  assert.deepEqual(readdirSync(outDir).sort(), ['dashboard.html', 'pipe.html'])
})
