// Track Q (Wave 10), 14 Dec 2026. Unit tests for consent-gated, hash-chained
// trajectory and preference-pair logging (packages/computer-use/engine/trajectory-log.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GENESIS_SHA256,
  TrajectoryCollector,
  verifyTrajectoryLog,
} from '../trajectory-log.mjs';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-traj-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sampleStep(overrides = {}) {
  return {
    taskId: 'cutroom-trim-01',
    request: 'Hold Ridge 6 frames longer',
    beforeScene: {
      generation: 1,
      frame: 10,
      surface: 'cutroom-studio-v2',
      controls: [
        { id: 'preview-later', role: 'button', label: 'Preview +6 frames', protected: false },
        { id: 'apply', role: 'button', label: 'Apply', protected: false },
      ],
    },
    afterScene: {
      generation: 2,
      frame: 11,
      surface: 'cutroom-studio-v2',
      controls: [
        { id: 'preview-later', role: 'button', label: 'Preview +6 frames', protected: false },
        { id: 'apply', role: 'button', label: 'Apply', protected: false },
      ],
    },
    alternatives: [{ action: 'preview', delta: 15 }, { action: 'keep', delta: 0 }],
    action: { verb: 'trim-later', delta: 6, targetId: 'preview-later' },
    expectedOutcome: { split: 186, total: 360 },
    observedOutcome: { split: 186, total: 360 },
    verified: true,
    humanCorrected: false,
    timingMs: 1.42,
    ...overrides,
  };
}

function samplePair(overrides = {}) {
  return {
    taskId: 'cutroom-trim-01',
    decisionPoint: 'ridge-to-afterglow-cut',
    beforeState: { split: 180, total: 360, surface: 'cutroom-studio-v2' },
    agentProposal: { action: 'preview', delta: 6, nextSplit: 186 },
    humanPreferred: { action: 'preview', delta: 12, nextSplit: 192 },
    diffSummary: { deltaDiffFrames: 6, fromSplit: 186, toSplit: 192 },
    rationale: 'Holding Ridge 12 frames lets the visual beat settle before cutting.',
    ...overrides,
  };
}

function canonicalForHash(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalForHash);
  const out = {};
  for (const k of Object.keys(value).sort()) {
    if (value[k] !== undefined) out[k] = canonicalForHash(value[k]);
  }
  return out;
}

function rehashRecord(record) {
  const body = {};
  for (const k of Object.keys(record)) {
    if (k !== 'entrySha256') body[k] = record[k];
  }
  const entrySha256 = createHash('sha256')
    .update(JSON.stringify(canonicalForHash(body)), 'utf8')
    .digest('hex');
  return canonicalForHash({ ...body, entrySha256 });
}

test('strict consent gate writes zero files when consent is omitted, false, or non-boolean', (t) => {
  const dir = makeTempDir(t);
  const cases = [
    { name: 'default-omitted', opts: undefined },
    { name: 'explicit-false', opts: { trainingConsent: false } },
    { name: 'truthy-string', opts: { trainingConsent: 'true' } },
    { name: 'truthy-number', opts: { trainingConsent: 1 } },
  ];

  for (const c of cases) {
    const logPath = join(dir, c.name, 'nested', 'trajectory.jsonl');
    const collector = new TrajectoryCollector(logPath, c.opts);
    assert.equal(collector.trainingConsent, false);

    const stepRes = collector.recordStep(sampleStep());
    assert.deepEqual(stepRes, { recorded: false, reason: 'consent-not-granted' });

    const pairRes = collector.recordPreferencePair(samplePair());
    assert.deepEqual(pairRes, { recorded: false, reason: 'consent-not-granted' });

    assert.equal(existsSync(logPath), false, `Consent-off case ${c.name} must not create log file`);
    assert.equal(existsSync(join(dir, c.name)), false, `Consent-off case ${c.name} must not create directories`);
  }
});

