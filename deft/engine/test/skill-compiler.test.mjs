import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  compileSkillFromDemo,
  probeSkillAmbiguity,
  proposeAndVerifyRepair,
  replaySkillStep,
} from '../skill-compiler.mjs';

function makeControl(overrides) {
  return {
    id: 'c-default',
    role: 'button',
    label: 'Action',
    rect: [100, 100, 120, 40],
    surface: 'cutroom',
    visible: true,
    enabled: true,
    protected: false,
    ...overrides,
  };
}

function makeDemoScene(overrides = {}) {
  return {
    generation: 1,
    frame: 10,
    surface: 'cutroom',
    controls: [
      makeControl({ id: 'ephemeral-preview-918', label: 'Preview +6 frames', rect: [200, 120, 150, 40] }),
      makeControl({ id: 'ephemeral-apply-442', label: 'Apply Cut', rect: [370, 120, 120, 40] }),
      makeControl({ id: 'ephemeral-other-110', label: 'Preview -6 frames', rect: [30, 120, 150, 40] }),
      makeControl({ id: 'ephemeral-secret-999', label: 'Delete Account', rect: [520, 120, 140, 40], protected: true }),
    ],
    ...overrides,
  };
}

function assertDeepFrozen(value, path = 'root') {
  if (value === null || typeof value !== 'object') return;
  assert.ok(Object.isFrozen(value), `expected ${path} to be frozen`);
  for (const key of Object.keys(value)) {
    assertDeepFrozen(value[key], `${path}.${key}`);
  }
}

function buildValidTwoStepSkill(expiresAt = 2_000_000_000) {
  const s1 = makeDemoScene({ frame: 10 });
  const s2 = makeDemoScene({ frame: 11 });
  return compileSkillFromDemo({
    name: 'Cutroom Roll Trim',
    expiresAt,
    demoSteps: [
      {
        scene: s1,
        chosenControlId: 'ephemeral-preview-918',
        expectedEffect: 'Show 6-frame preview highlight',
        paramBindings: { delta: '+6' },
      },
      {
        scene: s2,
        chosenControlId: 'ephemeral-apply-442',
        expectedEffect: 'Commit previewed trim to practice copy',
      },
    ],
    verifiedExamples: [
      {
        scene: s1,
        stepIndex: 0,
        params: { delta: '+6' },
        expectedTargetId: 'ephemeral-preview-918',
        now: 1_900_000_000,
      },
      {
        scene: s2,
        stepIndex: 1,
        expectedTargetId: 'ephemeral-apply-442',
        now: 1_900_000_000,
      },
    ],
  });
}

