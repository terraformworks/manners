// Track AF (Wave 14), 14 Dec 2026. Hour 48 Executive Decision Packet generator
// per packages/computer-use/architecture/spec/roadmap.md (Hours 44-48).
// Node 22.13+ ESM built-ins + ./qualify-report.mjs only. Never inflates claims or emits 'qualified'.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';
import { auditEvidenceDir } from './qualify-report.mjs';

const DEFAULT_PR_URL = 'https://github.com/terraformworks/terraformworks/pull/114';
const MAX_MIGRATION_BYTES = 8 * 1024 * 1024;
const MAX_PROOF_ARTIFACT_BYTES = 512 * 1024 * 1024;
const MAX_SCAN_NODES = 100_000;
const FORBIDDEN_METRICS = Object.freeze(['speedRatio', 'humanRatio', 'speedup', 'humanSpeedup', 'costUsd']);

export const PROOF_ARTIFACT_FILES = Object.freeze([
  'Cutroom-v2.html',
  'dashboard-48h.html',
  'studio-v2-walkthrough.mp4',
  'studio-v2-e2e.mp4',
  'collab-merged-1800f.mp4',
]);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function mdInline(value) {
  return String(value ?? '')
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[|`\\]/g, (ch) => `\\${ch}`);
}

const mdCell = mdInline;

function findForbiddenKeys(root) {
  const found = [];
  const stack = [[root, '']];
  let visited = 0;
  while (stack.length > 0) {
    const [value, path] = stack.pop();
    if (++visited > MAX_SCAN_NODES) {
      found.push(`${path || '(root)'} (scan limit exceeded)`);
      break;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        stack.push([value[i], `${path}[${i}]`]);
      }
    } else if (isObj(value)) {
      for (const [key, val] of Object.entries(value)) {
        const safeKey = /^[A-Za-z0-9_$-]+$/.test(key) ? key : JSON.stringify(key);
        const here = path ? `${path}.${safeKey}` : safeKey;
        if (FORBIDDEN_METRICS.includes(key)) found.push(here);
        stack.push([val, here]);
      }
    }
  }
  return found.sort();
}

function readMigrationDrill(dir) {
  const fileName = 'migration-drill.json';
  const full = join(dir, fileName);
  let fd;
  try {
    fd = openSync(full, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if (err.code === 'ENOENT') {
      return {
        file: fileName,
        status: 'missing',
        sha256: null,
        bytes: null,
        passed: null,
        heldDisputedEffects: [],
        errors: [],
      };
    }
    const msg = err.code === 'ELOOP'
      ? `${fileName}: non-regular, symlink, empty, or oversized file`
      : `${fileName}: ${err.message}`;
    return {
      file: fileName,
      status: 'invalid',
      sha256: null,
      bytes: null,
      passed: false,
      heldDisputedEffects: [],
      errors: [msg],
    };
  }

  let raw;
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_MIGRATION_BYTES) {
      return {
        file: fileName,
        status: 'invalid',
        sha256: null,
        bytes: null,
        passed: false,
        heldDisputedEffects: [],
        errors: [`${fileName}: non-regular, symlink, empty, or oversized file`],
      };
    }
    raw = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  const sha256 = createHash('sha256').update(raw).digest('hex');
  let data;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    data = JSON.parse(text);
  } catch (err) {
    return {
      file: fileName,
      status: 'invalid',
      sha256,
      bytes: raw.length,
      passed: false,
      heldDisputedEffects: [],
      errors: [`${fileName}: invalid UTF-8 JSON (${err.message})`],
    };
  }

  if (!isObj(data)) {
    return {
      file: fileName,
      status: 'invalid',
      sha256,
      bytes: raw.length,
      passed: false,
      heldDisputedEffects: [],
      errors: [`${fileName}: root JSON must be an object`],
    };
  }

  const errors = [];
  for (const p of findForbiddenKeys(data)) {
    errors.push(`${fileName}: contains unmeasured claim field ${p}`);
  }
  if (data.passed !== true) {
    errors.push(`${fileName}: passed is not true`);
  }
  if (!Array.isArray(data.heldDisputedEffects)) {
    errors.push(`${fileName}: heldDisputedEffects must be an array`);
  }
  if (Array.isArray(data.failures) && data.failures.length > 0) {
    errors.push(`${fileName}: non-empty failures array`);
  }
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    errors.push(`${fileName}: non-empty errors array`);
  }

  return {
    file: fileName,
    status: 'present',
    sha256,
    bytes: raw.length,
    passed: errors.length === 0,
    heldDisputedEffects: Array.isArray(data.heldDisputedEffects) ? [...data.heldDisputedEffects] : [],
    errors,
  };
}

function inspectRegularFile(dir, fileName, maxBytes) {
  const full = join(dir, fileName);
  let fd;
  try {
    fd = openSync(full, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { status: 'missing', bytes: null, sha256: null };
    }
    return { status: 'invalid', bytes: null, sha256: null };
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > maxBytes) {
      return { status: 'invalid', bytes: null, sha256: null };
    }
    const raw = readFileSync(fd);
    return {
      status: 'present',
      bytes: raw.length,
      sha256: createHash('sha256').update(raw).digest('hex'),
    };
  } finally {
    closeSync(fd);
  }
}

function collectArtifactManifest(dir, qualifyReport, migrationDrill) {
  const auditedEvidenceManifest = [];
  const proofArtifactManifest = [];
  const manifestFailures = [];

  for (const [fileName, ev] of Object.entries(qualifyReport.evidence)) {
    if (ev.status === 'present' && ev.passed === true && typeof ev.sha256 === 'string') {
      if (Number.isSafeInteger(ev.bytes) && ev.bytes > 0) {
        auditedEvidenceManifest.push({
          file: fileName,
          category: 'audited-evidence',
          status: 'verified',
          bytes: ev.bytes,
          sha256: ev.sha256,
        });
      } else {
        const rechecked = inspectRegularFile(dir, fileName, MAX_MIGRATION_BYTES);
        if (rechecked.status !== 'present' || rechecked.sha256 !== ev.sha256) {
          manifestFailures.push(`${fileName}: evidence file changed or disappeared between audit and manifest pinning`);
          auditedEvidenceManifest.push({
            file: fileName,
            category: 'audited-evidence',
            status: 'invalid',
            bytes: null,
            sha256: ev.sha256,
          });
        } else {
          auditedEvidenceManifest.push({
            file: fileName,
            category: 'audited-evidence',
            status: 'verified',
            bytes: rechecked.bytes,
            sha256: ev.sha256,
          });
        }
      }
    }
  }

  if (migrationDrill.status === 'present' && migrationDrill.passed === true && typeof migrationDrill.sha256 === 'string') {
    auditedEvidenceManifest.push({
      file: migrationDrill.file,
      category: 'audited-evidence',
      status: 'verified',
      bytes: migrationDrill.bytes,
      sha256: migrationDrill.sha256,
    });
  }

  for (const proofFile of PROOF_ARTIFACT_FILES) {
    const checked = inspectRegularFile(dir, proofFile, MAX_PROOF_ARTIFACT_BYTES);
    proofArtifactManifest.push({
      file: proofFile,
      category: 'proof-artifact',
      status: checked.status === 'present' ? 'present-unverified' : checked.status,
      bytes: checked.bytes,
      sha256: checked.sha256,
    });
  }

  const byName = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  auditedEvidenceManifest.sort(byName);
  proofArtifactManifest.sort(byName);
  const artifactManifest = [...auditedEvidenceManifest, ...proofArtifactManifest].sort(byName);
  return { auditedEvidenceManifest, proofArtifactManifest, artifactManifest, manifestFailures };
}

function buildPlatformVerdicts(qualifyReport) {
  const rowById = Object.fromEntries(qualifyReport.rows.map((r) => [r.id, r]));

  // 1. macOS (Mac mini) — never exceeds 'verified-synthetic'; ANY failed macOS row (core or optional) blocks verdict.
  const coreMacIds = ['macos-studio-v2', 'macos-router', 'macos-collab-1800f'];
  const coreMacRows = coreMacIds.map((id) => rowById[id]).filter(Boolean);
  const optionalMacIds = [
    'full-loop-exam',
    'rollback-safety',
    'chaos-fault-injection',
    'studio-v2-e2e-restart',
    'mac-ax-scene-offline',
  ];
  const allMacIds = [...coreMacIds, ...optionalMacIds, 'mac-ax-scene-live'];
  const macFailedRows = allMacIds
    .map((id) => rowById[id])
    .filter((r) => r && r.evidenceStatus === 'failed')
    .map((r) => r.id);
  const macOptionalPassed = optionalMacIds
    .map((id) => rowById[id])
    .filter((r) => r && r.evidenceStatus === 'passed')
    .map((r) => r.id);
  const macLiveAx = rowById['mac-ax-scene-live'];

  let macVerdict = 'verified-synthetic';
  if (macFailedRows.length > 0) {
    macVerdict = 'blocked';
  } else if (coreMacRows.length < coreMacIds.length || coreMacRows.some((r) => r.evidenceStatus === 'missing')) {
    macVerdict = 'unmeasured';
  }
  const macPassedCore = coreMacRows.filter((r) => r.evidenceStatus === 'passed').map((r) => r.id);
  const macSummaryParts = [`Core synthetic passed (${macPassedCore.length}/${coreMacIds.length}): ${macPassedCore.join(', ') || 'none'}.`];
  if (macOptionalPassed.length > 0) {
    macSummaryParts.push(`Additional synthetic passed: ${macOptionalPassed.join(', ')}.`);
  }
  if (macFailedRows.length > 0) {
    macSummaryParts.push(`FAILED: ${macFailedRows.join(', ')}.`);
  }
  if (macLiveAx && macLiveAx.evidenceStatus === 'blocked') {
    macSummaryParts.push('Native AX live capture blocked over plain SSH (exit 3: ax-untrusted, no TCC grant).');
  } else if (macLiveAx && macLiveAx.evidenceStatus === 'passed') {
    macSummaryParts.push('Native AX live capture passed.');
  }

  // 2. Linux (Asahi Air) — anti-inflation invariant: never exceeds 'dev-exercise'
  const fiveRow = rowById['linux-five-hour-endurance'];
  let linuxVerdict = 'unmeasured';
  let linuxSummary = 'No Linux 5-hour endurance evidence present.';
  if (fiveRow) {
    if (fiveRow.evidenceStatus === 'failed') {
      linuxVerdict = 'blocked';
      linuxSummary = 'FAILED: linux-five-hour-endurance. Linux 5-hour endurance result or strict audit failed verification.';
    } else if (fiveRow.evidenceStatus === 'passed') {
      linuxVerdict = 'dev-exercise';
      const r = fiveRow.measured?.result;
      linuxSummary = `5-hour cross-process soak & strict audit passed (${r?.elapsedSeconds?.toFixed(1) ?? '?'}s wall, ${r?.dispatches ?? '?'} synthetic dispatches, active=${r?.activeSeconds ?? '?'}s; dev-exercise only).`;
    }
  }

  // 3. Windows + Microsoft Excel — always 'blocked' while live Windows/Excel is paused
  const uiaRow = rowById['windows-uia-replay'];
  let winSummary;
  if (uiaRow && uiaRow.evidenceStatus === 'failed') {
    winSummary = 'FAILED: windows-uia-replay. Live Windows + Microsoft Excel remains paused under $0 spend constraint (0 live runs).';
  } else if (uiaRow && uiaRow.evidenceStatus === 'passed') {
    winSummary = `Offline hardened UIA synthetic replay passed (${uiaRow.measured.passed}/${uiaRow.measured.total}); live Windows + Microsoft Excel remains paused at $0 spend.`;
  } else {
    winSummary = 'Live Windows + Microsoft Excel automation is paused under $0 spend constraint (0 live runs).';
  }

  // 4. Cross-Platform Human & Open-Ended — always 'unmeasured'
  return [
    {
      platform: 'macOS (Mac mini)',
      verdict: macVerdict,
      passedChecksSummary: macSummaryParts.join(' '),
      missingEvidenceForProduction: [
        'Sealed common and native exams on a frozen candidate (roadmap Hours 24-34).',
        'Live macOS TCC Accessibility grant for native AX capture (plain SSH currently fails closed with ax-untrusted).',
        'Real desktop video editor execution beyond the synthetic Cutroom fixture and FFmpeg merge.',
        'Continuous 5-hour productive macOS endurance run and matched human-expert timing baselines.',
      ],
    },
    {
      platform: 'Linux (Asahi Air)',
      verdict: linuxVerdict,
      passedChecksSummary: linuxSummary,
      missingEvidenceForProduction: [
        'Live Blender 5.2.2 VSE execution on Air after host returns (media/edit_apply.py --apply + readback).',
        'Continuous 5-hour productive workload (current soak is 3 synthetic dispatches with ~17,980s idle waits).',
        'Sealed common and native Linux exams on a frozen candidate.',
      ],
    },
    {
      platform: 'Windows + Microsoft Excel',
      verdict: 'blocked',
      passedChecksSummary: winSummary,
      missingEvidenceForProduction: [
        'Licensed interactive Windows seat with valid enrollment and remotely recoverable session.',
        'Live Microsoft Excel workbook trials (10 clean + 5 interrupted after explicit owner spend approval).',
        'Live Windows UIA capture and independent Excel save/readback verification.',
      ],
    },
    {
      platform: 'Cross-Platform Human & Open-Ended',
      verdict: 'unmeasured',
      passedChecksSummary: 'No human-expert baselines, speed ratios, cost-per-task, or unfamiliar-app runs recorded.',
      missingEvidenceForProduction: [
        'Matched human-expert timing baselines and comparable speed ratios.',
        'Measured cost-per-task across real models and seats (current external spend is $0.00).',
        'Open-ended autonomous editing across unfamiliar production applications.',
        'On-prem pilot clearance: SSO roles, expiring seat identities, signed skills, customer keys, audited upgrade/rollback.',
      ],
    },
  ];
}

function buildNextApprovalGates() {
  return [
    {
      id: 'mac-mini-local-ollama',
      title: 'Mac mini local Ollama model evaluation',
      proposedMaxUsd: 0,
      status: 'proposal-awaiting-owner-approval',
      releaseCondition: 'Authorized local M4 mini seat only, single local request at a time, zero paid fallback.',
    },
    {
      id: 'air-return-blender-live',
      title: 'Asahi Air return live Blender 5.2.2 VSE apply & verification',
      proposedMaxUsd: 0,
      status: 'proposal-awaiting-owner-approval',
      releaseCondition: 'Run media/edit_apply.py --apply and media/collab_run.py on Air once host returns online; independent frame/audio check.',
    },
    {
      id: 'windows-excel-pilot',
      title: 'Windows + Microsoft Excel interactive pilot',
      proposedMaxUsd: 25,
      status: 'proposal-awaiting-owner-approval',
      releaseCondition: 'Only after Windows enrollment, licensing, exact all-in USD quote, and owner sign-off. 10 clean + 5 interrupted Excel trials; hard stop at 15 or quote boundary.',
    },
    {
      id: 'paired-recovery-experiment',
      title: 'Paired recovery experiment & matched human calibration',
      proposedMaxUsd: 30,
      status: 'proposal-awaiting-owner-approval',
      releaseCondition: '24 paired cases (48 attempts) only after exact provider quote and explicit owner sign-off; overall roadmap ceiling $250 including $50 shutdown reserve.',
    },
  ];
}

export function buildDecisionPacket({
  evidenceDir,
  prUrl = DEFAULT_PR_URL,
  commitSha = null,
  generatedAt = null,
} = {}) {
  const qualifyReport = auditEvidenceDir(evidenceDir);
  const migrationDrill = readMigrationDrill(qualifyReport.evidenceDir);
  const rollbackEv = qualifyReport.evidence['rollback-check.json'];

  const {
    auditedEvidenceManifest,
    proofArtifactManifest,
    artifactManifest,
    manifestFailures,
  } = collectArtifactManifest(qualifyReport.evidenceDir, qualifyReport, migrationDrill);

  const failures = [...qualifyReport.failures, ...migrationDrill.errors, ...manifestFailures];
  const migrationOk = migrationDrill.status === 'missing' || migrationDrill.passed === true;
  const ok = qualifyReport.ok === true && migrationOk && manifestFailures.length === 0;

  const billingReconciliation = {
    externalSpendUsd: 0,
    cloudSeatsProvisioned: 0,
    paidApiCalls: 0,
    gpuRentals: 0,
    withinZeroSpendCap: true,
    costPerTaskMeasured: false,
    billingVerificationMode: 'local-runner-declared',
    note: 'Operator-declared zero-spend policy ($0.00 local lab run; no paid APIs, cloud seats, or GPUs invoked by local runners; no external billing ledger queried). Cost-per-task is unmeasured.',
  };

  const hasRollback = rollbackEv.status === 'present';
  const hasMigration = migrationDrill.status === 'present';
  const hasAnyReadinessEvidence = hasRollback || hasMigration;
  const rollbackOk = rollbackEv.status === 'missing' || rollbackEv.passed === true;
  const allPresentChecksPassed = hasAnyReadinessEvidence && rollbackOk && migrationOk;

  const rollbackAndMigration = {
    rollbackCheck: {
      file: 'rollback-check.json',
      status: rollbackEv.status,
      passed: rollbackEv.passed,
      sha256: rollbackEv.sha256,
      summary: rollbackEv.summary,
      errors: [...rollbackEv.errors],
    },
    migrationDrill: {
      file: migrationDrill.file,
      status: migrationDrill.status,
      passed: migrationDrill.passed,
      sha256: migrationDrill.sha256,
      heldDisputedEffects: [...migrationDrill.heldDisputedEffects],
      errors: [...migrationDrill.errors],
    },
    evidencePresent: {
      rollback: hasRollback,
      migration: hasMigration,
    },
    readiness: !hasAnyReadinessEvidence
      ? 'unmeasured'
      : allPresentChecksPassed
        ? 'present-passed'
        : 'failed',
    allPresentChecksPassed,
  };

  const platformVerdicts = buildPlatformVerdicts(qualifyReport);
  const nextApprovalGates = buildNextApprovalGates();

  return {
    version: 1,
    ok,
    generatedAt: typeof generatedAt === 'string' && generatedAt.trim().length > 0
      ? generatedAt
      : new Date().toISOString(),
    prUrl,
    commitSha: commitSha ?? null,
    evidenceDir: qualifyReport.evidenceDir,
    billingReconciliation,
    platformVerdicts,
    rollbackAndMigration,
    nextApprovalGates,
    auditedEvidenceManifest,
    proofArtifactManifest,
    artifactManifest,
    failures,
    limitations: [...qualifyReport.limitations],
    qualifyReport,
  };
}

export function formatDecisionPacketMarkdown(packet) {
  const b = packet.billingReconciliation;
  const rb = packet.rollbackAndMigration.rollbackCheck;
  const md = packet.rollbackAndMigration.migrationDrill;
  const shortPin = (hex) => (typeof hex === 'string' ? `\`${mdInline(hex.slice(0, 12))}\`` : 'missing');

  const lines = [
    '# Hour 48 Executive Decision Packet',
    '',
    `- **Generated:** ${mdInline(packet.generatedAt)}`,
    `- **Audit status:** **${packet.ok ? 'PASS (present evidence verified; zero production qualification claimed)' : 'FAIL'}**`,
    `- **Pull request:** ${mdInline(packet.prUrl)}`,
    `- **Commit:** ${packet.commitSha ? `\`${mdInline(packet.commitSha)}\`` : 'unpinned'}`,
    `- **External spend:** $${b.externalSpendUsd.toFixed(2)} USD (within $0.00 cap: ${b.withinZeroSpendCap ? 'yes' : 'no'}; mode: \`${mdInline(b.billingVerificationMode ?? 'local-runner-declared')}\`)`,
    '',
    '> **Anti-inflation rule:** No platform is marked `qualified`. Every row is strictly classified as `verified-synthetic`, `dev-exercise`, `blocked`, or `unmeasured`.',
    '',
    '## Platform Verdicts',
    '',
    '| Platform | Verdict | Passed Checks Summary | Exact Missing Evidence for Production |',
    '|---|---|---|---|',
  ];

  for (const pv of packet.platformVerdicts) {
    const missing = pv.missingEvidenceForProduction.map((m) => mdCell(m)).join('; ');
    lines.push(`| ${mdCell(pv.platform)} | \`${mdCell(pv.verdict)}\` | ${mdCell(pv.passedChecksSummary)} | ${missing} |`);
  }

  lines.push(
    '',
    '## Billing & Spend Reconciliation',
    '',
    `- External spend: **$${b.externalSpendUsd.toFixed(2)} USD**`,
    `- Cloud seats provisioned: **${b.cloudSeatsProvisioned}**`,
    `- Paid API calls: **${b.paidApiCalls}**`,
    `- GPU rentals: **${b.gpuRentals}**`,
    `- Within zero-spend cap: **${b.withinZeroSpendCap ? 'true' : 'false'}**`,
    `- Billing verification mode: \`${mdInline(b.billingVerificationMode ?? 'local-runner-declared')}\``,
    `- Note: ${mdInline(b.note)}`,
    '',
    '## Rollback & Migration Readiness',
    '',
    `- Readiness status: \`${mdInline(packet.rollbackAndMigration.readiness ?? 'unmeasured')}\` (allPresentChecksPassed=\`${String(packet.rollbackAndMigration.allPresentChecksPassed)}\`)`,
    `- \`rollback-check.json\`: status=\`${mdInline(rb.status)}\`, passed=\`${String(rb.passed)}\`, sha256=${shortPin(rb.sha256)}`,
    `- \`migration-drill.json\`: status=\`${mdInline(md.status)}\`, passed=\`${String(md.passed)}\`, heldDisputedEffects=${md.heldDisputedEffects.length}, sha256=${shortPin(md.sha256)}`,
    '',
    '## Next Approval Gates (Proposals Only — Awaiting Owner Approval)',
    '',
    '| Gate | Proposed Max (USD) | Status | Release Condition & Cutoff |',
    '|---|---:|---|---|',
  );

  for (const gate of packet.nextApprovalGates) {
    lines.push(`| ${mdCell(gate.title)} | $${gate.proposedMaxUsd.toFixed(2)} | \`${mdCell(gate.status)}\` | ${mdCell(gate.releaseCondition)} |`);
  }

  lines.push(
    '',
    '## Limitations & Exact Missing Evidence',
    '',
    ...packet.limitations.map((l) => `- ${mdInline(l)}`),
  );

  if (packet.failures.length > 0) {
    lines.push('', '## Failures', '', ...packet.failures.map((f) => `- ${mdInline(f)}`));
  }

  const auditedItems = Array.isArray(packet.auditedEvidenceManifest)
    ? packet.auditedEvidenceManifest
    : packet.artifactManifest.filter((item) => item.category === 'audited-evidence');
  const proofItems = Array.isArray(packet.proofArtifactManifest)
    ? packet.proofArtifactManifest
    : packet.artifactManifest.filter((item) => item.category === 'proof-artifact');

  lines.push(
    '',
    '## Audited Evidence (SHA-256 Verified)',
    '',
    '| File | Status | Bytes | SHA-256 |',
    '|---|---|---:|---|',
  );
  if (auditedItems.length === 0) {
    lines.push('| — | none | 0 | — |');
  } else {
    for (const item of auditedItems) {
      const hashCell = typeof item.sha256 === 'string' ? `\`${mdCell(item.sha256)}\`` : '—';
      lines.push(`| ${mdCell(item.file)} | \`${mdCell(item.status)}\` | ${item.bytes ?? '—'} | ${hashCell} |`);
    }
  }

  lines.push(
    '',
    '## Pinned Proof Artifacts (SHA-256 Pinned, Not Independently Re-Parsed)',
    '',
    '| File | Status | Bytes | SHA-256 |',
    '|---|---|---:|---|',
  );
  if (proofItems.length === 0) {
    lines.push('| — | none | 0 | — |');
  } else {
    for (const item of proofItems) {
      const hashCell = typeof item.sha256 === 'string' ? `\`${mdCell(item.sha256)}\`` : '—';
      lines.push(`| ${mdCell(item.file)} | \`${mdCell(item.status)}\` | ${item.bytes ?? '—'} | ${hashCell} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function isInsideDir(targetPath, dirPath) {
  const rel = relative(dirPath, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function checkOutputTarget(dest, evidenceDir) {
  if (evidenceDir && isInsideDir(dest, resolve(String(evidenceDir)))) {
    throw new Error(`Refusing to write output inside evidence directory: ${dest}`);
  }
  try {
    const info = lstatSync(dest);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`Refusing symlink or non-regular output path: ${dest}`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function writeFileNoSymlink(filePath, content, { evidenceDir = null } = {}) {
  const dest = resolve(String(filePath));
  checkOutputTarget(dest, evidenceDir);

  const buf = Buffer.from(content, 'utf8');
  const tmpPath = join(
    dirname(dest),
    `.decision-packet-${process.pid}-${randomBytes(8).toString('hex')}.tmp`,
  );
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(tmpPath, flags, 0o600);
  let closed = false;
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
    closeSync(fd);
    closed = true;
    checkOutputTarget(dest, evidenceDir);
    renameSync(tmpPath, dest);
  } catch (err) {
    if (!closed) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  return dest;
}

function parseCliArgs(argv) {
  const out = { evidenceDir: null, jsonOut: null, mdOut: null, commitSha: null, prUrl: DEFAULT_PR_URL };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json-out' || arg === '--md-out' || arg === '--commit' || arg === '--pr-url') {
      if (seen.has(arg)) throw new Error(`Duplicate flag: ${arg}`);
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      seen.add(arg);
      const val = argv[++i];
      if (arg === '--json-out') out.jsonOut = val;
      else if (arg === '--md-out') out.mdOut = val;
      else if (arg === '--commit') out.commitSha = val;
      else if (arg === '--pr-url') out.prUrl = val;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (out.evidenceDir === null) {
      out.evidenceDir = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }
  if (!out.evidenceDir) {
    throw new Error('Usage: node replay/decision-packet.mjs <evidence-dir> [--json-out <file>] [--md-out <file>] [--commit <sha>]');
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const packet = buildDecisionPacket({
      evidenceDir: opts.evidenceDir,
      prUrl: opts.prUrl,
      commitSha: opts.commitSha,
    });
    if (opts.jsonOut && opts.mdOut && resolve(opts.jsonOut) === resolve(opts.mdOut)) {
      throw new Error('Refusing colliding --json-out and --md-out paths');
    }
    let jsonWritten = null;
    let mdWritten = null;
    if (opts.jsonOut) {
      jsonWritten = writeFileNoSymlink(opts.jsonOut, `${JSON.stringify(packet, null, 2)}\n`, {
        evidenceDir: packet.evidenceDir,
      });
    }
    if (opts.mdOut) {
      mdWritten = writeFileNoSymlink(opts.mdOut, formatDecisionPacketMarkdown(packet), {
        evidenceDir: packet.evidenceDir,
      });
    }
    const summary = {
      ok: packet.ok,
      generatedAt: packet.generatedAt,
      prUrl: packet.prUrl,
      commitSha: packet.commitSha,
      evidenceDir: packet.evidenceDir,
      jsonOut: jsonWritten,
      mdOut: mdWritten,
      artifactCount: packet.artifactManifest.length,
      verdicts: packet.platformVerdicts.map((v) => ({ platform: v.platform, verdict: v.verdict })),
      failures: packet.failures,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!packet.ok) process.exitCode = 1;
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err?.message ?? String(err) }, null, 2));
    process.exitCode = 1;
  }
}