test('containsPersonalData fails closed for both steps and preference pairs without writing', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'pii.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  const topPii = collector.recordStep(sampleStep({ containsPersonalData: true }));
  assert.deepEqual(topPii, { recorded: false, reason: 'personal-data-prohibited' });

  const nestedPii = collector.recordStep(
    sampleStep({
      beforeScene: {
        ...sampleStep().beforeScene,
        controls: [
          ...sampleStep().beforeScene.controls,
          { id: 'user-email', role: 'text', label: 'Email', containsPersonalData: true },
        ],
      },
    }),
  );
  assert.deepEqual(nestedPii, { recorded: false, reason: 'personal-data-prohibited' });

  const pairPii = collector.recordPreferencePair(samplePair({ containsPersonalData: true }));
  assert.deepEqual(pairPii, { recorded: false, reason: 'personal-data-prohibited' });

  assert.equal(existsSync(logPath), false, 'Personal-data refusals must not create log file');
});

test('recordStep strips confidential controls, secret keys, and inline secret strings', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'redacted.jsonl');
  const collector = new TrajectoryCollector(logPath, {
    trainingConsent: true,
    licenseTag: 'synthetic-cutroom-v1',
    clock: () => '2026-12-14T05:10:00.000Z',
  });

  const stepWithSecrets = sampleStep({
    request: 'Preview +6f with Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and password=hunter2',
    beforeScene: {
      generation: 1,
      frame: 10,
      surface: 'cutroom-studio-v2',
      apiKey: 'sk-live-secret99999999',
      cookie: 'session_id=topsecret',
      controls: [
        { id: 'preview-later', role: 'button', label: 'Preview +6 frames', confidential: false },
        { id: 'vault-secret', role: 'textbox', label: 'Vault Master Key', value: 'ultra-private', confidential: true },
        { id: 'apply', role: 'button', label: 'Apply', token: ['tok', '0000', 'test'].join('-'), secret: 'shh' },
      ],
    },
    observedOutcome: {
      split: 186,
      note: 'CONFIDENTIAL: salary-sheet token=abc12345',
      password: 'do-not-log-password',
    },
  });

  const res = collector.recordStep(stepWithSecrets);
  assert.equal(res.recorded, true);
  assert.equal(res.kind, 'step');
  assert.equal(res.seq, 1);
  assert.equal(res.prevSha256, GENESIS_SHA256);
  assert.ok(res.redactedCount >= 8, `Expected >= 8 redactions, got ${res.redactedCount}`);

  const raw = readFileSync(logPath, 'utf8');
  for (const forbidden of [
    'vault-secret',
    'Vault Master Key',
    'ultra-private',
    'sk-live-secret99999999',
    'session_id=topsecret',
    'tok-0000-test',
    'hunter2',
    'eyJhbGciOiJIUzI1NiJ9',
    'do-not-log-password',
    'CONFIDENTIAL',
    '"password"',
    '"apiKey"',
    '"cookie"',
    '"token"',
    '"secret"',
  ]) {
    assert.equal(raw.includes(forbidden), false, `Raw JSONL leaked forbidden substring: ${forbidden}`);
  }

  const parsed = JSON.parse(raw.trim());
  assert.equal(parsed.consentVerified, true);
  assert.equal(parsed.licenseTag, 'synthetic-cutroom-v1');
  assert.deepEqual(
    parsed.payload.beforeScene.controls.map((c) => c.id),
    ['preview-later', 'apply'],
  );
  assert.ok(parsed.payload.request.includes('[REDACTED]'));
  assert.ok(parsed.payload.observedOutcome.note.includes('[REDACTED]'));

  const verification = verifyTrajectoryLog(logPath);
  assert.deepEqual(verification, {
    valid: true,
    entries: 1,
    steps: 1,
    preferencePairs: 0,
    errors: [],
  });
});

