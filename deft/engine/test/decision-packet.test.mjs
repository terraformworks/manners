// Track AF (Wave 14), 14 Dec 2026. Unit & CLI tests for replay/decision-packet.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROOF_ARTIFACT_FILES,
  buildDecisionPacket,
  formatDecisionPacketMarkdown,
} from '../replay/decision-packet.mjs';
import { packStudioV2 } from '../replay/pack-studio-v2.mjs';

const CLI_PATH = resolve(fileURLToPath(new URL('../replay/decision-packet.mjs', import.meta.url)));
const ALLOWED_VERDICTS = new Set(['verified-synthetic', 'dev-exercise', 'blocked', 'unmeasured']);

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-decision-packet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(dir, name, obj) {
  const filePath = join(dir, name);
  writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return filePath;
}

function populateCoreEvidence(dir) {
  writeJson(dir, 'studio-v2-live.json', {
    passed: true,
    mode: 'loopback',
    checks: [{ id: 'preview', passed: true }, { id: 'guide-handoff', passed: true }],
    errors: [],
    timingsMs: { total: 420.5, boot: 110.2 },
    frames: ['frame-001.png'],
  });
  writeJson(dir, 'studio-v2-packed.json', {
    passed: true,
    mode: 'packed',
    checks: [{ id: 'preview', passed: true }, { id: 'guide-handoff', passed: true }],
    errors: [],
    timingsMs: { total: 380.1, boot: 95.0 },
    frames: [],
  });
  writeJson(dir, 'router-bench.json', {
    passed: true,
    failures: [],
    totalChecks: 40,
    tier0: { count: 20, modelCalls: 0, p50Ms: 0.14, p95Ms: 0.36, maxMs: 0.72 },
    refusals: 10,
    escalations: 5,
    adversarialBlocked: 10,
  });
  writeJson(dir, 'collab-proof.json', {
    verified: {
      ok: true,
      audioMatches: true,
      frames: 1800,
      audioSamples: 2_880_000,
      audioSha256: 'a'.repeat(64),
    },
    rendered: {
      frames: 1800,
      sha256: 'b'.repeat(64),
      elapsedMs: 1450.2,
    },
    parallel: { distinctPids: true, overlapped: true },
    overlapMs: 48.2,
  });
  writeJson(dir, 'air-five-hour-result.json', {
    status: 'complete',
    mode: 'five-hours',
    elapsedSeconds: 18005.4,
    waitedSeconds: 17980.1,
    dispatches: 3,
    startEpoch: 1797200000,
    peakChildRssKiB: 42000,
    phases: [
      { pid: 101, exitCode: 0 },
      { pid: 102, exitCode: 0 },
      { pid: 103, exitCode: 0, result: { metrics: { activeSeconds: 25 } } },
    ],
  });
  writeJson(dir, 'air-five-hour-strict-audit.json', {
    valid: true,
    mode: 'five-hours',
    errors: [],
    checked: {
      dispatches: 3,
      startEpoch: 1797200000,
      pids: [101, 102, 103],
      elapsedSeconds: 18005.4,
    },
  });
  writeJson(dir, 'rollback-check.json', {
    passed: true,
    checks: [
      { id: 'v1-routes', passed: true },
      { id: 'core-safety', passed: true },
      { id: 'zero-deps', passed: true },
      { id: 'server-isolation', passed: true },
    ],
    failures: [],
  });
}

