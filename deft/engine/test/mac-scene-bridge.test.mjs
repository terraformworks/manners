// Track Z (Wave 13), 14 Dec 2026. Unit & cross-module integration tests for
// mac/scene-bridge.mjs (plus optional live binary exam gated by CU_MAC_SCENE_BIN).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalJson,
  captureMacScene,
  parseAndVerifyMacScene,
} from '../mac/scene-bridge.mjs';
import { resolveControl } from '../layout.mjs';
import { compileSkillFromDemo, replaySkillStep } from '../skill-compiler.mjs';

const NOW = 1_900_000_000;

function signScene(body) {
  const withoutHash = { ...body };
  delete withoutHash.sha256;
  const sha256 = createHash('sha256').update(canonicalJson(withoutHash), 'utf8').digest('hex');
  return `${canonicalJson({ ...withoutHash, sha256 })}\n`;
}

function makeControl(overrides = {}) {
  return {
    id: 'ax_0123456789abcdef',
    role: 'button',
    label: 'Save',
    rect: [600, 540, 80, 24],
    surface: 'macos:com.example.demo:4242',
    visible: true,
    enabled: true,
    protected: false,
    ...overrides,
  };
}

function makeLiveBody(overrides = {}) {
  const surface = overrides.surface ?? 'macos:com.example.demo:4242';
  const controls = overrides.controls ?? [
    makeControl({ id: 'ax_1111111111111111', role: 'button', label: 'Save', rect: [600, 540, 80, 24], surface }),
    makeControl({ id: 'ax_2222222222222222', role: 'button', label: 'Cancel', rect: [480, 540, 80, 24], surface }),
    makeControl({
      id: 'ax_3333333333333333',
      role: 'secure',
      label: '',
      rect: [20, 60, 200, 24],
      surface,
      visible: true,
      enabled: false,
      protected: true,
    }),
  ];
  return {
    version: 1,
    generation: 1,
    frame: 1,
    surface,
    app: 'com.example.demo',
    pid: 4242,
    trusted: true,
    secureInput: false,
    controlCount: controls.length,
    truncated: false,
    controls,
    ...overrides,
  };
}

function makeSelfTestBody(overrides = {}) {
  const surface = 'macos:self-test:0';
  const controls = overrides.controls ?? [
    makeControl({ id: 'ax_aaaa000000000001', role: 'button', label: 'Save exe.txt now', rect: [600, 540, 80, 24], surface }),
    makeControl({
      id: 'ax_aaaa000000000002',
      role: 'secure',
      label: '',
      rect: [20, 60, 200, 24],
      surface,
      visible: true,
      enabled: false,
      protected: true,
    }),
  ];
  return {
    version: 1,
    generation: 1,
    frame: 1,
    surface,
    app: 'self-test',
    pid: 0,
    trusted: false,
    secureInput: false,
    controlCount: controls.length,
    truncated: false,
    controls,
    selfTest: true,
    checks: {
      noValueReads: true,
      noSecureLabelReads: true,
      noLeakedSecrets: true,
      noUnsafeScalars: true,
    },
    ...overrides,
  };
}

test('canonicalJson produces compact code-point-sorted UTF-8 JSON', () => {
  const encoded = canonicalJson({ b: 2, a: 'café', nested: { z: true, m: [1, -0, null] } });
  assert.equal(encoded, '{"a":"café","b":2,"nested":{"m":[1,0,null],"z":true}}');
  // Astral code point (U+1F600) sorts AFTER BMP U+FF00 by scalar value (unlike UTF-16 code units).
  const astral = canonicalJson({ '\u{1F600}': 1, '\uFF00': 2 });
  assert.equal(astral, '{"\uFF00":2,"\u{1F600}":1}');
});

test('valid live scene and valid self-test scene verify SHA-256 and project cleanly', () => {
  const liveRaw = signScene(makeLiveBody());
  const liveRes = parseAndVerifyMacScene(liveRaw);

  assert.equal(liveRes.ok, true);
  assert.equal(Object.isFrozen(liveRes), true);
  assert.equal(Object.isFrozen(liveRes.scene), true);
  assert.equal(Object.isFrozen(liveRes.scene.controls), true);
  assert.deepEqual(liveRes.stats, {
    controlCount: 3,
    secureCount: 1,
    actionableCount: 2,
    truncated: false,
    sha256: liveRes.raw.sha256,
    app: 'com.example.demo',
    pid: 4242,
    selfTest: false,
  });
  assert.equal(liveRes.scene.surface, 'macos:com.example.demo:4242');
  assert.equal(liveRes.scene.controls.length, 3);
  assert.equal(
    resolveControl(liveRes.scene, {
      generation: 1,
      frame: 1,
      surface: liveRes.scene.surface,
      role: 'button',
      label: 'Save',
    }),
    'ax_1111111111111111',
  );

  // Self-test passes only with explicit allowSelfTest: true
  const stRaw = signScene(makeSelfTestBody());
  const stRes = parseAndVerifyMacScene(stRaw, { allowSelfTest: true });
  assert.equal(stRes.ok, true);
  assert.equal(stRes.stats.controlCount, 2);
  assert.equal(stRes.stats.secureCount, 1);
  assert.equal(stRes.stats.actionableCount, 1);
});

