// 48-Hour Qualification & Speed Dashboard HTML Generator.
// Pure Node 22.13+ ESM built-ins only; reads verified evidence via qualify-report.mjs and emits a single self-contained HTML artifact.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { auditEvidenceDir, BUCKETS, summarizeOptional } from './qualify-report.mjs'

const MAX_HTML_BYTES = 100 * 1024
const VALID_BUCKETS = new Set(BUCKETS)

const HONEST_CALLOUT_ITEMS = Object.freeze([
  'Windows + Microsoft Excel live automation is paused (Azure/M365 setup paused under $0 spend; zero live Windows runs).',
  'Linux Air host is currently offline; the recorded 5-hour soak is a dev-exercise (3 synthetic dispatches, ~17,980s idle waits), not 5 hours of productive work.',
  'Human-expert matched speed ratios and cost-per-task baselines are unmeasured and never inferred from synthetic runs.',
  'General open-ended autonomous editing across unfamiliar desktop applications remains open and unmeasured.',
])

const BUCKET_LABELS = Object.freeze({
  'verified-synthetic': 'Verified (Synthetic)',
  'dev-exercise': 'Dev Exercise',
  blocked: 'Blocked',
  unmeasured: 'Unmeasured',
})

// The only script on the page. The CSP pins its exact SHA-256 instead of allowing 'unsafe-inline' (BD-3).
const FILTER_SCRIPT = `
    (function () {
      var tabs = document.querySelectorAll('.tab[data-filter]');
      var rows = document.querySelectorAll('#matrix-body tr[data-bucket]');
      function applyFilter(mode) {
        for (var i = 0; i < tabs.length; i++) {
          tabs[i].setAttribute('aria-selected', tabs[i].dataset.filter === mode ? 'true' : 'false');
        }
        for (var j = 0; j < rows.length; j++) {
          var b = rows[j].dataset.bucket;
          var show = mode === 'all' ||
            (mode === 'blocked-unmeasured' ? (b === 'blocked' || b === 'unmeasured') : b === mode);
          rows[j].hidden = !show;
        }
      }
      for (var k = 0; k < tabs.length; k++) {
        tabs[k].addEventListener('click', function (ev) {
          applyFilter(ev.currentTarget.dataset.filter);
        });
      }
    })();
  `
export const FILTER_SCRIPT_SHA256 = createHash('sha256').update(FILTER_SCRIPT, 'utf8').digest('base64')
const CSP = "default-src 'none'; style-src 'unsafe-inline'; " +
  `script-src 'sha256-${FILTER_SCRIPT_SHA256}'; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none';`

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function fmtNum(n, digits = 1) {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : null
}

function summarizeRowMeasured(row) {
  if (!row.measured) return '—'
  if (row.id === 'macos-studio-v2') {
    const { live, packed } = row.measured
    return `packed ${packed.checksPassed}/${packed.checksTotal} (${packed.totalMs} ms); live ${live.checksPassed}/${live.checksTotal} (${live.totalMs} ms)`
  }
  if (row.id === 'macos-router') {
    const m = row.measured
    return `Tier 0 p50=${m.tier0P50Ms} ms, p95=${m.tier0P95Ms} ms (0 model calls); refusals=${m.refusals}, adv=${m.adversarialBlocked}`
  }
  if (row.id === 'macos-collab-1800f') {
    const m = row.measured
    const samples = m.audioSamples != null ? `${m.audioSamples.toLocaleString('en-US')} samples` : 'audio checked'
    return `${m.frames} frames, render ${m.renderElapsedMs ?? '?'} ms, overlap ${m.overlapMs} ms, audioMatch=${m.audioMatches} (${samples})`
  }
  if (row.id === 'linux-five-hour-endurance') {
    const r = row.measured.result
    return `${fmtNum(r.elapsedSeconds, 1) ?? '?'} s wall, ${r.dispatches} dispatches, active=${r.activeSeconds ?? '?'} s, peakRSS=${r.peakChildRssKiB ?? '?'} KiB`
  }
  return summarizeOptional(row)
}