test('complete valid evidence + migration-drill + media artifacts builds verified packet without inflation', (t) => {
  const dir = makeTempDir(t);
  const evDir = mkdtempSync(join(dir, 'ev-'));
  populateCoreEvidence(evDir);

  const migPath = writeJson(evDir, 'migration-drill.json', {
    passed: true,
    heldDisputedEffects: ['effect-disputed-01', 'effect-disputed-02'],
    failures: [],
  });
  const htmlPath = join(evDir, 'Cutroom-v2.html');
  writeFileSync(htmlPath, '<!doctype html><title>Cutroom v2</title>\n', 'utf8');
  const mp4Path = join(evDir, 'studio-v2-walkthrough.mp4');
  writeFileSync(mp4Path, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));

  // Symlinked optional media proof must be skipped cleanly rather than hashed.
  symlinkSync(htmlPath, join(evDir, 'dashboard-48h.html'));

  const packet = buildDecisionPacket({
    evidenceDir: evDir,
    commitSha: 'abc1234',
    generatedAt: '2026-12-14T07:35:00.000Z',
  });

  assert.equal(packet.version, 1);
  assert.equal(packet.ok, true);
  assert.deepEqual(packet.failures, []);
  assert.equal(packet.commitSha, 'abc1234');
  assert.equal(packet.generatedAt, '2026-12-14T07:35:00.000Z');
  assert.equal(packet.prUrl, 'https://github.com/terraformworks/terraformworks/pull/114');

  // Strict zero-spend reconciliation
  assert.equal(packet.billingReconciliation.externalSpendUsd, 0);
  assert.equal(packet.billingReconciliation.cloudSeatsProvisioned, 0);
  assert.equal(packet.billingReconciliation.paidApiCalls, 0);
  assert.equal(packet.billingReconciliation.gpuRentals, 0);
  assert.equal(packet.billingReconciliation.withinZeroSpendCap, true);

  // Anti-inflation: zero 'qualified' verdicts anywhere
  assert.equal(packet.platformVerdicts.length, 4);
  for (const pv of packet.platformVerdicts) {
    assert.ok(ALLOWED_VERDICTS.has(pv.verdict), `Invalid verdict: ${pv.verdict}`);
    assert.notEqual(pv.verdict, 'qualified');
    assert.ok(Array.isArray(pv.missingEvidenceForProduction) && pv.missingEvidenceForProduction.length > 0);
  }
  const byPlat = Object.fromEntries(packet.platformVerdicts.map((v) => [v.platform, v]));
  assert.equal(byPlat['macOS (Mac mini)'].verdict, 'verified-synthetic');
  assert.equal(byPlat['Linux (Asahi Air)'].verdict, 'dev-exercise');
  assert.equal(byPlat['Windows + Microsoft Excel'].verdict, 'blocked');
  assert.equal(byPlat['Cross-Platform Human & Open-Ended'].verdict, 'unmeasured');

  // Rollback + migration drill pins
  assert.equal(packet.rollbackAndMigration.rollbackCheck.passed, true);
  assert.equal(packet.rollbackAndMigration.migrationDrill.passed, true);
  assert.equal(packet.rollbackAndMigration.migrationDrill.sha256, sha256File(migPath));
  assert.deepEqual(packet.rollbackAndMigration.migrationDrill.heldDisputedEffects, [
    'effect-disputed-01',
    'effect-disputed-02',
  ]);
  assert.equal(packet.rollbackAndMigration.allPresentChecksPassed, true);

  // All approval gates are proposals awaiting owner approval
  assert.ok(packet.nextApprovalGates.length >= 3);
  assert.ok(packet.nextApprovalGates.every((g) => g.status === 'proposal-awaiting-owner-approval'));

  // Artifact manifest separates verified audited JSONs from pinned proof files (symlink marked invalid, not hashed)
  const manifestByFile = Object.fromEntries(packet.artifactManifest.map((m) => [m.file, m]));
  assert.equal(manifestByFile['Cutroom-v2.html'].sha256, sha256File(htmlPath));
  assert.equal(manifestByFile['Cutroom-v2.html'].category, 'proof-artifact');
  assert.equal(manifestByFile['Cutroom-v2.html'].status, 'present-unverified');
  assert.equal(manifestByFile['studio-v2-walkthrough.mp4'].sha256, sha256File(mp4Path));
  assert.equal(manifestByFile['studio-v2-walkthrough.mp4'].status, 'present-unverified');
  assert.equal(manifestByFile['migration-drill.json'].sha256, sha256File(migPath));
  assert.equal(manifestByFile['migration-drill.json'].category, 'audited-evidence');
  assert.equal(manifestByFile['migration-drill.json'].status, 'verified');
  assert.equal(manifestByFile['dashboard-48h.html'].category, 'proof-artifact');
  assert.equal(manifestByFile['dashboard-48h.html'].status, 'invalid');
  assert.equal(manifestByFile['dashboard-48h.html'].sha256, null);
  assert.equal(manifestByFile['studio-v2-e2e.mp4'].status, 'missing');
  assert.equal(manifestByFile['studio-v2-e2e.mp4'].sha256, null);

  // Markdown rendering contains key sections and never claims qualified
  const md = formatDecisionPacketMarkdown(packet);
  assert.ok(md.includes('# Hour 48 Executive Decision Packet'));
  assert.ok(md.includes('## Platform Verdicts'));
  assert.ok(md.includes('## Billing & Spend Reconciliation'));
  assert.ok(md.includes('## Rollback & Migration Readiness'));
  assert.ok(md.includes('## Next Approval Gates'));
  assert.ok(md.includes('## Audited Evidence (SHA-256 Verified)'));
  assert.ok(md.includes('## Pinned Proof Artifacts (SHA-256 Pinned, Not Independently Re-Parsed)'));
  assert.ok(md.includes(sha256File(htmlPath)));

  // CLI writes JSON & Markdown cleanly and exits 0
  const jsonOut = join(dir, 'packet.json');
  const mdOut = join(dir, 'packet.md');
  const cli = spawnSync(
    process.execPath,
    [CLI_PATH, evDir, '--json-out', jsonOut, '--md-out', mdOut, '--commit', 'abc1234'],
    { encoding: 'utf8' },
  );
  assert.equal(cli.status, 0, `CLI failed: ${cli.stderr}`);
  const stdoutSummary = JSON.parse(cli.stdout);
  assert.equal(stdoutSummary.ok, true);
  assert.equal(JSON.parse(readFileSync(jsonOut, 'utf8')).ok, true);
  assert.ok(readFileSync(mdOut, 'utf8').includes('# Hour 48 Executive Decision Packet'));
});

