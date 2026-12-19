import { createHash } from 'node:crypto';

const UNSAFE_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const PARAM_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;
const HEX64_RE = /^[0-9a-f]{64}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;
const isNonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isOpaque = (v) => typeof v === 'string' && v.length > 0 && v.trim().length > 0 && !UNSAFE_RE.test(v);

function exactLabel(v) {
  if (typeof v !== 'string' || UNSAFE_RE.test(v)) return '';
  return v.normalize('NFC').trim().replace(/\s+/g, ' ');
}

function normalizeText(v) {
  return exactLabel(v).toLowerCase();
}

function cleanText(v, maxLen) {
  const text = exactLabel(v);
  return text && text.length <= maxLen ? text : null;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',') + '}';
}

function computeSkillHash(skillCore) {
  const payload = {
    id: skillCore.id,
    version: skillCore.version,
    name: skillCore.name,
    surface: skillCore.surface,
    steps: skillCore.steps,
    verifiedCount: skillCore.verifiedCount,
    expiresAt: skillCore.expiresAt,
  };
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

function isValidRect(rect) {
  if (!Array.isArray(rect) || rect.length !== 4) return false;
  const [x, y, w, h] = rect;
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w >= 0 &&
    h >= 0 &&
    Number.isFinite(x + w) &&
    Number.isFinite(y + h)
  );
}

function containsPoint(rect, px, py) {
  const [x, y, w, h] = rect;
  return w > 0 && h > 0 && px >= x && px <= x + w && py >= y && py <= y + h;
}

function hasLiteralAnchor(labelPattern) {
  return labelPattern.replace(PLACEHOLDER_RE, '').trim().length > 0;
}

function snapshotSkill(skill) {
  if (!isObject(skill)) return null;
  try {
    return deepFreeze(structuredClone(skill));
  } catch {
    return null;
  }
}

function isValidControl(c) {
  return (
    isObject(c) &&
    isOpaque(c.id) &&
    typeof c.role === 'string' &&
    typeof c.label === 'string' &&
    isOpaque(c.surface) &&
    typeof c.visible === 'boolean' &&
    typeof c.enabled === 'boolean' &&
    typeof c.protected === 'boolean' &&
    (c.confidential === undefined || typeof c.confidential === 'boolean') &&
    (c.inert === undefined || typeof c.inert === 'boolean') &&
    isValidRect(c.rect)
  );
}

function validateScene(scene) {
  if (!isObject(scene)) return null;
  if (!isPosInt(scene.generation) || !isPosInt(scene.frame) || !isOpaque(scene.surface)) return null;
  if (!Array.isArray(scene.controls)) return null;
  const byId = new Map();
  for (let i = 0; i < scene.controls.length; i++) {
    const c = scene.controls[i];
    if (!isValidControl(c) || byId.has(c.id)) return null;
    byId.set(c.id, c);
  }
  return {
    generation: scene.generation,
    frame: scene.frame,
    surface: scene.surface,
    controls: scene.controls,
    byId,
  };
}

function isCenterUnoccluded(controls, target) {
  const [mx, my, mw, mh] = target.rect;
  if (mw <= 0 || mh <= 0) return false;
  const cx = mx + mw / 2;
  const cy = my + mh / 2;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return false;
  for (let i = 0; i < controls.length; i++) {
    const other = controls[i];
    if (other !== target && other.visible && containsPoint(other.rect, cx, cy)) {
      return false;
    }
  }
  return true;
}

function resolveStepLabel(step, params) {
  if (step.paramKey !== undefined) {
    if (!isObject(params)) return null;
    const rawVal = cleanText(params[step.paramKey], 120);
    if (!rawVal || rawVal.includes('{{') || rawVal.includes('}}')) return null;
    const token = `{{${step.paramKey}}}`;
    if (!step.labelPattern.includes(token)) return null;
    const rendered = exactLabel(step.labelPattern.replace(token, () => rawVal));
    if (!rendered || rendered.includes('{{') || rendered.includes('}}')) return null;
    return rendered;
  }
  const literal = exactLabel(step.labelPattern);
  return literal || null;
}