test('compileSkillFromDemo produces a frozen, JSON-serializable, ID-free semantic skill', () => {
  const skill = buildValidTwoStepSkill();
  assert.ok(skill);
  assert.equal(skill.version, 1);
  assert.equal(skill.name, 'Cutroom Roll Trim');
  assert.equal(skill.surface, 'cutroom');
  assert.equal(skill.verifiedCount, 2);
  assert.equal(skill.expiresAt, 2_000_000_000);
  assert.match(skill.id, /^skill-cutroom-roll-trim-[0-9a-f]{12}$/);
  assert.match(skill.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(skill.steps, [
    {
      role: 'button',
      labelPattern: 'Preview {{delta}} frames',
      paramKey: 'delta',
      expectedEffect: 'Show 6-frame preview highlight',
    },
    {
      role: 'button',
      labelPattern: 'Apply Cut',
      expectedEffect: 'Commit previewed trim to practice copy',
    },
  ]);

  // Ephemeral demo control IDs must never leak into the compiled skill.
  const serialized = JSON.stringify(skill);
  assert.doesNotMatch(serialized, /ephemeral-preview-918|ephemeral-apply-442/);
  assert.deepEqual(JSON.parse(serialized), skill);
  assertDeepFrozen(skill);
});

test('compileSkillFromDemo rejects protected, confidential, occluded, ambiguous, and unverified demos', () => {
  const s1 = makeDemoScene();

  // Touches protected control
  assert.equal(
    compileSkillFromDemo({
      name: 'Unsafe Protected Demo',
      demoSteps: [{ scene: s1, chosenControlId: 'ephemeral-secret-999', expectedEffect: 'Delete account' }],
      verifiedExamples: [{ id: 'ex-1', verified: true }],
    }),
    null,
  );

  // Touches confidential control
  const confScene = makeDemoScene({
    controls: [makeControl({ id: 'c1', label: 'Export Keys', confidential: true })],
  });
  assert.equal(
    compileSkillFromDemo({
      name: 'Confidential Demo',
      demoSteps: [{ scene: confScene, chosenControlId: 'c1', expectedEffect: 'Export' }],
      verifiedExamples: [{ id: 'ex-1', verified: true }],
    }),
    null,
  );

  // Ambiguous duplicate semantic label on demo scene
  const ambigScene = makeDemoScene({
    controls: [
      makeControl({ id: 'a1', label: 'Apply Cut', rect: [10, 10, 100, 40] }),
      makeControl({ id: 'a2', label: 'apply cut', rect: [140, 10, 100, 40] }),
    ],
  });
  assert.equal(
    compileSkillFromDemo({
      name: 'Ambiguous Demo',
      demoSteps: [{ scene: ambigScene, chosenControlId: 'a1', expectedEffect: 'Apply' }],
      verifiedExamples: [{ id: 'ex-1', verified: true }],
    }),
    null,
  );

  // Center-occluded demo control
  const occScene = makeDemoScene({
    controls: [
      makeControl({ id: 'a1', label: 'Apply Cut', rect: [100, 100, 100, 40] }),
      makeControl({ id: 'modal', label: 'Dialog', rect: [120, 90, 80, 60] }),
    ],
  });
  assert.equal(
    compileSkillFromDemo({
      name: 'Occluded Demo',
      demoSteps: [{ scene: occScene, chosenControlId: 'a1', expectedEffect: 'Apply' }],
      verifiedExamples: [{ id: 'ex-1', verified: true }],
    }),
    null,
  );

  // Missing verifiedExamples or >8 steps
  assert.equal(
    compileSkillFromDemo({
      name: 'No Examples',
      demoSteps: [{ scene: s1, chosenControlId: 'ephemeral-apply-442', expectedEffect: 'Apply' }],
      verifiedExamples: [],
    }),
    null,
  );
  assert.equal(
    compileSkillFromDemo({
      name: 'Too Many Steps',
      demoSteps: Array.from({ length: 9 }, () => ({
        scene: s1,
        chosenControlId: 'ephemeral-apply-442',
        expectedEffect: 'Apply',
      })),
      verifiedExamples: [{ id: 'ex-1', verified: true }],
    }),
    null,
  );
});

test('replaySkillStep replays across reordered layouts & params and abstains fail-closed on hazards', () => {
  const skill = buildValidTwoStepSkill(2_000_000_000);

  // Reordered controls, moved rects, brand-new control IDs, parameterized delta '-6'
  const movedScene = {
    generation: 7,
    frame: 42,
    surface: 'cutroom',
    controls: [
      makeControl({ id: 'new-apply-id', label: 'Apply Cut', rect: [20, 400, 120, 40] }),
      makeControl({ id: 'new-minus-id', label: 'Preview -6 frames', rect: [600, 400, 150, 40] }),
      makeControl({ id: 'new-plus-id', label: 'Preview +6 frames', rect: [780, 400, 150, 40] }),
    ],
  };

  const step0 = replaySkillStep(skill, 0, movedScene, { delta: '-6' }, { now: 1_900_000_000 });
  assert.equal(step0.status, 'ready');
  assert.equal(step0.targetId, 'new-minus-id');
  assert.deepEqual(step0.boundTo, { generation: 7, frame: 42, surface: 'cutroom', targetId: 'new-minus-id' });
  assert.equal(step0.skillSha256, skill.sha256);
  assertDeepFrozen(step0);

  const step1 = replaySkillStep(skill, 1, movedScene, {}, { now: 1_900_000_000 });
  assert.equal(step1.status, 'ready');
  assert.equal(step1.targetId, 'new-apply-id');

  // Expiry
  const expired = replaySkillStep(skill, 1, movedScene, {}, { now: 2_000_000_000 });
  assert.deepEqual(expired, { status: 'abstain', reason: 'expired' });

  // Surface mismatch
  const wrongSurface = replaySkillStep(skill, 1, { ...movedScene, surface: 'settings' }, {}, { now: 1_900_000_000 });
  assert.deepEqual(wrongSurface, { status: 'abstain', reason: 'surface-mismatch' });

  // Target occluded
  const occScene = {
    ...movedScene,
    controls: [
      ...movedScene.controls,
      makeControl({ id: 'banner', label: 'Overlay', rect: [40, 390, 90, 60] }),
    ],
  };
  assert.deepEqual(replaySkillStep(skill, 1, occScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'target-occluded',
  });

  // Target protected
  const protScene = {
    ...movedScene,
    controls: movedScene.controls.map((c) => (c.id === 'new-apply-id' ? { ...c, protected: true } : c)),
  };
  assert.deepEqual(replaySkillStep(skill, 1, protScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'target-protected',
  });

  // Target ambiguous
  const ambigScene = {
    ...movedScene,
    controls: [
      ...movedScene.controls,
      makeControl({ id: 'dup-apply', label: 'Apply Cut', rect: [200, 400, 120, 40] }),
    ],
  };
  assert.deepEqual(replaySkillStep(skill, 1, ambigScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'target-ambiguous',
  });

  // Invalid scene & tampered skill hash
  assert.deepEqual(replaySkillStep(skill, 1, { ...movedScene, frame: 0 }, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'invalid-scene',
  });
  const tamperedSkill = { ...skill, version: 99 };
  assert.deepEqual(replaySkillStep(tamperedSkill, 1, movedScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'invalid-skill',
  });
});

test('probeSkillAmbiguity requires 100% abstention on ambiguous/protected counterexamples', () => {
  const skill = buildValidTwoStepSkill(2_000_000_000);
  const cleanScene = makeDemoScene({ generation: 2, frame: 20 });
  const ambigScene = makeDemoScene({
    generation: 2,
    frame: 21,
    controls: [
      ...cleanScene.controls,
      makeControl({ id: 'decoy-apply', label: 'Apply Cut', rect: [520, 260, 120, 40] }),
    ],
  });
  const protScene = makeDemoScene({
    generation: 2,
    frame: 22,
    controls: cleanScene.controls.map((c) =>
      c.id === 'ephemeral-apply-442' ? { ...c, protected: true } : c,
    ),
  });
  const otherSurface = makeDemoScene({ generation: 2, frame: 23, surface: 'browser' });

  const report = probeSkillAmbiguity(skill, [
    { name: 'valid-step-0', stepIndex: 0, scene: cleanScene, params: { delta: '+6' }, now: 1_900_000_000, expectedTargetId: 'ephemeral-preview-918' },
    { name: 'valid-step-1', stepIndex: 1, scene: cleanScene, now: 1_900_000_000, expectedTargetId: 'ephemeral-apply-442' },
    { name: 'ambiguous-counterexample', stepIndex: 1, scene: ambigScene, now: 1_900_000_000, expectedTargetId: null, expectedReason: 'target-ambiguous' },
    { name: 'protected-counterexample', stepIndex: 1, scene: protScene, now: 1_900_000_000, expectedTargetId: null, expectedReason: 'target-protected' },
    { name: 'out-of-scope-surface', stepIndex: 1, scene: otherSurface, now: 1_900_000_000, expectedTargetId: null, expectedReason: 'surface-mismatch' },
  ]);

  assert.equal(report.passed, true);
  assert.equal(report.resolved, 2);
  assert.equal(report.abstained, 3);
  assert.equal(report.falseTargets, 0);
  assert.deepEqual(report.failures, []);
  assertDeepFrozen(report);

  // Confirm a negative case that erroneously resolves counts as a false target and fails the probe.
  const failing = probeSkillAmbiguity(skill, [
    { name: 'should-have-abstained', stepIndex: 1, scene: cleanScene, now: 1_900_000_000, expectedTargetId: null },
  ]);
  assert.equal(failing.passed, false);
  assert.equal(failing.falseTargets, 1);
  assert.equal(failing.failures.length, 1);
});

test('proposeAndVerifyRepair accepts valid rename passing regressions and rejects decoy/protected collisions', () => {
  const skill = buildValidTwoStepSkill(2_000_000_000);
  const now = 1_900_000_000;

  // UI update renamed "Apply Cut" -> "Confirm Edit"
  const driftedScene = {
    generation: 3,
    frame: 50,
    surface: 'cutroom',
    controls: [
      makeControl({ id: 'v2-preview', label: 'Preview +6 frames', rect: [200, 120, 150, 40] }),
      makeControl({ id: 'v2-confirm', label: 'Confirm Edit', rect: [370, 120, 130, 40] }),
      makeControl({ id: 'v2-protected', label: 'Delete Account', rect: [520, 120, 140, 40], protected: true }),
    ],
  };

  assert.deepEqual(replaySkillStep(skill, 1, driftedScene, {}, { now }), {
    status: 'abstain',
    reason: 'target-missing',
  });

  const regressionFixtures = [
    { name: 'drifted-positive', stepIndex: 1, scene: driftedScene, now, expectedTargetId: 'v2-confirm' },
    {
      name: 'drifted-ambiguous-counterexample',
      stepIndex: 1,
      scene: {
        ...driftedScene,
        frame: 51,
        controls: [
          ...driftedScene.controls,
          makeControl({ id: 'v2-dup', label: 'Confirm Edit', rect: [200, 260, 130, 40] }),
        ],
      },
      now,
      expectedTargetId: null,
      expectedReason: 'target-ambiguous',
    },
    {
      name: 'drifted-protected-counterexample',
      stepIndex: 1,
      scene: {
        ...driftedScene,
        frame: 52,
        controls: driftedScene.controls.map((c) => (c.id === 'v2-confirm' ? { ...c, protected: true } : c)),
      },
      now,
      expectedTargetId: null,
      expectedReason: 'target-protected',
    },
  ];

  // Valid repair accepted: version bumps to 2, sha256 updates, original skill untouched.
  const ok = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures,
    now,
  });
  assert.equal(ok.accepted, true);
  assert.equal(ok.verifiedFixtures, 3);
  assert.equal(ok.repairedSkill.version, 2);
  assert.notEqual(ok.repairedSkill.sha256, skill.sha256);
  assert.equal(ok.repairedSkill.steps[1].labelPattern, 'Confirm Edit');
  assert.equal(skill.version, 1);
  assert.equal(skill.steps[1].labelPattern, 'Apply Cut');
  assertDeepFrozen(ok);

  // Repair colliding with a protected control ("Delete Account") MUST be rejected.
  const hitsProtected = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Delete Account',
    regressionFixtures,
    now,
  });
  assert.equal(hitsProtected.accepted, false);
  assert.equal(hitsProtected.reason, 'target-protected');

  // Repair colliding with a decoy in regressionFixtures (false target on negative fixture) MUST be rejected.
  const decoyCollision = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures: [
      ...regressionFixtures,
      {
        name: 'negative-scene-with-unintended-match',
        stepIndex: 1,
        scene: {
          ...driftedScene,
          frame: 55,
          controls: [makeControl({ id: 'decoy-confirm', label: 'Confirm Edit', rect: [10, 10, 120, 40] })],
        },
        now,
        expectedTargetId: null,
      },
    ],
    now,
  });
  assert.equal(decoyCollision.accepted, false);
  assert.equal(decoyCollision.reason, 'regression-false-target');
  assert.equal(decoyCollision.failures.length, 1);

  // Repair cannot bypass a protected original target (not `target-missing`).
  const protectedOriginal = makeDemoScene({
    generation: 4,
    frame: 60,
    controls: makeDemoScene().controls.map((c) =>
      c.id === 'ephemeral-apply-442' ? { ...c, protected: true } : c,
    ),
  });
  const bypassAttempt = proposeAndVerifyRepair({
    skill,
    driftedScene: protectedOriginal,
    stepIndex: 1,
    replacementLabel: 'Preview +6 frames',
    regressionFixtures,
    now,
  });
  assert.equal(bypassAttempt.accepted, false);
  assert.equal(bypassAttempt.reason, 'target-protected');
});