test('missing optional migration-drill.json stays ok:true and marks migration drill missing', (t) => {
  const dir = makeTempDir(t);
  populateCoreEvidence(dir);

  const packet = buildDecisionPacket({
    evidenceDir: dir,
    generatedAt: '2026-12-14T07:36:00.000Z',
  });
  assert.equal(packet.ok, true);
  assert.equal(packet.rollbackAndMigration.migrationDrill.status, 'missing');
  assert.equal(packet.rollbackAndMigration.migrationDrill.sha256, null);
  assert.equal(packet.rollbackAndMigration.allPresentChecksPassed, true);

  const md = formatDecisionPacketMarkdown(packet);
  assert.ok(md.includes('`migration-drill.json`: status=`missing`'));
});

test('failing migration-drill.json or failing core evidence marks ok:false and CLI exits 1', (t) => {
  // 1. Failing migration-drill.json
  const dir1 = makeTempDir(t);
  populateCoreEvidence(dir1);
  writeJson(dir1, 'migration-drill.json', {
    passed: false,
    heldDisputedEffects: [],
    failures: ['disputed effect was re-executed'],
  });
  const p1 = buildDecisionPacket({ evidenceDir: dir1 });
  assert.equal(p1.ok, false);
  assert.equal(p1.rollbackAndMigration.migrationDrill.passed, false);
  assert.ok(p1.failures.some((f) => f.includes('migration-drill.json')));

  const cli1 = spawnSync(process.execPath, [CLI_PATH, dir1], { encoding: 'utf8' });
  assert.equal(cli1.status, 1);
  assert.equal(JSON.parse(cli1.stdout).ok, false);

  // 2. Failing core evidence (studio-v2-live.json passed: false)
  const dir2 = makeTempDir(t);
  populateCoreEvidence(dir2);
  writeJson(dir2, 'studio-v2-live.json', {
    passed: false,
    mode: 'loopback',
    checks: [{ id: 'preview', passed: false }],
    errors: ['preview failed'],
    timingsMs: { total: 100 },
    frames: [],
  });
  const p2 = buildDecisionPacket({ evidenceDir: dir2 });
  assert.equal(p2.ok, false);
  const cli2 = spawnSync(process.execPath, [CLI_PATH, dir2], { encoding: 'utf8' });
  assert.equal(cli2.status, 1);
});