function resolveOnScene(validScene, step, params) {
  const expectedLabel = resolveStepLabel(step, params);
  if (!expectedLabel) return { status: 'abstain', reason: 'target-missing' };

  const wantRole = normalizeText(step.role);
  const wantNormLabel = normalizeText(expectedLabel);
  if (!wantRole || !wantNormLabel) return { status: 'abstain', reason: 'target-missing' };

  const allMatches = [];
  for (let i = 0; i < validScene.controls.length; i++) {
    const c = validScene.controls[i];
    if (
      c.surface === validScene.surface &&
      normalizeText(c.role) === wantRole &&
      normalizeText(c.label) === wantNormLabel
    ) {
      allMatches.push(c);
    }
  }

  const visibleMatches = allMatches.filter((c) => c.visible);
  if (visibleMatches.length === 0) {
    if (allMatches.some((c) => c.protected || c.confidential === true)) {
      return { status: 'abstain', reason: 'target-protected' };
    }
    return { status: 'abstain', reason: 'target-missing' };
  }
  if (visibleMatches.length > 1) {
    return { status: 'abstain', reason: 'target-ambiguous' };
  }

  const cand = visibleMatches[0];
  if (exactLabel(cand.label) !== expectedLabel) {
    return { status: 'abstain', reason: 'target-missing' };
  }
  if (cand.protected === true || cand.confidential === true) {
    return { status: 'abstain', reason: 'target-protected' };
  }
  if (cand.enabled !== true || cand.inert === true) {
    return { status: 'abstain', reason: 'target-missing' };
  }
  if (!isCenterUnoccluded(validScene.controls, cand)) {
    return { status: 'abstain', reason: 'target-occluded' };
  }
  return { status: 'ready', control: cand };
}

function isValidStepSpec(step) {
  if (!isObject(step)) return false;
  if (!cleanText(step.role, 64) || !cleanText(step.labelPattern, 200) || !cleanText(step.expectedEffect, 240)) {
    return false;
  }
  const placeholders = [...step.labelPattern.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
  if (step.paramKey === undefined) {
    return placeholders.length === 0;
  }
  if (typeof step.paramKey !== 'string' || !PARAM_KEY_RE.test(step.paramKey)) return false;
  if (!hasLiteralAnchor(step.labelPattern)) return false;
  return placeholders.length === 1 && placeholders[0] === step.paramKey;
}

function isValidCompiledSkill(skill) {
  if (!isObject(skill)) return false;
  if (!isOpaque(skill.id) || !isPosInt(skill.version) || !cleanText(skill.name, 120) || !isOpaque(skill.surface)) {
    return false;
  }
  if (!Array.isArray(skill.steps) || skill.steps.length < 1 || skill.steps.length > 8) return false;
  if (!skill.steps.every(isValidStepSpec)) return false;
  const validVerifiedCount =
    skill.version === 1 ? isPosInt(skill.verifiedCount) : isNonNegInt(skill.verifiedCount);
  if (!validVerifiedCount) return false;
  if (skill.expiresAt !== null && !isPosInt(skill.expiresAt)) return false;
  if (typeof skill.sha256 !== 'string' || !HEX64_RE.test(skill.sha256)) return false;
  return skill.sha256 === computeSkillHash(skill);
}

function slugify(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'skill'
  );
}

/**
 * Compiles a validated multi-step demonstration into an immutable, ID-free semantic skill.
 * Returns null fail-closed if any demo step touches a protected/confidential/occluded/ambiguous control.
 */