// Readiness and boundary statements derived only from audited rows. Missing evidence is said plainly.
function boundaryItems(byId) {
  // A row without audited measurements never dereferences them (BD-2).
  const state = (row, file) => !row ? `no ${file} in this packet`
    : row.evidenceStatus === 'failed' ? `FAILED audit of ${file}`
      : !row.measured ? `no verified ${file} in this packet`
        : null
  const items = []
  const rollback = byId['rollback-safety']
  items.push(`Rollback readiness: ${state(rollback, 'rollback-check.json') ??
    `${rollback.measured.checksPassed}/${rollback.measured.checksTotal} checks verified (v1 routes, core safety modules, zero deps, server isolation); no production rollback was performed.`}`)
  const chaos = byId['chaos-fault-injection']
  const restart = byId['studio-v2-e2e-restart']
  items.push(`Chaos & restart: ${state(chaos, 'chaos-exam.json') ??
    `${chaos.measured.passedScenarios}/${chaos.measured.totalScenarios} synthetic fault scenarios passed`}; ${state(restart, 'studio-v2-e2e.json') ??
    `${restart.measured.sessions}-session restart verified with no duplicate edit`}.`)
  const offline = byId['mac-ax-scene-offline']
  const live = byId['mac-ax-scene-live']
  const liveText = !live ? 'live capture has no evidence'
    : live.evidenceStatus === 'passed' ? 'live capture verified (read-only)'
      : live.evidenceStatus === 'blocked' ? 'live capture BLOCKED over plain SSH (exit 3: ax-untrusted, no TCC grant)'
        : 'live capture evidence FAILED audit'
  items.push(`Mac AX boundary: offline ${state(offline, 'mac-scene-exam.json') ??
    `self-test verified (${offline.measured.checksPassed}/${offline.measured.checksTotal} checks, ${offline.measured.negativesPassed}/${offline.measured.negativesTotal} negatives)`}; ${liveText}.`)
  const uia = byId['windows-uia-replay']
  items.push(`Windows UIA: ${state(uia, 'uia-exam-hardened.json') ??
    `${uia.measured.passed}/${uia.measured.total} offline synthetic replay cases`}; live Windows/Excel remains blocked.`)
  return items
}

function buildKpiTiles(byId) {
  const router = byId['macos-router']
  const studio = byId['macos-studio-v2']
  const collab = byId['macos-collab-1800f']
  const five = byId['linux-five-hour-endurance']

  const routerTile = router?.measured
    ? {
        label: 'Tier 0 Reflex p95',
        value: `${router.measured.tier0P95Ms} ms`,
        detail: `p50 ${router.measured.tier0P50Ms} ms · ${router.measured.tier0ModelCalls} model calls · ${router.measured.refusals} refusals`,
        bucket: router.bucket,
      }
    : {
        label: 'Tier 0 Reflex p95',
        value: router?.evidenceStatus === 'failed' ? 'Failed' : 'Unmeasured',
        detail: 'router-bench.json not verified',
        bucket: router?.bucket ?? 'unmeasured',
      }

  const studioTile = studio?.measured
    ? {
        label: 'Studio v2 Unpaced Total',
        value: `${studio.measured.packed.totalMs} ms`,
        detail: `packed ${studio.measured.packed.checksPassed}/${studio.measured.packed.checksTotal} · live ${studio.measured.live.totalMs} ms`,
        bucket: studio.bucket,
      }
    : {
        label: 'Studio v2 Unpaced Total',
        value: studio?.evidenceStatus === 'failed' ? 'Failed' : 'Unmeasured',
        detail: 'studio-v2 packed/live not verified',
        bucket: studio?.bucket ?? 'unmeasured',
      }

  const collabTile = collab?.measured
    ? {
        label: '1,800-Frame Parallel Merge',
        value: collab.measured.renderElapsedMs != null ? `${collab.measured.renderElapsedMs} ms` : `${collab.measured.frames} frames`,
        detail: `audio match: ${collab.measured.audioMatches ? 'exact' : 'mismatch'} (${collab.measured.audioSamples ?? '?'} samples) · overlap ${collab.measured.overlapMs} ms`,
        bucket: collab.bucket,
      }
    : {
        label: '1,800-Frame Parallel Merge',
        value: collab?.evidenceStatus === 'failed' ? 'Failed' : 'Unmeasured',
        detail: 'collab-proof.json not verified',
        bucket: collab?.bucket ?? 'unmeasured',
      }

  const fiveRes = five?.measured?.result
  const fiveTile = fiveRes
    ? {
        label: 'Linux 5h Endurance (Dev)',
        value: `${fmtNum(fiveRes.elapsedSeconds, 1)} s`,
        detail: `peak RSS ${fiveRes.peakChildRssKiB != null ? `${(fiveRes.peakChildRssKiB / 1024).toFixed(1)} MiB (${fiveRes.peakChildRssKiB} KiB)` : 'n/a'} · ${fiveRes.dispatches} dispatches`,
        bucket: five.bucket,
      }
    : {
        label: 'Linux 5h Endurance (Dev)',
        value: five?.evidenceStatus === 'failed' ? 'Failed' : 'Unmeasured',
        detail: '5h soak result + strict audit not verified',
        bucket: five?.bucket ?? 'unmeasured',
      }

  const spendTile = {
    label: 'External API / Cloud Spend',
    value: '$0',
    detail: 'Local synthetic fixtures only · Azure/M365 paused',
    bucket: 'unmeasured',
  }

  return [routerTile, studioTile, collabTile, fiveTile, spendTile]
}