test('recordPreferencePair refuses identical proposals and confidential/secret fields', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'prefs.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  // Structurally identical object with different key order -> refused
  const identicalObj = collector.recordPreferencePair(
    samplePair({
      agentProposal: { delta: 6, nextSplit: 186, action: 'preview' },
      humanPreferred: { action: 'preview', nextSplit: 186, delta: 6 },
    }),
  );
  assert.deepEqual(identicalObj, { recorded: false, reason: 'identical-proposals' });

  // Identical primitive proposals -> refused
  const identicalPrim = collector.recordPreferencePair(
    samplePair({ agentProposal: 186, humanPreferred: 186 }),
  );
  assert.deepEqual(identicalPrim, { recorded: false, reason: 'identical-proposals' });

  // Confidential flag inside beforeState -> refused
  const confidentialPair = collector.recordPreferencePair(
    samplePair({
      beforeState: { split: 180, panelNote: { confidential: true, text: 'private' } },
    }),
  );
  assert.equal(confidentialPair.recorded, false);
  assert.equal(confidentialPair.reason, 'confidential-data-prohibited');

  // Secret field name -> refused
  const secretKeyPair = collector.recordPreferencePair(
    samplePair({
      beforeState: { split: 180, apiKey: ['dummy', 'key', '0000'].join('-') },
    }),
  );
  assert.equal(secretKeyPair.recorded, false);
  assert.equal(secretKeyPair.reason, 'confidential-data-prohibited');

  // Inline secret in rationale -> refused
  const inlineSecretPair = collector.recordPreferencePair(
    samplePair({
      rationale: 'Better pacing; password=hunter2',
    }),
  );
  assert.equal(inlineSecretPair.recorded, false);
  assert.equal(inlineSecretPair.reason, 'confidential-data-prohibited');

  assert.equal(existsSync(logPath), false, 'Refused preference pairs must not create log file');
});

test('hash chain spans steps, preference pairs, and resumed collector instances', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'chained.jsonl');
  let tick = 0;
  const clock = () => `2026-12-14T05:10:0${tick++}.000Z`;

  const c1 = new TrajectoryCollector(logPath, { trainingConsent: true, clock });
  const r1 = c1.recordStep(sampleStep());
  const r2 = c1.recordPreferencePair(samplePair());

  assert.equal(r1.recorded, true);
  assert.equal(r1.prevSha256, GENESIS_SHA256);
  assert.equal(r2.recorded, true);
  assert.equal(r2.prevSha256, r1.entrySha256);
  assert.notEqual(r2.entrySha256, r1.entrySha256);

  // Resume with a new collector instance on the same file
  const c2 = new TrajectoryCollector(logPath, { trainingConsent: true, clock });
  const r3 = c2.recordStep(sampleStep({ taskId: 'cutroom-trim-02', humanCorrected: true }));
  assert.equal(r3.recorded, true);
  assert.equal(r3.seq, 3);
  assert.equal(r3.prevSha256, r2.entrySha256);

  const verified = verifyTrajectoryLog(logPath);
  assert.deepEqual(verified, {
    valid: true,
    entries: 3,
    steps: 2,
    preferencePairs: 1,
    errors: [],
  });
});