export function compileSkillFromDemo({ name, demoSteps, verifiedExamples, expiresAt = null } = {}) {
  const cleanName = cleanText(name, 120);
  if (!cleanName) return null;
  if (!Array.isArray(demoSteps) || demoSteps.length < 1 || demoSteps.length > 8) return null;
  if (!Array.isArray(verifiedExamples) || verifiedExamples.length < 1) return null;
  const cleanExpiry = expiresAt === undefined ? null : expiresAt;
  if (cleanExpiry !== null && !isPosInt(cleanExpiry)) return null;

  let surface = null;
  const compiledSteps = [];

  for (let i = 0; i < demoSteps.length; i++) {
    const rawStep = demoSteps[i];
    if (!isObject(rawStep)) return null;
    const validScene = validateScene(rawStep.scene);
    if (!validScene) return null;
    if (surface === null) surface = validScene.surface;
    else if (validScene.surface !== surface) return null;

    if (!isOpaque(rawStep.chosenControlId)) return null;
    const expectedEffect = cleanText(rawStep.expectedEffect, 240);
    if (!expectedEffect) return null;

    const chosen = validScene.byId.get(rawStep.chosenControlId);
    if (!chosen || chosen.surface !== validScene.surface) return null;
    if (chosen.visible !== true || chosen.enabled !== true) return null;
    if (chosen.protected === true || chosen.confidential === true || chosen.inert === true) return null;
    if (!isCenterUnoccluded(validScene.controls, chosen)) return null;

    const role = cleanText(chosen.role, 64);
    const label = cleanText(chosen.label, 160);
    if (!role || !label) return null;

    let labelPattern = label;
    let paramKey;
    const bindings = rawStep.paramBindings;
    if (bindings !== undefined && bindings !== null) {
      if (!isObject(bindings)) return null;
      const keys = Object.keys(bindings);
      if (keys.length > 1) return null;
      if (keys.length === 1) {
        const key = keys[0];
        if (!PARAM_KEY_RE.test(key)) return null;
        const val = cleanText(bindings[key], 120);
        if (!val || val.includes('{{') || val.includes('}}')) return null;
        const firstIdx = label.indexOf(val);
        if (firstIdx === -1 || label.indexOf(val, firstIdx + 1) !== -1) return null;
        labelPattern = label.slice(0, firstIdx) + `{{${key}}}` + label.slice(firstIdx + val.length);
        if (!hasLiteralAnchor(labelPattern)) return null;
        paramKey = key;
      }
    }

    const stepSpec =
      paramKey !== undefined
        ? { role, labelPattern, paramKey, expectedEffect }
        : { role, labelPattern, expectedEffect };

    // Confirm the compiled semantic pattern resolves uniquely back to chosenControlId on the demo scene.
    const check = resolveOnScene(validScene, stepSpec, bindings ?? {});
    if (check.status !== 'ready' || check.control.id !== chosen.id) return null;
    compiledSteps.push(stepSpec);
  }

  // Validate supplied verifiedExamples strictly: every example must replay `ready` against a valid scene.
  let verifiedCount = 0;
  for (let i = 0; i < verifiedExamples.length; i++) {
    const ex = verifiedExamples[i];
    if (!isObject(ex) || ex.verified === false) return null;
    if (ex.scene === undefined) return null;
    const idx = ex.stepIndex ?? 0;
    if (!isNonNegInt(idx) || idx >= compiledSteps.length) return null;
    if (ex.expectedTargetId !== undefined && !isOpaque(ex.expectedTargetId)) return null;
    if (cleanExpiry !== null) {
      const currentNow = ex.now === undefined ? Date.now() : ex.now;
      if (!isPosInt(currentNow) || currentNow >= cleanExpiry) return null;
    }
    const exScene = validateScene(ex.scene);
    if (!exScene || exScene.surface !== surface) return null;
    const replay = resolveOnScene(exScene, compiledSteps[idx], ex.params ?? {});
    if (replay.status !== 'ready') return null;
    if (ex.expectedTargetId !== undefined && replay.control.id !== ex.expectedTargetId) return null;
    verifiedCount += 1;
  }
  if (verifiedCount < 1) return null;

  const baseCore = {
    version: 1,
    name: cleanName,
    surface,
    steps: compiledSteps,
    verifiedCount,
    expiresAt: cleanExpiry,
  };
  const idDigest = createHash('sha256').update(canonicalJson(baseCore), 'utf8').digest('hex').slice(0, 12);
  const id = `skill-${slugify(cleanName)}-${idDigest}`;
  const fullCore = { id, ...baseCore };
  const sha256 = computeSkillHash(fullCore);
  const skill = deepFreeze({ ...fullCore, sha256 });

  return skill;
}

/**
 * Resolves a compiled skill step against a live UI scene using parameterized semantic matching.
 * Pure & fail-closed: never executes side effects directly.
 */