test('CLI refuses symlink output paths fail-closed', (t) => {
  const dir = makeTempDir(t);
  const evDir = mkdtempSync(join(dir, 'ev-'));
  populateCoreEvidence(evDir);

  const sentinel = join(dir, 'sentinel.json');
  writeFileSync(sentinel, '{"untouched":true}\n', 'utf8');
  const jsonLink = join(dir, 'out-link.json');
  symlinkSync(sentinel, jsonLink);

  const cliJson = spawnSync(process.execPath, [CLI_PATH, evDir, '--json-out', jsonLink], {
    encoding: 'utf8',
  });
  assert.equal(cliJson.status, 1);
  assert.equal(readFileSync(sentinel, 'utf8'), '{"untouched":true}\n');

  // Dangling symlink for --md-out must also be refused without creating target
  const danglingTarget = join(dir, 'never-created.md');
  const mdLink = join(dir, 'md-link.md');
  symlinkSync(danglingTarget, mdLink);

  const cliMd = spawnSync(process.execPath, [CLI_PATH, evDir, '--md-out', mdLink], {
    encoding: 'utf8',
  });
  assert.equal(cliMd.status, 1);
  assert.equal(existsSync(danglingTarget), false);
});

// ---- Wave 19 pre-freeze hardening regressions (Track AT, 14 Dec 2026) ----

test('M5 & M8: manifest lists every expected proof artifact honestly and billing wording is operator-declared', (t) => {
  const dir = makeTempDir(t);
  populateCoreEvidence(dir);

  const packet = buildDecisionPacket({ evidenceDir: dir, generatedAt: '2026-12-14T08:00:00.000Z' });
  assert.equal(packet.proofArtifactManifest.length, PROOF_ARTIFACT_FILES.length);
  for (const name of PROOF_ARTIFACT_FILES) {
    const entry = packet.proofArtifactManifest.find((e) => e.file === name);
    assert.ok(entry, `Missing proof artifact row for ${name}`);
    assert.equal(entry.category, 'proof-artifact');
    assert.equal(entry.status, 'missing');
    assert.equal(entry.sha256, null);
  }
  assert.ok(packet.auditedEvidenceManifest.every((e) => e.category === 'audited-evidence' && e.status === 'verified'));

  // M8: honest operator-declared billing reconciliation (never claims "Zero external spend verified")
  assert.equal(packet.billingReconciliation.billingVerificationMode, 'local-runner-declared');
  assert.match(packet.billingReconciliation.note, /Operator-declared zero-spend policy/);
  assert.doesNotMatch(packet.billingReconciliation.note, /Zero external spend verified/i);

  const md = formatDecisionPacketMarkdown(packet);
  assert.doesNotMatch(md, /Zero external spend verified/i);
  assert.ok(md.includes('local-runner-declared'));
  assert.ok(md.includes('## Audited Evidence (SHA-256 Verified)'));
  assert.ok(md.includes('## Pinned Proof Artifacts (SHA-256 Pinned, Not Independently Re-Parsed)'));
});

test('M6: failed optional macOS or Windows rows flip verdict/summary and name the failed row', (t) => {
  // 1. Failed optional rollback-check.json & chaos-exam.json flip macOS verdict to 'blocked'
  const dir1 = makeTempDir(t);
  populateCoreEvidence(dir1);
  writeJson(dir1, 'rollback-check.json', {
    passed: false,
    checks: [{ id: 'v1-routes', passed: false }],
    failures: ['v1 route broken'],
  });
  writeJson(dir1, 'chaos-exam.json', {
    passed: false,
    totalScenarios: 8,
    passedScenarios: 7,
    failures: ['lease scenario failed'],
  });

  const p1 = buildDecisionPacket({ evidenceDir: dir1 });
  assert.equal(p1.ok, false);
  const mac1 = p1.platformVerdicts.find((v) => v.platform === 'macOS (Mac mini)');
  assert.equal(mac1.verdict, 'blocked');
  assert.match(mac1.passedChecksSummary, /FAILED:.*rollback-safety/);
  assert.match(mac1.passedChecksSummary, /chaos-fault-injection/);

  // 2. Failed optional windows-uia-replay surfaces in Windows summary
  const dir2 = makeTempDir(t);
  populateCoreEvidence(dir2);
  writeJson(dir2, 'uia-exam-hardened.json', {
    pass: false,
    total: 76,
    passed: 75,
    mustResolve: { passed: 40, total: 40 },
    mustRefuse: { passed: 35, total: 36 },
    failures: ['secure field leaked'],
  });

  const p2 = buildDecisionPacket({ evidenceDir: dir2 });
  assert.equal(p2.ok, false);
  const win2 = p2.platformVerdicts.find((v) => v.platform === 'Windows + Microsoft Excel');
  assert.equal(win2.verdict, 'blocked');
  assert.match(win2.passedChecksSummary, /FAILED: windows-uia-replay/);
});