test('verifyTrajectoryLog detects tampered payload, broken chain, false consent, and leaked confidential strings', (t) => {
  const dir = makeTempDir(t);
  const basePath = join(dir, 'base.jsonl');
  const collector = new TrajectoryCollector(basePath, {
    trainingConsent: true,
    clock: () => '2026-12-14T05:12:00.000Z',
  });
  collector.recordStep(sampleStep());
  collector.recordPreferencePair(samplePair());
  const baseLines = readFileSync(basePath, 'utf8').trim().split('\n');
  assert.equal(baseLines.length, 2);

  // 1. Tampered field without updating entrySha256
  const tamperedPath = join(dir, 'tampered.jsonl');
  const obj0 = JSON.parse(baseLines[0]);
  obj0.payload.verified = false;
  writeFileSync(tamperedPath, `${JSON.stringify(obj0)}\n${baseLines[1]}\n`, 'utf8');
  const tamperedRes = verifyTrajectoryLog(tamperedPath);
  assert.equal(tamperedRes.valid, false);
  assert.ok(tamperedRes.errors.some((e) => e.includes('entrySha256 mismatch')));

  // New collector refuses to append onto a corrupted existing log
  const resumeCorrupt = new TrajectoryCollector(tamperedPath, { trainingConsent: true });
  const blockedAppend = resumeCorrupt.recordStep(sampleStep());
  assert.equal(blockedAppend.recorded, false);
  assert.equal(blockedAppend.reason, 'existing-log-corrupt');

  // 2. Broken hash chain (re-hashed line 1, leaving line 2 pointing at old hash)
  const brokenChainPath = join(dir, 'broken-chain.jsonl');
  const rehashed0 = rehashRecord(obj0);
  writeFileSync(brokenChainPath, `${JSON.stringify(rehashed0)}\n${baseLines[1]}\n`, 'utf8');
  const brokenRes = verifyTrajectoryLog(brokenChainPath);
  assert.equal(brokenRes.valid, false);
  assert.ok(brokenRes.errors.some((e) => e.includes('broken hash chain')));

  // 3. Forged valid hash chain with consentVerified = false
  const noConsentPath = join(dir, 'no-consent.jsonl');
  const forgedNoConsent = JSON.parse(baseLines[0]);
  forgedNoConsent.consentVerified = false;
  writeFileSync(noConsentPath, `${JSON.stringify(rehashRecord(forgedNoConsent))}\n`, 'utf8');
  const noConsentRes = verifyTrajectoryLog(noConsentPath);
  assert.equal(noConsentRes.valid, false);
  assert.ok(noConsentRes.errors.some((e) => e.includes('consentVerified')));

  // 4. Forged valid hash chain with leaked confidential string & secret field
  const leakedPath = join(dir, 'leaked.jsonl');
  const forgedLeak = JSON.parse(baseLines[0]);
  forgedLeak.payload.request = 'CONFIDENTIAL: client rough cut';
  forgedLeak.payload.beforeScene.apiKey = ['dummy', 'leaked', '0000'].join('-');
  forgedLeak.payload.beforeScene.controls.push({ id: 'priv', confidential: true });
  writeFileSync(leakedPath, `${JSON.stringify(rehashRecord(forgedLeak))}\n`, 'utf8');
  const leakedRes = verifyTrajectoryLog(leakedPath);
  assert.equal(leakedRes.valid, false);
  assert.ok(
    leakedRes.errors.filter((e) => e.includes('leaked sensitive marker')).length >= 3,
    `Expected >= 3 leaked marker errors, got: ${JSON.stringify(leakedRes.errors)}`,
  );

  // 5. Symlink path is rejected
  const linkPath = join(dir, 'link.jsonl');
  symlinkSync(basePath, linkPath);
  const linkRes = verifyTrajectoryLog(linkPath);
  assert.equal(linkRes.valid, false);
  assert.ok(linkRes.errors.some((e) => e.includes('symlink')));
});

// ---- Wave 16 security hardening regressions (Track AK, 14 Dec 2026) ----

test('H10: secure/protected flags and secure roles fail closed without writing in steps and preference pairs', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'secure-refused.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  // Text typed into a secure target (role: 'secure', protected: true)
  const stepSecureTarget = collector.recordStep(
    sampleStep({
      action: { verb: 'type', target: { role: 'secure', label: '', protected: true }, text: 'typed-val' },
    }),
  );
  assert.deepEqual(stepSecureTarget, { recorded: false, reason: 'secure-input-prohibited' });

  // Object with secure: true
  const stepSecureFlag = collector.recordStep(
    sampleStep({
      beforeScene: { ...sampleStep().beforeScene, secure: true },
    }),
  );
  assert.deepEqual(stepSecureFlag, { recorded: false, reason: 'secure-input-prohibited' });

  // AXSecureTextField role inside controls
  const stepAxRole = collector.recordStep(
    sampleStep({
      beforeScene: {
        ...sampleStep().beforeScene,
        controls: [{ id: 'pw-1', role: 'AXSecureTextField', label: '', protected: false }],
      },
    }),
  );
  assert.deepEqual(stepAxRole, { recorded: false, reason: 'secure-input-prohibited' });

  // Preference pair containing protected: true or password role
  const pairProtected = collector.recordPreferencePair(
    samplePair({
      beforeState: { split: 180, target: { role: 'password-input', label: 'Login' } },
    }),
  );
  assert.deepEqual(pairProtected, { recorded: false, reason: 'secure-input-prohibited' });

  const pairProtectedFlag = collector.recordPreferencePair(
    samplePair({
      beforeState: { split: 180, target: { protected: true } },
    }),
  );
  assert.deepEqual(pairProtectedFlag, { recorded: false, reason: 'secure-input-prohibited' });

  assert.equal(existsSync(logPath), false, 'Secure input refusals must never create log file');
});