export function replaySkillStep(skill, stepIndex, liveScene, params = {}, { now, expectedSha256 } = {}) {
  const snap = snapshotSkill(skill);
  if (!snap || !isValidCompiledSkill(snap) || !isNonNegInt(stepIndex) || stepIndex >= snap.steps.length) {
    return deepFreeze({ status: 'abstain', reason: 'invalid-skill' });
  }

  if (expectedSha256 !== undefined) {
    if (typeof expectedSha256 !== 'string' || !HEX64_RE.test(expectedSha256) || snap.sha256 !== expectedSha256) {
      return deepFreeze({ status: 'abstain', reason: 'skill-pin-mismatch' });
    }
  }

  if (snap.expiresAt !== null) {
    const currentNow = now === undefined ? Date.now() : now;
    if (!isPosInt(currentNow)) return deepFreeze({ status: 'abstain', reason: 'expired' });
    if (currentNow >= snap.expiresAt) return deepFreeze({ status: 'abstain', reason: 'expired' });
  }

  const validScene = validateScene(liveScene);
  if (!validScene) return deepFreeze({ status: 'abstain', reason: 'invalid-scene' });
  if (validScene.surface !== snap.surface) {
    return deepFreeze({ status: 'abstain', reason: 'surface-mismatch' });
  }

  const step = snap.steps[stepIndex];
  const resolved = resolveOnScene(validScene, step, params);
  if (resolved.status !== 'ready') {
    return deepFreeze({ status: 'abstain', reason: resolved.reason });
  }

  const targetId = resolved.control.id;
  return deepFreeze({
    status: 'ready',
    targetId,
    boundTo: {
      generation: validScene.generation,
      frame: validScene.frame,
      surface: validScene.surface,
      targetId,
    },
    skillSha256: snap.sha256,
  });
}

/**
 * Probes a compiled skill against positive cases and ambiguous/protected/out-of-scope counterexamples.
 * Requires 100% abstention on negative cases and 100% exact resolution on positive cases.
 */
export function probeSkillAmbiguity(skill, cases) {
  const snap = snapshotSkill(skill);
  if (!snap || !isValidCompiledSkill(snap) || !Array.isArray(cases) || cases.length === 0) {
    return deepFreeze({
      passed: false,
      resolved: 0,
      abstained: 0,
      falseTargets: 0,
      failures: [{ index: -1, name: 'probe-input', expected: 'valid skill and non-empty cases', got: 'invalid' }],
    });
  }

  let resolved = 0;
  let abstained = 0;
  let falseTargets = 0;
  const failures = [];

  for (let i = 0; i < cases.length; i++) {
    const testCase = cases[i];
    const name = (isObject(testCase) && cleanText(testCase.name, 120)) || `case-${i}`;
    if (!isObject(testCase)) {
      failures.push({ index: i, name, expected: 'case object', got: typeof testCase });
      continue;
    }

    const stepIndex = testCase.stepIndex ?? 0;
    const result = replaySkillStep(snap, stepIndex, testCase.scene, testCase.params ?? {}, { now: testCase.now });
    const wantId = testCase.expectedTargetId ?? null;

    if (wantId === null) {
      if (result.status === 'abstain') {
        if (testCase.expectedReason !== undefined && result.reason !== testCase.expectedReason) {
          failures.push({ index: i, name, expected: testCase.expectedReason, got: result.reason });
        } else {
          abstained++;
        }
      } else {
        falseTargets++;
        failures.push({ index: i, name, expected: 'abstain', got: result.targetId });
      }
    } else if (result.status === 'ready' && result.targetId === wantId) {
      resolved++;
    } else {
      if (result.status === 'ready') falseTargets++;
      failures.push({
        index: i,
        name,
        expected: wantId,
        got: result.status === 'ready' ? result.targetId : `abstain:${result.reason}`,
      });
    }
  }

  return deepFreeze({
    passed: failures.length === 0 && falseTargets === 0,
    resolved,
    abstained,
    falseTargets,
    failures,
  });
}

/**
 * Proposes and regression-verifies a label-rename repair when UI drift causes `target-missing`.
 * Original skill is never mutated; repair is accepted only if driftedScene resolves uniquely and
 * 100% of positive and negative regressionFixtures pass with zero false targets.
 */