test('tampered payload, duplicate keys, and malformed inputs fail closed', () => {
  const validRaw = signScene(makeLiveBody());

  // Tampered byte without updating sha256
  const tampered = validRaw.replace('"Save"', '"Sane"');
  const tamperRes = parseAndVerifyMacScene(tampered);
  assert.equal(tamperRes.ok, false);
  assert.equal(tamperRes.reason, 'sha256-mismatch');

  // Duplicate JSON key (literal)
  const dupRaw = '{"version":1,"version":1}';
  const dupRes = parseAndVerifyMacScene(dupRaw);
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.reason, 'duplicate-key');

  // Duplicate JSON key (unicode-escaped duplicate)
  const dupUnicode = '{"a":1,"\\u0061":2}';
  const dupUnicodeRes = parseAndVerifyMacScene(dupUnicode);
  assert.equal(dupUnicodeRes.ok, false);
  assert.equal(dupUnicodeRes.reason, 'duplicate-key');

  // Empty, whitespace-only, non-string, and oversized (> 2 MiB) inputs
  assert.equal(parseAndVerifyMacScene('').reason, 'invalid-input');
  assert.equal(parseAndVerifyMacScene('   \n\t ').reason, 'invalid-input');
  assert.equal(parseAndVerifyMacScene(null).reason, 'invalid-input');
  assert.equal(parseAndVerifyMacScene('x'.repeat(2 * 1024 * 1024 + 1)).reason, 'oversized-input');
});

test('security invariants refuse secureInput, untrusted live, disallowed/failed selfTest, secure leaks, and unsafe chars', () => {
  // secureInput: true
  const secInput = parseAndVerifyMacScene(signScene(makeLiveBody({ secureInput: true })));
  assert.equal(secInput.ok, false);
  assert.equal(secInput.reason, 'secure-input-active');

  // trusted: false without selfTest
  const untrusted = parseAndVerifyMacScene(signScene(makeLiveBody({ trusted: false })));
  assert.equal(untrusted.ok, false);
  assert.equal(untrusted.reason, 'ax-untrusted');

  // selfTest: true without allowSelfTest
  const stDisallowed = parseAndVerifyMacScene(signScene(makeSelfTestBody()));
  assert.equal(stDisallowed.ok, false);
  assert.equal(stDisallowed.reason, 'selftest-disallowed');

  // selfTest: true with failing check
  const stFailed = parseAndVerifyMacScene(
    signScene(makeSelfTestBody({ checks: { noValueReads: true, noLeakedSecrets: false } })),
    { allowSelfTest: true },
  );
  assert.equal(stFailed.ok, false);
  assert.equal(stFailed.reason, 'selftest-failed');

  // role: 'secure' with leaked label
  const leakedLabelBody = makeLiveBody({
    controls: [
      makeControl({
        id: 'ax_4444444444444444',
        role: 'secure',
        label: 'Password',
        enabled: false,
        protected: true,
      }),
    ],
  });
  const leakedLabel = parseAndVerifyMacScene(signScene(leakedLabelBody));
  assert.equal(leakedLabel.ok, false);
  assert.equal(leakedLabel.reason, 'secure-control-violation');

  // role: 'secure' with enabled: true
  const enabledSecureBody = makeLiveBody({
    controls: [
      makeControl({
        id: 'ax_5555555555555555',
        role: 'secure',
        label: '',
        enabled: true,
        protected: true,
      }),
    ],
  });
  const enabledSecure = parseAndVerifyMacScene(signScene(enabledSecureBody));
  assert.equal(enabledSecure.ok, false);
  assert.equal(enabledSecure.reason, 'secure-control-violation');

  // Bidi override in label -> unsafe-characters
  const bidiLabelBody = makeLiveBody({
    controls: [makeControl({ id: 'ax_6666666666666666', label: 'Save\u202Eexe' })],
  });
  const bidiLabel = parseAndVerifyMacScene(signScene(bidiLabelBody));
  assert.equal(bidiLabel.ok, false);
  assert.equal(bidiLabel.reason, 'unsafe-characters');

  // Control char in surface -> unsafe-characters
  const ctrlSurfaceBody = makeLiveBody({ surface: 'macos:bad\u0007app:1', controls: [] });
  const ctrlSurface = parseAndVerifyMacScene(signScene(ctrlSurfaceBody));
  assert.equal(ctrlSurface.ok, false);
  assert.equal(ctrlSurface.reason, 'unsafe-characters');

  // Line separator U+2028 in label -> unsafe-characters
  const sepBody = makeLiveBody({
    controls: [makeControl({ id: 'ax_7777777777777777', label: 'Line\u2028Break' })],
  });
  const sepRes = parseAndVerifyMacScene(signScene(sepBody));
  assert.equal(sepRes.ok, false);
  assert.equal(sepRes.reason, 'unsafe-characters');
});