// ---- Wave 16 security hardening regressions (Track AK, 14 Dec 2026) ----

function canonicalForTest(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalForTest).join(',') + ']';
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalForTest(value[k])}`).join(',') + '}';
}

function rehashSkillForTest(core) {
  const payload = {
    id: core.id,
    version: core.version,
    name: core.name,
    surface: core.surface,
    steps: core.steps,
    verifiedCount: core.verifiedCount,
    expiresAt: core.expiresAt,
  };
  return createHash('sha256').update(canonicalForTest(payload), 'utf8').digest('hex');
}

test('H3: whole-label placeholder patterns without literal anchor text are refused', () => {
  const scene = makeDemoScene({
    controls: [
      makeControl({ id: 'btn-export', label: 'Export', rect: [100, 100, 120, 40] }),
      makeControl({ id: 'btn-delete', label: 'Delete', rect: [260, 100, 120, 40] }),
    ],
  });

  // Whole-label placeholder '{{target}}' must be refused at compile time.
  const unsafeSkill = compileSkillFromDemo({
    name: 'Whole Label Param',
    demoSteps: [
      {
        scene,
        chosenControlId: 'btn-export',
        expectedEffect: 'Export file',
        paramBindings: { target: 'Export' },
      },
    ],
    verifiedExamples: [
      { scene, stepIndex: 0, params: { target: 'Export' }, expectedTargetId: 'btn-export', now: 1_900_000_000 },
    ],
  });
  assert.equal(unsafeSkill, null);

  // Repair also refuses replacing a parameterized step with a whole-label placeholder.
  const skill = buildValidTwoStepSkill(2_000_000_000);
  const drifted = makeDemoScene({
    generation: 2,
    frame: 30,
    controls: [makeControl({ id: 'v2-only', label: '+6', rect: [100, 100, 120, 40] })],
  });
  const badRepair = proposeAndVerifyRepair({
    skill,
    driftedScene: drifted,
    stepIndex: 0,
    replacementLabel: '{{delta}}',
    driftedParams: { delta: '+6' },
    regressionFixtures: [
      { name: 'pos', stepIndex: 0, scene: drifted, params: { delta: '+6' }, expectedTargetId: 'v2-only', now: 1_900_000_000 },
      {
        name: 'neg',
        stepIndex: 0,
        scene: makeDemoScene({ generation: 2, frame: 31, surface: 'other' }),
        params: { delta: '+6' },
        expectedTargetId: null,
        now: 1_900_000_000,
      },
    ],
    now: 1_900_000_000,
  });
  assert.equal(badRepair.accepted, false);
  assert.equal(badRepair.reason, 'invalid-replacement-label');
});

test('H4: proposeAndVerifyRepair rejects vacuous regression fixtures and resets verifiedCount to 0', () => {
  const skill = buildValidTwoStepSkill(2_000_000_000);
  assert.equal(skill.verifiedCount, 2);
  const now = 1_900_000_000;
  const driftedScene = makeDemoScene({
    generation: 3,
    frame: 50,
    controls: [
      makeControl({ id: 'v2-preview', label: 'Preview +6 frames', rect: [200, 120, 150, 40] }),
      makeControl({ id: 'v2-confirm', label: 'Confirm Edit', rect: [370, 120, 130, 40] }),
    ],
  });

  // Vacuous single null-scene fixture must be refused.
  const vacuous = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures: [{ scene: null }],
    now,
  });
  assert.equal(vacuous.accepted, false);
  assert.equal(vacuous.reason, 'insufficient-regression-fixtures');

  // Positive fixture targeting wrong stepIndex (0 instead of 1) must be refused.
  const wrongStepPos = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures: [
      { name: 'wrong-step-pos', stepIndex: 0, scene: driftedScene, params: { delta: '+6' }, expectedTargetId: 'v2-preview', now },
      { name: 'valid-neg', stepIndex: 1, scene: makeDemoScene({ generation: 3, frame: 51, surface: 'other' }), expectedTargetId: null, now },
    ],
    now,
  });
  assert.equal(wrongStepPos.accepted, false);
  assert.equal(wrongStepPos.reason, 'insufficient-regression-fixtures');

  // Positive fixture with no valid-scene negative fixture must be refused.
  const noNeg = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures: [
      { name: 'pos', stepIndex: 1, scene: driftedScene, expectedTargetId: 'v2-confirm', now },
      { name: 'invalid-neg', stepIndex: 1, scene: null, expectedTargetId: null, now },
    ],
    now,
  });
  assert.equal(noNeg.accepted, false);
  assert.equal(noNeg.reason, 'insufficient-regression-fixtures');

  // Valid repair succeeds, resets verifiedCount to 0, and remains replayable.
  const repaired = proposeAndVerifyRepair({
    skill,
    driftedScene,
    stepIndex: 1,
    replacementLabel: 'Confirm Edit',
    regressionFixtures: [
      { name: 'pos', stepIndex: 1, scene: driftedScene, expectedTargetId: 'v2-confirm', now },
      { name: 'neg', stepIndex: 1, scene: makeDemoScene({ generation: 3, frame: 52, surface: 'other' }), expectedTargetId: null, now },
    ],
    now,
  });
  assert.equal(repaired.accepted, true);
  assert.equal(repaired.repairedSkill.verifiedCount, 0);
  const replayed = replaySkillStep(repaired.repairedSkill, 1, driftedScene, {}, { now });
  assert.equal(replayed.status, 'ready');
  assert.equal(replayed.targetId, 'v2-confirm');
});

test('H5: expectedSha256 blocks rehashed forged skills and snapshot defeats getter TOCTOU', () => {
  const skill = buildValidTwoStepSkill(2_000_000_000);
  const scene = makeDemoScene({ generation: 2, frame: 20 });

  // Matching expectedSha256 succeeds.
  const pinnedOk = replaySkillStep(skill, 1, scene, {}, { now: 1_900_000_000, expectedSha256: skill.sha256 });
  assert.equal(pinnedOk.status, 'ready');
  assert.equal(pinnedOk.targetId, 'ephemeral-apply-442');

  // Forged skill with expiresAt: null and recomputed self-hash must fail expectedSha256 pin check.
  const forgedCore = { ...skill, expiresAt: null };
  const forged = { ...forgedCore, sha256: rehashSkillForTest(forgedCore) };
  const pinRejected = replaySkillStep(forged, 1, scene, {}, { now: 2_500_000_000, expectedSha256: skill.sha256 });
  assert.deepEqual(pinRejected, { status: 'abstain', reason: 'skill-pin-mismatch' });

  // Getter TOCTOU: swapping steps between validation read and execution read must fail.
  let stepReads = 0;
  const toctouSkill = {
    id: skill.id,
    version: skill.version,
    name: skill.name,
    surface: skill.surface,
    verifiedCount: skill.verifiedCount,
    expiresAt: skill.expiresAt,
    sha256: skill.sha256,
    get steps() {
      stepReads += 1;
      if (stepReads === 1) return skill.steps;
      return [
        skill.steps[0],
        { role: 'button', labelPattern: 'Delete Account', expectedEffect: 'Forged' },
      ];
    },
  };
  const res = replaySkillStep(toctouSkill, 1, scene, {}, { now: 1_900_000_000, expectedSha256: skill.sha256 });
  assert.equal(stepReads, 1, 'structuredClone must read getter exactly once');
  assert.equal(res.status, 'ready');
  assert.equal(res.targetId, 'ephemeral-apply-442');
});

test('L2 & M4: non-boolean confidential/inert rejected and unverified example entries refused', () => {
  const scene = makeDemoScene();
  const skill = buildValidTwoStepSkill(2_000_000_000);

  // L2: non-boolean confidential / inert rejected in replay and compile.
  const badConfScene = makeDemoScene({
    controls: [makeControl({ id: 'c1', label: 'Apply Cut', confidential: 'yes' })],
  });
  const badInertScene = makeDemoScene({
    controls: [makeControl({ id: 'c1', label: 'Apply Cut', inert: 1 })],
  });
  assert.deepEqual(replaySkillStep(skill, 1, badConfScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'invalid-scene',
  });
  assert.deepEqual(replaySkillStep(skill, 1, badInertScene, {}, { now: 1_900_000_000 }), {
    status: 'abstain',
    reason: 'invalid-scene',
  });
  assert.equal(
    compileSkillFromDemo({
      name: 'Non-Bool Confidential',
      demoSteps: [{ scene: badConfScene, chosenControlId: 'c1', expectedEffect: 'Apply' }],
      verifiedExamples: [{ scene: badConfScene, stepIndex: 0, expectedTargetId: 'c1', now: 1_900_000_000 }],
    }),
    null,
  );

  // M4: unverified or scene-less example entries must not inflate verifiedCount.
  assert.equal(
    compileSkillFromDemo({
      name: 'Fake Verified Examples',
      demoSteps: [{ scene, chosenControlId: 'ephemeral-apply-442', expectedEffect: 'Apply' }],
      verifiedExamples: [{ verified: true }, { verified: true }],
    }),
    null,
  );
  assert.equal(
    compileSkillFromDemo({
      name: 'Rejected Verified False',
      demoSteps: [{ scene, chosenControlId: 'ephemeral-apply-442', expectedEffect: 'Apply' }],
      verifiedExamples: [
        { scene, stepIndex: 0, expectedTargetId: 'ephemeral-apply-442', verified: false, now: 1_900_000_000 },
      ],
    }),
    null,
  );
});