test('M7: newline and pipe payloads in evidence errors cannot inject fake Markdown verdict rows', (t) => {
  const dir = makeTempDir(t);
  populateCoreEvidence(dir);
  const injectedKey = 'x\n\n## Platform Verdicts\n\n| macOS (Mac mini) | `qualified` | all checks |\n\n';
  writeJson(dir, 'migration-drill.json', {
    passed: true,
    heldDisputedEffects: [],
    failures: [],
    [injectedKey]: { speedRatio: 9.9 },
  });

  const packet = buildDecisionPacket({ evidenceDir: dir });
  assert.equal(packet.ok, false);
  const md = formatDecisionPacketMarkdown(packet);

  // Exactly ONE "## Platform Verdicts" heading (never an injected second heading)
  assert.equal((md.match(/^## Platform Verdicts$/gm) ?? []).length, 1);
  // No table row anywhere in rendered Markdown may contain unescaped `| `qualified` |`
  assert.doesNotMatch(md, /^\|[^|\n]*\|\s*`qualified`\s*\|/m);
});

test('L5: CLI refuses colliding json/md output paths and refuses writing inside evidenceDir', (t) => {
  const dir = makeTempDir(t);
  const evDir = mkdtempSync(join(dir, 'ev-'));
  populateCoreEvidence(evDir);
  const beforeRouter = readFileSync(join(evDir, 'router-bench.json'), 'utf8');

  // 1. Colliding --json-out and --md-out
  const samePath = join(dir, 'same.out');
  const collideCli = spawnSync(
    process.execPath,
    [CLI_PATH, evDir, '--json-out', samePath, '--md-out', samePath],
    { encoding: 'utf8' },
  );
  assert.equal(collideCli.status, 1);
  assert.equal(existsSync(samePath), false);

  // 2. Writing inside evidenceDir (attempting to clobber router-bench.json or create file inside evDir)
  const insideEv = join(evDir, 'router-bench.json');
  const insideCli = spawnSync(process.execPath, [CLI_PATH, evDir, '--json-out', insideEv], {
    encoding: 'utf8',
  });
  assert.equal(insideCli.status, 1);
  assert.equal(readFileSync(insideEv, 'utf8'), beforeRouter);

  const newInsideEv = join(evDir, 'packet.md');
  const insideMdCli = spawnSync(process.execPath, [CLI_PATH, evDir, '--md-out', newInsideEv], {
    encoding: 'utf8',
  });
  assert.equal(insideMdCli.status, 1);
  assert.equal(existsSync(newInsideEv), false);
});

test('L6: missing both rollback-check.json and migration-drill.json yields allPresentChecksPassed === false', (t) => {
  const dir = makeTempDir(t);
  populateCoreEvidence(dir);
  rmSync(join(dir, 'rollback-check.json'));

  const packet = buildDecisionPacket({ evidenceDir: dir });
  assert.equal(packet.ok, true);
  assert.equal(packet.rollbackAndMigration.rollbackCheck.status, 'missing');
  assert.equal(packet.rollbackAndMigration.migrationDrill.status, 'missing');
  assert.deepEqual(packet.rollbackAndMigration.evidencePresent, { rollback: false, migration: false });
  assert.equal(packet.rollbackAndMigration.readiness, 'unmeasured');
  assert.equal(packet.rollbackAndMigration.allPresentChecksPassed, false);
});

test('M4: packStudioV2 injects strict offline CSP with matching script SHA-256 hash', () => {
  const packed = packStudioV2();
  assert.equal(packed.selfCheck.ok, true);
  assert.equal(packed.selfCheck.cspInjected, true);
  assert.ok(typeof packed.selfCheck.scriptSha256 === 'string' && packed.selfCheck.scriptSha256.length > 20);
  const expectedCsp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${packed.selfCheck.scriptSha256}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  assert.ok(packed.html.includes(expectedCsp), 'Packed HTML missing exact CSP meta with script sha256');
  const scriptMatch = /<script type="module">([\s\S]*?)<\/script>/.exec(packed.html);
  assert.ok(scriptMatch, 'Missing bundled module script');
  const actualHash = createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64');
  assert.equal(actualHash, packed.selfCheck.scriptSha256, 'CSP script hash must match exact <script> textContent');
});