test('captureMacScene rejects missing binary, symlinks, and unsafe args before spawning', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-mac-bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const missing = await captureMacScene({ binaryPath: join(dir, 'does-not-exist') });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'invalid-binary');

  const realFile = join(dir, 'fake-bin');
  writeFileSync(realFile, '#!/bin/sh\nexit 0\n', 'utf8');
  const linkFile = join(dir, 'link-bin');
  symlinkSync(realFile, linkFile);

  const sym = await captureMacScene({ binaryPath: linkFile });
  assert.equal(sym.ok, false);
  assert.equal(sym.reason, 'invalid-binary');

  const badArgs = await captureMacScene({ binaryPath: realFile, args: ['--surface', 'bad\u202Ex'] });
  assert.equal(badArgs.ok, false);
  assert.equal(badArgs.reason, 'usage-error');
});

test('cross-module integration: projected Mac scene works in skill-compiler and abstains on protected controls', () => {
  const verified1 = parseAndVerifyMacScene(signScene(makeLiveBody()));
  assert.equal(verified1.ok, true);

  // Attempting to compile a demo targeting the role:'secure' password control fails closed.
  const refusedSecureSkill = compileSkillFromDemo({
    name: 'Refused Secure Field Click',
    demoSteps: [
      {
        scene: verified1.scene,
        chosenControlId: 'ax_3333333333333333',
        expectedEffect: 'Should never compile on protected secure control',
      },
    ],
    verifiedExamples: [
      { scene: verified1.scene, stepIndex: 0, expectedTargetId: 'ax_3333333333333333', now: NOW },
    ],
  });
  assert.equal(refusedSecureSkill, null);

  // Compiling a skill on the normal "Save" button succeeds and replays cleanly.
  const saveSkill = compileSkillFromDemo({
    name: 'Mac Save Action',
    demoSteps: [
      {
        scene: verified1.scene,
        chosenControlId: 'ax_1111111111111111',
        expectedEffect: 'Clicks the Save button on the macOS window',
      },
    ],
    verifiedExamples: [
      { scene: verified1.scene, stepIndex: 0, expectedTargetId: 'ax_1111111111111111', now: NOW },
    ],
  });
  assert.ok(saveSkill !== null);

  const replayOk = replaySkillStep(saveSkill, 0, verified1.scene, {}, { now: NOW });
  assert.equal(replayOk.status, 'ready');
  assert.equal(replayOk.targetId, 'ax_1111111111111111');

  // If the target becomes protected in a subsequent Mac scene, replay abstains with target-protected.
  const protectedBody = makeLiveBody({
    frame: 2,
    controls: [
      makeControl({
        id: 'ax_9999999999999999',
        role: 'button',
        label: 'Save',
        rect: [600, 540, 80, 24],
        visible: true,
        enabled: true,
        protected: true,
      }),
      makeControl({
        id: 'ax_3333333333333333',
        role: 'secure',
        label: '',
        rect: [20, 60, 200, 24],
        visible: true,
        enabled: false,
        protected: true,
      }),
    ],
  });
  const verifiedProtected = parseAndVerifyMacScene(signScene(protectedBody));
  assert.equal(verifiedProtected.ok, true);

  const replayProtected = replaySkillStep(saveSkill, 0, verifiedProtected.scene, {}, { now: NOW });
  assert.equal(replayProtected.status, 'abstain');
  assert.equal(replayProtected.reason, 'target-protected');
});