export function buildDashboardHtml(report) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.rows)) {
    throw new Error('Invalid qualification report object')
  }
  const seen = new Set()
  for (const row of report.rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) {
      throw new Error('Every qualification row needs a string id')
    }
    if (seen.has(row.id)) throw new Error(`Duplicate qualification row id "${row.id}"`)
    seen.add(row.id)
    if (!VALID_BUCKETS.has(row.bucket)) {
      throw new Error(`Invalid or inflated bucket "${row.bucket}" on row "${row.id}"`)
    }
    if (row.id === 'linux-five-hour-endurance' && row.bucket === 'verified-synthetic') {
      throw new Error('Anti-inflation violation: linux-five-hour-endurance cannot be verified-synthetic')
    }
    if (row.id === 'windows-excel-live' && row.bucket !== 'blocked') {
      throw new Error('Anti-inflation violation: windows-excel-live must remain blocked')
    }
    if (row.id === 'human-baselines-open-editing' && row.bucket !== 'unmeasured') {
      throw new Error('Anti-inflation violation: human-baselines-open-editing must remain unmeasured')
    }
    if (row.bucket === 'verified-synthetic' && row.evidenceStatus !== 'passed') {
      throw new Error(`Anti-inflation violation: ${row.id} is verified-synthetic without passed evidence`)
    }
    if (row.id === 'windows-uia-replay' && !/live Windows\/Excel remains blocked/.test(String(row.caveat))) {
      throw new Error('Anti-inflation violation: windows-uia-replay must state that live Windows/Excel remains blocked')
    }
  }
  if (!report.rows.some(r => r.id === 'windows-excel-live' && r.bucket === 'blocked')) {
    throw new Error('Anti-inflation violation: windows-excel-live must be present and blocked')
  }
  if (!report.rows.some(r => r.id === 'human-baselines-open-editing' && r.bucket === 'unmeasured')) {
    throw new Error('Anti-inflation violation: human-baselines-open-editing must be present and unmeasured')
  }

  const byId = Object.fromEntries(report.rows.map(r => [r.id, r]))
  const kpis = buildKpiTiles(byId)
  // Tab counts always come from the rows themselves; a supplied counts object must agree exactly (BD-1).
  const derived = {
    'verified-synthetic': report.rows.filter(r => r.bucket === 'verified-synthetic').length,
    'dev-exercise': report.rows.filter(r => r.bucket === 'dev-exercise').length,
    blocked: report.rows.filter(r => r.bucket === 'blocked').length,
    unmeasured: report.rows.filter(r => r.bucket === 'unmeasured').length,
  }
  if (report.counts !== undefined) {
    if (!report.counts || typeof report.counts !== 'object' || Array.isArray(report.counts)) {
      throw new Error('Invalid report.counts')
    }
    for (const [key, value] of Object.entries(report.counts)) {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error(`report.counts.${key} must be a non-negative integer`)
    }
    for (const [bucket, n] of Object.entries(derived)) {
      if (report.counts[bucket] !== n) throw new Error(`report.counts.${bucket} disagrees with the rows (${n})`)
    }
  }
  const verifiedCount = derived['verified-synthetic']
  const devCount = derived['dev-exercise']
  const blockedOrUnmeasuredCount = derived.blocked + derived.unmeasured

  const kpiMarkup = kpis.map(k => `
      <article class="kpi kpi-${esc(k.bucket)}">
        <div class="kpi-label">${esc(k.label)}</div>
        <div class="kpi-value">${esc(k.value)}</div>
        <div class="kpi-detail">${esc(k.detail)}</div>
      </article>`).join('')

  const rowMarkup = report.rows.map(row => {
    const pinParts = Object.entries(row.pins ?? {}).map(([name, hash]) =>
      `<span class="pin"><code>${esc(name)}</code>: <code>${esc(typeof hash === 'string' && hash ? hash.slice(0, 12) : 'missing')}</code></span>`,
    )
    const pinsHtml = pinParts.length ? pinParts.join('<br>') : '<span class="muted">—</span>'
    const label = BUCKET_LABELS[row.bucket] ?? row.bucket
    return `
        <tr data-bucket="${esc(row.bucket)}">
          <td class="col-platform">${esc(row.platform)}</td>
          <td class="col-cap">
            <div class="cap-title">${esc(row.capability)}</div>
            <div class="cap-caveat">${esc(row.caveat)}</div>
          </td>
          <td><span class="pill pill-${esc(row.bucket)}">${esc(label)}</span></td>
          <td class="col-ev"><span class="ev ev-${esc(row.evidenceStatus)}">${esc(row.evidenceStatus)}</span></td>
          <td class="col-measured">${esc(summarizeRowMeasured(row))}</td>
          <td class="col-pins">${pinsHtml}</td>
        </tr>`
  }).join('')

  const failures = Array.isArray(report.failures) ? report.failures : []
  const failureBanner = failures.length
    ? `
    <section class="banner-fail" role="alert">
      <h2>Evidence Audit Failures (${esc(String(failures.length))})</h2>
      <ul>${failures.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
    </section>`
    : ''

  const extraLimitations = (Array.isArray(report.limitations) ? report.limitations : [])
    .filter(item => !HONEST_CALLOUT_ITEMS.includes(item))
  const calloutItems = [...HONEST_CALLOUT_ITEMS, ...extraLimitations]
  const boundaries = boundaryItems(byId)

  const provenanceRows = Object.entries(report.evidence ?? {}).map(([name, info]) => {
    const state = info.status === 'missing'
      ? 'missing'
      : info.passed === true ? 'verified' : 'failed'
    const digest = info.sha256 ? info.sha256 : 'missing'
    const tag = info.optional ? ' <span class="prov-optional">(wave 9-13, optional)</span>' : ''
    return `
        <li>
          <span class="prov-file"><code>${esc(name)}</code>${tag}</span>
          <span class="prov-state prov-${esc(state)}">${esc(state)}</span>
          <code class="prov-hash">${esc(digest)}</code>
        </li>`
  }).join('')

  // Green only when the audit passed, nothing failed and at least one row is verified (BD-2).
  const overallPass = report.ok === true && failures.length === 0 &&
    report.rows.every(r => r.evidenceStatus !== 'failed') && verifiedCount > 0
  const statusTone = overallPass ? 'pass' : 'fail'
  const statusText = overallPass ? 'ALL PRESENT EVIDENCE PASSING' : 'EVIDENCE AUDIT FAILED'

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="conductor-embed-aspect" content="16:9">
  <meta name="conductor-theme" content="none">
  <meta http-equiv="Content-Security-Policy" content="${CSP}">
  <title>48-Hour Qualification &amp; Speed Dashboard</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #121824;
      --panel-2: #172030;
      --line: #243045;
      --text: #e6edf7;
      --muted: #93a4bd;
      --verified: #34d399;
      --verified-bg: rgba(52, 211, 153, 0.14);
      --dev: #fbbf24;
      --dev-bg: rgba(251, 191, 36, 0.14);
      --blocked: #f87171;
      --blocked-bg: rgba(248, 113, 113, 0.14);
      --unmeasured: #94a3b8;
      --unmeasured-bg: rgba(148, 163, 184, 0.16);
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 24px 28px;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.45;
    }
    .wrap { max-width: 1280px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
      border-bottom: 1px solid var(--line);
      padding-bottom: 12px;
    }
    .eyebrow {
      font-family: var(--mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    h1 { margin: 4px 0 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; }
    h2 { margin: 0 0 8px; font-size: 14px; font-weight: 650; letter-spacing: 0.01em; }
    .badge-overall {
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid var(--line);
    }
    .badge-pass { color: var(--verified); background: var(--verified-bg); border-color: rgba(52, 211, 153, 0.35); }
    .badge-fail { color: var(--blocked); background: var(--blocked-bg); border-color: rgba(248, 113, 113, 0.4); }
    .kpis {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 980px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .kpi {
      background: var(--panel);
      border: 1px solid var(--line);
      border-top: 2px solid var(--unmeasured);
      border-radius: 10px;
      padding: 12px 13px;
    }
    .kpi-verified-synthetic { border-top-color: var(--verified); }
    .kpi-dev-exercise { border-top-color: var(--dev); }
    .kpi-blocked { border-top-color: var(--blocked); }
    .kpi-unmeasured { border-top-color: var(--unmeasured); }
    .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .kpi-value {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 21px;
      font-weight: 700;
      margin: 5px 0 4px;
    }
    .kpi-detail { font-size: 11.5px; color: var(--muted); }
    .banner-fail {
      background: rgba(248, 113, 113, 0.1);
      border: 1px solid rgba(248, 113, 113, 0.45);
      border-radius: 10px;
      padding: 12px 14px;
      color: #fecaca;
    }
    .banner-fail ul { margin: 4px 0 0 18px; padding: 0; }
    .card {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      overflow: hidden;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 12px 14px;
      background: var(--panel-2);
      border-bottom: 1px solid var(--line);
    }
    .tabs { display: flex; flex-wrap: wrap; gap: 6px; }
    .tab {
      appearance: none;
      background: transparent;
      color: var(--muted);
      border: 1px solid var(--line);
      border-radius: 999px;
      padding: 5px 11px;
      font-size: 12px;
      font-family: var(--sans);
      cursor: pointer;
    }
    .tab[aria-selected="true"] {
      background: #e6edf7;
      color: #0b0f17;
      border-color: #e6edf7;
      font-weight: 600;
    }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td {
      text-align: left;
      padding: 10px 12px;
      border-bottom: 1px solid var(--line);
      vertical-align: top;
    }
    th {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      background: rgba(255, 255, 255, 0.02);
    }
    tr:last-child td { border-bottom: none; }
    .col-platform { white-space: nowrap; font-weight: 600; }
    .cap-title { font-weight: 600; color: var(--text); }
    .cap-caveat { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
    .pill {
      display: inline-block;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .pill-verified-synthetic { color: var(--verified); background: var(--verified-bg); }
    .pill-dev-exercise { color: var(--dev); background: var(--dev-bg); }
    .pill-blocked { color: var(--blocked); background: var(--blocked-bg); }
    .pill-unmeasured { color: var(--unmeasured); background: var(--unmeasured-bg); }
    .ev { font-family: var(--mono); font-size: 11px; color: var(--muted); }
    .ev-passed { color: var(--verified); }
    .ev-failed { color: var(--blocked); }
    .col-measured { font-family: var(--mono); font-size: 11.5px; font-variant-numeric: tabular-nums; }
    .col-pins { font-family: var(--mono); font-size: 11px; color: var(--muted); white-space: nowrap; }
    .callout {
      background: linear-gradient(180deg, rgba(251, 191, 36, 0.08), rgba(248, 113, 113, 0.06));
      border: 1px solid rgba(251, 191, 36, 0.35);
      border-radius: 10px;
      padding: 13px 16px;
    }
    .callout h2 { color: #fde68a; }
    .callout ul { margin: 6px 0 0 18px; padding: 0; display: grid; gap: 4px; }
    .callout h3 { margin: 10px 0 0; font-size: 12px; color: #fde68a; text-transform: uppercase; letter-spacing: 0.05em; }
    .prov-optional { color: var(--muted); font-size: 10.5px; }
    footer.prov {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .prov-list { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 5px; }
    .prov-list li {
      display: grid;
      grid-template-columns: 230px 76px 1fr;
      gap: 10px;
      align-items: center;
      font-size: 11.5px;
    }
    .prov-state { font-family: var(--mono); font-size: 11px; text-transform: uppercase; }
    .prov-verified { color: var(--verified); }
    .prov-missing { color: var(--unmeasured); }
    .prov-failed { color: var(--blocked); }
    .prov-hash { font-family: var(--mono); color: var(--muted); word-break: break-all; }
    .muted { color: var(--muted); }
    code { font-family: var(--mono); font-size: 0.95em; }
  </style>
</head>
<body>
  <main class="wrap">
    <header>
      <div>
        <div class="eyebrow">Terraform Works · Computer Use · Honest Evidence Audit</div>
        <h1>48-Hour Qualification &amp; Speed Dashboard</h1>
      </div>
      <div class="badge-overall badge-${statusTone}">${statusText}</div>
    </header>
${failureBanner}
    <section class="kpis" aria-label="Measured KPI Summary">${kpiMarkup}
    </section>

    <section class="card" aria-label="Qualification Matrix">
      <div class="toolbar">
        <h2>Qualification Matrix</h2>
        <div class="tabs" role="tablist" aria-label="Filter qualification rows">
          <button type="button" class="tab" role="tab" data-filter="all" aria-selected="true">All (${esc(String(report.rows.length))})</button>
          <button type="button" class="tab" role="tab" data-filter="verified-synthetic" aria-selected="false">Verified (${esc(String(verifiedCount))})</button>
          <button type="button" class="tab" role="tab" data-filter="dev-exercise" aria-selected="false">Dev Exercise (${esc(String(devCount))})</button>
          <button type="button" class="tab" role="tab" data-filter="blocked-unmeasured" aria-selected="false">Blocked &amp; Unmeasured (${esc(String(blockedOrUnmeasuredCount))})</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Platform</th>
              <th>Capability &amp; Scope</th>
              <th>Honest Bucket</th>
              <th>Evidence</th>
              <th>Measured Output</th>
              <th>Source Pins</th>
            </tr>
          </thead>
          <tbody id="matrix-body">${rowMarkup}
          </tbody>
        </table>
      </div>
    </section>

    <section class="callout" aria-label="Honest Limitations and Open Work">
      <h2>Honest Limitations &amp; Open Work</h2>
      <ul>${calloutItems.map(item => `<li>${esc(item)}</li>`).join('')}</ul>
      <h3>Readiness &amp; Boundaries</h3>
      <ul class="boundaries">${boundaries.map(item => `<li>${esc(item)}</li>`).join('')}</ul>
    </section>

    <footer class="prov" aria-label="SHA-256 Evidence Provenance">
      <h2>SHA-256 Evidence Provenance</h2>
      <ul class="prov-list">${provenanceRows}
      </ul>
    </footer>
  </main>
  <script>${FILTER_SCRIPT}</script>
</body>
</html>
`
  const bytes = Buffer.byteLength(html, 'utf8')
  if (bytes > MAX_HTML_BYTES) {
    throw new Error(`Dashboard HTML exceeds ${MAX_HTML_BYTES} byte cap (${bytes} bytes)`)
  }
  return html
}

function checkTarget(out) {
  let existing = null
  try {
    existing = lstatSync(out)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (existing) {
    if (existing.isSymbolicLink()) throw new Error(`Refusing to write to symlink: ${out}`)
    if (!existing.isFile()) throw new Error(`Refusing to overwrite non-regular path: ${out}`)
  }
}

// Atomic write (BD-4): a fresh sibling temp file (O_EXCL, O_NOFOLLOW, 0600) is fsynced and renamed over
// the target, so a crash never leaves a truncated dashboard and a FIFO or symlink at the target is refused.
function writeAtomic(out, buf) {
  const dir = dirname(out)
  const dirInfo = lstatSync(dir)
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new Error(`Refusing non-directory output parent: ${dir}`)
  checkTarget(out)
  const temp = join(dir, `.${basename(out)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  const fd = openSync(temp, flags, 0o600)
  let renamed = false
  try {
    try {
      let offset = 0
      while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    checkTarget(out)
    renameSync(temp, out)
    renamed = true
  } finally {
    if (!renamed) try { unlinkSync(temp) } catch {}
  }
  try {
    const dirFd = openSync(dir, constants.O_RDONLY)
    try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
  } catch {}
}

export function writeDashboard(evidenceDir, outputPath) {
  const out = resolve(String(outputPath))
  checkTarget(out)

  const report = auditEvidenceDir(evidenceDir)
  const html = buildDashboardHtml(report)
  const buf = Buffer.from(html, 'utf8')
  const sha256 = createHash('sha256').update(buf).digest('hex')
  writeAtomic(out, buf)

  return {
    output: out,
    bytes: buf.length,
    sha256,
    rows: report.rows.length,
    allPresentPassing: report.ok,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  if (args.length !== 2 || args.some(a => a.startsWith('--'))) {
    console.error('Usage: node replay/build-dashboard.mjs <evidence-dir> <output.html>')
    process.exitCode = 1
  } else {
    try {
      const result = writeDashboard(args[0], args[1])
      console.log(JSON.stringify(result, null, 2))
    } catch (error) {
      console.error(JSON.stringify({ error: error?.message ?? String(error) }))
      process.exitCode = 1
    }
  }
}