test('M5: case-insensitive markers, non-boolean markers, object keys, and expanded secret patterns', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'm5.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  // Dynamic dummy tokens (zero literal secret strings for gitleaks cleanliness)
  const dummyStripeLive = ['sk', 'live', '000000000000test'].join('_');
  const dummyStripeTest = ['sk', 'test', '000000000000test'].join('_');
  const dummySlackBot = ['xoxb', '000000', '000000', 'dummytest'].join('-');
  const dummySlackUser = ['xoxp', '000000', '000000', 'dummytest'].join('-');
  const dummyGhPat = ['github', 'pat', '0000000000000000test'].join('_');
  const dummyGhp = ['ghp', '0000000000000000test'].join('_');
  const dummyJwt = [['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''), 'eyJzdWIiOiJ0ZXN0In0', 'dummysig'].join('.');
  const dummyResend = ['re', '000000000000test'].join('_');
  const dummyAws = ['AKIA', '000000000000TEST'].join('');
  const dummyPem = ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ');

  // Non-boolean PII/confidential markers fail closed instead of being silently stripped.
  assert.deepEqual(
    collector.recordStep(sampleStep({ beforeScene: { ...sampleStep().beforeScene, containsPersonalData: 'true' } })),
    { recorded: false, reason: 'personal-data-prohibited' },
  );
  assert.deepEqual(
    collector.recordStep(sampleStep({ beforeScene: { ...sampleStep().beforeScene, ContainsPersonalData: 1 } })),
    { recorded: false, reason: 'personal-data-prohibited' },
  );
  assert.deepEqual(
    collector.recordStep(sampleStep({ beforeScene: { ...sampleStep().beforeScene, confidential: 'true' } })),
    { recorded: false, reason: 'confidential-data-prohibited' },
  );
  assert.deepEqual(
    collector.recordStep(sampleStep({ beforeScene: { ...sampleStep().beforeScene, isConfidential: 1 } })),
    { recorded: false, reason: 'confidential-data-prohibited' },
  );

  // Case-insensitive Confidential / isConfidential in preference pairs refused.
  assert.equal(
    collector.recordPreferencePair(samplePair({ beforeState: { split: 180, Confidential: true } })).recorded,
    false,
  );
  assert.equal(
    collector.recordPreferencePair(samplePair({ beforeState: { split: 180, isConfidential: true } })).recorded,
    false,
  );

  // Expanded keys & object-key scanning in preference pairs refused.
  for (const extra of [
    { otp: '123456' },
    { pin: '4321' },
    { pwd: 'val' },
    { passcode: '9999' },
    { sessionId: 'sess-0000' },
    { [dummyAws]: 1 },
  ]) {
    const res = collector.recordPreferencePair(samplePair({ beforeState: { split: 180, ...extra } }));
    assert.equal(res.recorded, false, `Expected refusal for key ${Object.keys(extra).join(',')}`);
    assert.equal(res.reason, 'confidential-data-prohibited');
  }

  // Expanded value patterns in preference pairs refused.
  for (const tok of [
    dummyStripeLive,
    dummyStripeTest,
    dummySlackBot,
    dummySlackUser,
    dummyGhPat,
    dummyGhp,
    dummyJwt,
    dummyResend,
    dummyAws,
    dummyPem,
  ]) {
    const res = collector.recordPreferencePair(samplePair({ rationale: `Check ${tok} here` }));
    assert.equal(res.recorded, false, 'Expected refusal for sensitive token in rationale');
    assert.equal(res.reason, 'confidential-data-prohibited');
  }

  // recordStep redacts expanded keys/values/object-keys AND preserves cryptographic scenePin/statePin.
  const pinHex = 'a'.repeat(64);
  const stepRes = collector.recordStep(
    sampleStep({
      request: `Trim +6f ${dummyStripeLive} ${dummySlackBot} ${dummyGhPat} ${dummyResend}`,
      beforeScene: {
        scenePin: pinHex,
        split: 180,
        otp: '123456',
        pin: '9999',
        pwd: 'pw',
        passcode: '0000',
        sessionId: 'sid-1',
        [dummyAws]: 1,
        nestedConf: { Confidential: true, hidden: 'drop-me' },
        nestedIsConf: { isConfidential: true, hidden: 'drop-me-2' },
      },
      afterScene: { statePin: pinHex, split: 186 },
    }),
  );
  assert.equal(stepRes.recorded, true, JSON.stringify(stepRes));
  const raw = readFileSync(logPath, 'utf8');
  for (const forbidden of [
    dummyStripeLive,
    dummySlackBot,
    dummyGhPat,
    dummyResend,
    dummyAws,
    '123456',
    'drop-me',
    'sid-1',
    '"otp"',
    '"pin"',
    '"pwd"',
    '"passcode"',
    '"sessionId"',
  ]) {
    assert.equal(raw.includes(forbidden), false, `Leaked forbidden token/key: ${forbidden}`);
  }
  const entry = JSON.parse(raw.trim());
  assert.equal(entry.payload.beforeScene.scenePin, pinHex, 'scenePin must be preserved');
  assert.equal(entry.payload.afterScene.statePin, pinHex, 'statePin must be preserved');
  assert.equal(verifyTrajectoryLog(logPath).valid, true);
});

test('M6: secret in taskId is refused before writing so existing log stays valid', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'm6.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  // Write one clean entry first.
  assert.equal(collector.recordStep(sampleStep()).recorded, true);

  // Attempt to write a step whose taskId carries a secret token -> refused BEFORE disk write.
  const dummyKey = ['sk', '00000000test'].join('-');
  const bad = collector.recordStep(sampleStep({ taskId: `api_key=${dummyKey}` }));
  assert.equal(bad.recorded, false);
  assert.equal(bad.reason, 'sensitive-data-detected');

  // Existing log must still verify cleanly with only 1 entry and accept subsequent clean writes.
  const verified = verifyTrajectoryLog(logPath);
  assert.equal(verified.valid, true, JSON.stringify(verified.errors));
  assert.equal(verified.entries, 1);
  assert.equal(collector.recordStep(sampleStep({ taskId: 'cutroom-trim-02' })).recorded, true);
  assert.equal(verifyTrajectoryLog(logPath).entries, 2);
});