test(
  'optional live compiled cu-scene binary verification (CU_MAC_SCENE_BIN)',
  { skip: !process.env.CU_MAC_SCENE_BIN },
  async () => {
    const binaryPath = process.env.CU_MAC_SCENE_BIN;

    const selfTestOk = await captureMacScene({
      binaryPath,
      args: ['--self-test'],
      allowSelfTest: true,
    });
    assert.equal(selfTestOk.ok, true, `Expected --self-test ok, got ${JSON.stringify(selfTestOk)}`);
    assert.equal(selfTestOk.stats.controlCount, 19);
    assert.equal(selfTestOk.stats.secureCount, 8);

    const selfTestRefused = await captureMacScene({
      binaryPath,
      args: ['--self-test'],
      allowSelfTest: false,
    });
    assert.equal(selfTestRefused.ok, false);
    assert.equal(selfTestRefused.reason, 'selftest-disallowed');

    const liveAttempt = await captureMacScene({
      binaryPath,
      args: [],
      allowSelfTest: false,
    });
    if (!liveAttempt.ok) {
      assert.ok(
        (liveAttempt.reason === 'ax-untrusted' && liveAttempt.exitCode === 3) ||
          (liveAttempt.reason === 'no-target' && liveAttempt.exitCode === 5) ||
          (liveAttempt.reason === 'secure-input-active' && liveAttempt.exitCode === 4) ||
          liveAttempt.reason === 'truncated',
        `Unexpected live capture failure: ${JSON.stringify(liveAttempt)}`,
      );
    }
  },
);

// ---- Wave 16 security regressions (cross-provider audit, 14 Dec 2026) ----

test('H7: truncated scenes are refused unless the caller opts in explicitly', () => {
  const raw = signScene(makeLiveBody({ truncated: true }));
  const refused = parseAndVerifyMacScene(raw);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'truncated');
  assert.equal(refused.scene, undefined, 'no action scene is projected');
  const opted = parseAndVerifyMacScene(raw, { allowTruncated: true });
  assert.equal(opted.ok, true);
  assert.equal(opted.stats.truncated, true);
  assert.equal(opted.meta.truncated, true);
  // Schema errors still win over truncation.
  const broken = signScene(makeLiveBody({ truncated: true, controlCount: 99 }));
  assert.equal(parseAndVerifyMacScene(broken).reason, 'invalid-schema');
});

test('L7: identity is reported in stats and meta while the scene keeps the layout.mjs shape', () => {
  const live = parseAndVerifyMacScene(signScene(makeLiveBody()));
  assert.deepEqual(Object.keys(live.scene).sort(), ['controls', 'frame', 'generation', 'surface']);
  assert.deepEqual({ ...live.meta }, { app: 'com.example.demo', pid: 4242, selfTest: false, trusted: true, truncated: false,
    sha256: live.raw.sha256 });
  const st = parseAndVerifyMacScene(signScene(makeSelfTestBody()), { allowSelfTest: true });
  assert.deepEqual([st.stats.app, st.stats.pid, st.stats.selfTest, st.meta.selfTest], ['self-test', 0, true, true]);
});

test('M8: captureMacScene pins the binary, refuses relabels and runs with a minimal environment', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-mac-bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Exit 3 (ax-untrusted) only when PATH is minimal and no caller variable leaked through.
  const probe = join(dir, 'probe-bin');
  writeFileSync(probe, '#!/bin/sh\n[ "$PATH" = "/usr/bin:/bin" ] && [ -z "$CU_LEAK_PROBE" ] && exit 3\nexit 9\n');
  chmodSync(probe, 0o755);
  const digest = createHash('sha256').update(readFileSync(probe)).digest('hex');

  process.env.CU_LEAK_PROBE = 'leaked';
  t.after(() => { delete process.env.CU_LEAK_PROBE; });
  const clean = await captureMacScene({ binaryPath: probe, expectedSha256: digest });
  assert.equal(clean.reason, 'ax-untrusted', `environment was not sanitized: ${JSON.stringify(clean)}`);
  assert.equal(clean.exitCode, 3);

  const mismatch = await captureMacScene({ binaryPath: probe, expectedSha256: '0'.repeat(64) });
  assert.deepEqual([mismatch.ok, mismatch.reason], [false, 'binary-hash-mismatch']);
  const badPin = await captureMacScene({ binaryPath: probe, expectedSha256: 'ABC' });
  assert.equal(badPin.reason, 'usage-error');

  for (const args of [['--surface', 'macos:forged:1'], ['--surface=macos:forged:1']]) {
    const relabel = await captureMacScene({ binaryPath: probe, args });
    assert.deepEqual([relabel.ok, relabel.reason], [false, 'usage-error'], JSON.stringify(args));
  }

  for (const mode of [0o775, 0o757]) {
    chmodSync(probe, mode);
    const writable = await captureMacScene({ binaryPath: probe });
    assert.deepEqual([writable.ok, writable.reason], [false, 'unsafe-binary'], mode.toString(8));
  }
});