export function proposeAndVerifyRepair({
  skill,
  driftedScene,
  stepIndex,
  replacementLabel,
  regressionFixtures,
  driftedParams = {},
  now,
} = {}) {
  const snap = snapshotSkill(skill);
  if (!snap || !isValidCompiledSkill(snap) || !isNonNegInt(stepIndex) || stepIndex >= snap.steps.length) {
    return deepFreeze({ accepted: false, reason: 'invalid-skill', failures: [] });
  }
  const cleanReplacement = cleanText(replacementLabel, 200);
  if (!cleanReplacement) {
    return deepFreeze({ accepted: false, reason: 'invalid-replacement-label', failures: [] });
  }
  if (!Array.isArray(regressionFixtures) || regressionFixtures.length === 0) {
    return deepFreeze({ accepted: false, reason: 'missing-regressions', failures: [] });
  }

  // Require at least one positive fixture targeting the repaired stepIndex and at least one negative fixture with a valid scene.
  const hasPositiveForStep = regressionFixtures.some(
    (f) =>
      isObject(f) &&
      (f.stepIndex ?? 0) === stepIndex &&
      isOpaque(f.expectedTargetId) &&
      validateScene(f.scene) !== null,
  );
  const hasValidNegative = regressionFixtures.some(
    (f) =>
      isObject(f) &&
      (f.expectedTargetId ?? null) === null &&
      validateScene(f.scene) !== null,
  );
  if (!hasPositiveForStep || !hasValidNegative) {
    return deepFreeze({ accepted: false, reason: 'insufficient-regression-fixtures', failures: [] });
  }

  // Only repair genuine label-rename drift (`target-missing`); never bypass protected/occluded/expired blocks.
  const currentCheck = replaySkillStep(snap, stepIndex, driftedScene, driftedParams, { now });
  if (currentCheck.status === 'ready') {
    return deepFreeze({ accepted: false, reason: 'not-drifted', failures: [] });
  }
  if (currentCheck.reason !== 'target-missing') {
    return deepFreeze({ accepted: false, reason: currentCheck.reason, failures: [] });
  }

  const oldStep = snap.steps[stepIndex];
  const placeholders = [...cleanReplacement.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
  let nextParamKey;
  if (placeholders.length === 0) {
    nextParamKey = undefined;
  } else if (
    placeholders.length === 1 &&
    oldStep.paramKey !== undefined &&
    placeholders[0] === oldStep.paramKey &&
    hasLiteralAnchor(cleanReplacement)
  ) {
    nextParamKey = oldStep.paramKey;
  } else {
    return deepFreeze({ accepted: false, reason: 'invalid-replacement-label', failures: [] });
  }

  const nextStep =
    nextParamKey !== undefined
      ? { role: oldStep.role, labelPattern: cleanReplacement, paramKey: nextParamKey, expectedEffect: oldStep.expectedEffect }
      : { role: oldStep.role, labelPattern: cleanReplacement, expectedEffect: oldStep.expectedEffect };

  const nextSteps = snap.steps.map((s, idx) => (idx === stepIndex ? nextStep : { ...s }));
  const candidateCore = {
    id: snap.id,
    version: snap.version + 1,
    name: snap.name,
    surface: snap.surface,
    steps: nextSteps,
    verifiedCount: 0,
    expiresAt: snap.expiresAt,
  };
  const repairedSkill = deepFreeze({
    ...candidateCore,
    sha256: computeSkillHash(candidateCore),
  });

  // 1. Replacement must resolve uniquely to an enabled, visible, unprotected, unoccluded same-role control on driftedScene.
  const driftReplay = replaySkillStep(repairedSkill, stepIndex, driftedScene, driftedParams, { now });
  if (driftReplay.status !== 'ready') {
    return deepFreeze({
      accepted: false,
      reason: driftReplay.reason,
      failures: [{ index: -1, name: 'driftedScene', expected: 'ready', got: `abstain:${driftReplay.reason}` }],
    });
  }

  // 2. All positive and negative regression fixtures must pass with zero false targets.
  const probe = probeSkillAmbiguity(repairedSkill, regressionFixtures);
  if (!probe.passed || probe.falseTargets > 0) {
    return deepFreeze({
      accepted: false,
      reason: probe.falseTargets > 0 ? 'regression-false-target' : 'regression-failed',
      failures: probe.failures,
    });
  }

  return deepFreeze({
    accepted: true,
    repairedSkill,
    verifiedFixtures: regressionFixtures.length,
  });
}