test('L5 & L6: preference-pair getter TOCTOU defeated and hard links refused', (t) => {
  const dir = makeTempDir(t);
  const logPath = join(dir, 'l5-l6.jsonl');
  const collector = new TrajectoryCollector(logPath, { trainingConsent: true });

  // L5: getter returns clean value on 1st read and secret on 2nd read.
  let reads = 0;
  const dummyKey = ['sk', 'live', '000000000000toctou'].join('_');
  const toctouPair = {
    ...samplePair(),
    get rationale() {
      reads += 1;
      return reads === 1 ? 'Clean rationale on first read.' : `Leaked ${dummyKey}`;
    },
  };
  const res = collector.recordPreferencePair(toctouPair);
  assert.equal(reads, 1, 'recordPreferencePair must snapshot getter input exactly once');
  assert.equal(res.recorded, true);
  const raw = readFileSync(logPath, 'utf8');
  assert.equal(raw.includes(dummyKey), false, 'Second getter value must never reach disk');
  assert.equal(verifyTrajectoryLog(logPath).valid, true);

  // L6: hard link (nlink > 1) must be refused by verifier and collector.
  const hardLinkPath = join(dir, 'hardlink.jsonl');
  linkSync(logPath, hardLinkPath);
  const verifyHard = verifyTrajectoryLog(hardLinkPath);
  assert.equal(verifyHard.valid, false);
  assert.ok(verifyHard.errors.some((e) => e.includes('hard link')));

  const hardCollector = new TrajectoryCollector(hardLinkPath, { trainingConsent: true });
  const appendHard = hardCollector.recordStep(sampleStep());
  assert.equal(appendHard.recorded, false);
  assert.equal(appendHard.reason, 'invalid-log-target');
});
