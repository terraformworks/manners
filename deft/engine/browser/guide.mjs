const ROLES = new Set(['button', 'menuitem']);
// Cc controls and every Cf format character (bidi, zero-width, BOM, Unicode Tags) are refused.
const UNSAFE_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const GOALS = Object.freeze({
  'trim-later': 6,
  'trim-earlier': -6,
});
const TAKEOVER_PHRASES = new Set([
  'you do the rest',
  'do the rest',
  'take over',
  'you take over',
  'finish it',
  'finish this for me',
  'do it for me',
  'go ahead and apply',
]);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;
const isNonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isOpaque = (v) => typeof v === 'string' && v.length > 0 && v.trim().length > 0 && !UNSAFE_RE.test(v);

function cleanText(value, maxLen) {
  if (typeof value !== 'string' || UNSAFE_RE.test(value)) return null;
  const trimmed = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return trimmed && trimmed.length <= maxLen ? trimmed : null;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    deepFreeze(value[keys[i]]);
  }
  return Object.freeze(value);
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
    isValidRect(c.rect)
  );
}

function parseTimeline(tl) {
  if (tl == null) return null;
  if (!isObject(tl)) return false;
  const { split, total, fps, revision, previousSplit } = tl;
  if (!isPosInt(total) || !isNonNegInt(split) || split > total) return false;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 || !isNonNegInt(revision)) return false;
  if (previousSplit != null && (!isNonNegInt(previousSplit) || previousSplit > total)) return false;
  return { split, total, fps, revision, previousSplit: previousSplit ?? undefined };
}

function validateScene(scene) {
  if (!isObject(scene)) return null;
  if (!isPosInt(scene.generation) || !isPosInt(scene.frame) || !isOpaque(scene.surface)) return null;
  if (!Array.isArray(scene.controls)) return null;
  const timeline = parseTimeline(scene.timeline);
  if (timeline === false) return null;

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
    timeline,
  };
}

function parseGoal(goal) {
  if (!isObject(goal) || typeof goal.kind !== 'string' || !Object.hasOwn(GOALS, goal.kind)) return null;
  if (goal.request !== undefined) {
    const request = cleanText(goal.request, 240);
    if (!request) return null;
    return { kind: goal.kind, request };
  }
  return { kind: goal.kind };
}

// Labels about audio, gain, volume or time units are never cut-trim targets, whatever their sign (H8).
const NON_CUT_RE = /\b(?:audio|bed|music|soundtrack|a\d+|db|gain|volume|seconds?|secs?|ms)\b/i;
const BARE_SECONDS_RE = /(?:^|[^\p{L}])\d+\s*s\b/iu;
const TRIM_VERB_RE = /\b(?:trim|cut|roll|move|nudge|preview|plan|select|apply|confirm)\b/;
const SIGNED_FRAMES = {
  later: /(?:^|[^\p{N}])\+\s*6\s*frames?\b/u,
  earlier: /(?:^|[^\p{N}])[-−]\s*6\s*frames?\b/u,
};
// A bare "+6" only counts next to a trim verb and when no other unit follows ("+6f", "+6 dB" do not).
const SIGNED_BARE = {
  later: /(?:^|[^\p{N}])\+\s*6(?![\p{L}\p{N}])/u,
  earlier: /(?:^|[^\p{N}])[-−]\s*6(?![\p{L}\p{N}])/u,
};
const WORDED = {
  later: /\b(?:6|six)\s+frames?\s+later\b/,
  earlier: /\b(?:6|six)\s+frames?\s+earlier\b/,
};

function parseTrimDelta(role, label) {
  if (!ROLES.has(role)) return 0;
  const l = label.toLowerCase();
  if (NON_CUT_RE.test(l) || BARE_SECONDS_RE.test(l)) return 0;
  const verb = TRIM_VERB_RE.test(l);
  const matches = (dir) => SIGNED_FRAMES[dir].test(l) || WORDED[dir].test(l) || (verb && SIGNED_BARE[dir].test(l));
  const later = matches('later');
  const earlier = matches('earlier');
  return earlier && later ? null : later ? 6 : earlier ? -6 : 0;
}

const isPreviewLabel = (label) => /\b(?:preview|plan|select)\b/i.test(label);
const isApplyLabel = (label) => /\b(?:apply|confirm)\b/i.test(label);
const isGenericApplyLabel = (label) =>
  /^(?:apply|confirm)(?:\s+(?:change|trim|cut|edit|preview))?$/i.test(label);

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

function checkControlEligibility(validScene, ctrl) {
  if (!ctrl) return 'target-missing';
  if (ctrl.surface !== validScene.surface) return 'surface-changed';
  if (ctrl.protected === true) return 'target-protected';
  if (ctrl.visible !== true) return 'target-hidden';
  if (ctrl.enabled !== true) return 'target-disabled';
  if (ctrl.inert === true || ctrl.confidential === true) return 'target-unavailable';
  if (!ROLES.has(ctrl.role)) return 'target-unavailable';
  if (!cleanText(ctrl.label, 160)) return 'target-unavailable';
  if (!isCenterUnoccluded(validScene.controls, ctrl)) return 'target-occluded';
  return null;
}

function eligibleControls(validScene) {
  const out = [];
  for (let i = 0; i < validScene.controls.length; i++) {
    const c = validScene.controls[i];
    if (checkControlEligibility(validScene, c) === null) {
      out.push(c);
    }
  }
  return out;
}

function withinTimeline(validScene, goalKind) {
  const tl = validScene.timeline;
  if (!tl) return true;
  const next = tl.split + GOALS[goalKind];
  return next >= 0 && next <= tl.total;
}

function resolveStep1Control(validScene, goalKind) {
  const wantDelta = GOALS[goalKind];
  const candidates = [];
  for (const c of eligibleControls(validScene)) {
    const label = cleanText(c.label, 160);
    const delta = parseTrimDelta(c.role, label);
    if (delta === wantDelta) candidates.push({ control: c, label });
  }
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const previews = candidates.filter((item) => isPreviewLabel(item.label) && !isApplyLabel(item.label));
    if (previews.length === 1) return previews[0];
  }
  return null;
}

// Step 2 is only ever a distinct Apply/Confirm control. It never re-targets the step 1 button (H9).
function resolveStep2Control(validScene, goalKind) {
  const wantDelta = GOALS[goalKind];
  const eligible = eligibleControls(validScene);
  const directionalApply = [];
  const genericApply = [];

  for (const c of eligible) {
    const label = cleanText(c.label, 160);
    const delta = parseTrimDelta(c.role, label);
    if (delta === wantDelta && isApplyLabel(label)) {
      directionalApply.push({ control: c, label });
    } else if (delta === 0 && isGenericApplyLabel(label)) {
      genericApply.push({ control: c, label });
    }
  }
  if (directionalApply.length === 1) return directionalApply[0];
  if (directionalApply.length > 1) return null;
  if (genericApply.length === 1) return genericApply[0];
  return null;
}

function matchesTargetSemantics(step, goalKind, ctrl, label) {
  const wantDelta = GOALS[goalKind];
  const delta = parseTrimDelta(ctrl.role, label);
  if (delta === wantDelta) return true;
  if (step === 2 && delta === 0 && isGenericApplyLabel(label)) return true;
  return false;
}

function buildGeometry(rect) {
  const [x, y, w, h] = rect;
  const cx = x + w / 2;
  const cy = y + h / 2;
  return {
    spotlight: [x, y, w, h],
    arrow: {
      from: { x: Math.max(0, cx - 48), y: Math.max(0, cy - 48) },
      to: { x: cx, y: cy },
    },
    ghostCursor: { x: cx, y: cy },
  };
}

function buildGuideOverlay(step, goalKind, targetLabel, targetRect) {
  const dir = goalKind === 'trim-later' ? 'later' : 'earlier';
  const geom = buildGeometry(targetRect);
  const instruction =
    step === 1
      ? `Step 1 of 2: Click "${targetLabel}" to preview moving the cut 6 frames ${dir}.`
      : `Step 2 of 2: Click "${targetLabel}" to confirm moving the cut 6 frames ${dir}, or say "you do the rest" to hand off.`;
  const hint = 'Only the cut boundary moves; audio stays fixed. Say "you do the rest" anytime to hand off.';
  return {
    mode: 'guide',
    ...geom,
    instruction,
    hint,
  };
}

// wrongPhrase is either a quoted label of a visible, unprotected control or a fixed safe phrase (M9).
function buildRecoverOverlay(step, goalKind, targetLabel, targetRect, wrongPhrase, refusedProtected) {
  const dir = goalKind === 'trim-later' ? 'later' : 'earlier';
  const geom = buildGeometry(targetRect);
  const warning = refusedProtected
    ? 'Refused: that is a protected control and cannot be used during guidance.'
    : `Not that control: ${wrongPhrase} does not match step ${step} of moving the cut 6 frames ${dir}.`;
  const correctionHint = `Click "${targetLabel}" highlighted above instead, or say "you do the rest" to hand off.`;
  const instruction =
    step === 1
      ? `Step 1 of 2: Click "${targetLabel}" to preview moving the cut 6 frames ${dir}.`
      : `Step 2 of 2: Click "${targetLabel}" to confirm moving the cut 6 frames ${dir}.`;
  return {
    mode: 'guide-recover',
    ...geom,
    instruction,
    hint: correctionHint,
    warning,
    correctionHint,
  };
}

function isValidSessionState(state) {
  if (!isObject(state)) return false;
  if (state.status !== 'guiding' && state.status !== 'recovering') return false;
  if (state.step !== 1 && state.step !== 2) return false;
  if (state.totalSteps !== 2) return false;
  if (!isPosInt(state.generation) || !isPosInt(state.frame) || !isOpaque(state.surface)) return false;
  if (!isOpaque(state.targetId) || !cleanText(state.targetLabel, 160)) return false;
  if (!isValidRect(state.targetRect)) return false;
  if (!isNonNegInt(state.wrongAttempts)) return false;
  if (!parseGoal(state.goal)) return false;
  if (state.startSplit !== undefined && state.startSplit !== null && !isNonNegInt(state.startSplit)) return false;
  if (state.awaitingEffect !== undefined && typeof state.awaitingEffect !== 'boolean') return false;
  return true;
}

// Fields carried through every live session state.
function sessionCarry(state) {
  return { startSplit: state.startSplit ?? null, awaitingEffect: state.awaitingEffect === true };
}

function parseTakeoverPhrase(phrase) {
  const text = cleanText(phrase, 120);
  if (!text) return false;
  // A question ("you do the rest?") is never a command (M10).
  if (/[?？¿]/u.test(text)) return false;
  const key = text.toLowerCase().replace(/[!.]+$/g, '').trim();
  return TAKEOVER_PHRASES.has(key);
}

function cancelled(reason, state) {
  const base = { status: 'cancelled', reason };
  if (isObject(state) && isNonNegInt(state.wrongAttempts)) {
    base.wrongAttempts = state.wrongAttempts;
  }
  return deepFreeze(base);
}

/**
 * Starts a fail-closed, immutable 2-step visual guidance session for Cutroom.
 *
 * @param {object} scene
 * @param {{kind: 'trim-later'|'trim-earlier', request?: string}} goal
 * @returns {object | null}
 */
export function createGuideSession(scene, goal) {
  const validScene = validateScene(scene);
  if (!validScene) return null;
  const validGoal = parseGoal(goal);
  if (!validGoal) return null;
  if (!withinTimeline(validScene, validGoal.kind)) return null;

  const resolved = resolveStep1Control(validScene, validGoal.kind);
  if (!resolved) return null;

  const { control, label } = resolved;
  const targetRect = [...control.rect];
  return deepFreeze({
    status: 'guiding',
    step: 1,
    totalSteps: 2,
    generation: validScene.generation,
    frame: validScene.frame,
    surface: validScene.surface,
    goal: validGoal,
    targetId: control.id,
    targetLabel: label,
    targetRect,
    overlay: buildGuideOverlay(1, validGoal.kind, label, targetRect),
    wrongAttempts: 0,
    // The cut position when guidance started, so a directly-applied step 1 is recognized (H9).
    startSplit: validScene.timeline ? validScene.timeline.split : null,
    awaitingEffect: false,
  });
}

/**
 * Advances, recovers, hands off, or cancels an active guidance session purely from live scene + user event.
 *
 * @param {object} state
 * @param {object} nextScene
 * @param {object} event
 * @returns {object}
 */
export function observeUserAction(state, nextScene, event) {
  if (!isValidSessionState(state)) return cancelled('invalid-state', state);
  const validScene = validateScene(nextScene);
  if (!validScene) return cancelled('invalid-scene', state);
  if (!isObject(event) || typeof event.type !== 'string') return cancelled('invalid-event', state);

  if (validScene.surface !== state.surface) return cancelled('surface-changed', state);
  if (
    validScene.generation < state.generation ||
    (validScene.generation === state.generation && validScene.frame < state.frame)
  ) {
    return cancelled('stale-scene', state);
  }
  if (!withinTimeline(validScene, state.goal.kind)) return cancelled('out-of-bounds', state);

  const liveTarget = validScene.byId.get(state.targetId);
  const targetProblem = checkControlEligibility(validScene, liveTarget);
  if (targetProblem !== null) return cancelled(targetProblem, state);

  const liveLabel = cleanText(liveTarget.label, 160);
  if (!matchesTargetSemantics(state.step, state.goal.kind, liveTarget, liveLabel)) {
    return cancelled('target-changed', state);
  }
  const uniqueResolved =
    state.step === 1
      ? resolveStep1Control(validScene, state.goal.kind)
      : resolveStep2Control(validScene, state.goal.kind);
  if (!uniqueResolved || uniqueResolved.control.id !== liveTarget.id) {
    return cancelled('target-ambiguous', state);
  }
  const liveRect = [...liveTarget.rect];

  if (event.type === 'takeover') {
    if (!parseTakeoverPhrase(event.phrase)) return cancelled('invalid-takeover', state);
    // A step 1 click may already be applying; handing off now could trim twice.
    if (state.awaitingEffect === true) return cancelled('awaiting-effect', state);
    return deepFreeze({
      status: 'handoff-execute',
      completedBy: 'agent-requested',
      step: state.step,
      totalSteps: state.totalSteps,
      goal: { ...state.goal },
      boundTo: {
        generation: validScene.generation,
        frame: validScene.frame,
        surface: validScene.surface,
        targetId: liveTarget.id,
      },
      action: {
        verb: state.goal.kind,
        targetId: liveTarget.id,
      },
      wrongAttempts: state.wrongAttempts,
    });
  }

  if (event.type === 'click') {
    if (!isOpaque(event.controlId)) return cancelled('invalid-event', state);

    if (event.controlId === liveTarget.id) {
      if (state.step === 1) {
        const carry = sessionCarry(state);
        const tl = validScene.timeline;
        const known = carry.startSplit !== null && tl !== null && tl !== undefined;
        const appliedAtStep1 = known && tl.split === carry.startSplit + GOALS[state.goal.kind];
        const unchanged = known && tl.split === carry.startSplit;
        if (known && !appliedAtStep1 && !unchanged) return cancelled('timeline-changed', state);
        if (appliedAtStep1) {
          // The step 1 control applied the trim itself: finish here, never ask for a second click (H9).
          return deepFreeze({
            status: 'completed',
            completedBy: 'user',
            step: 1,
            totalSteps: 1,
            generation: validScene.generation,
            frame: validScene.frame,
            surface: validScene.surface,
            goal: { ...state.goal },
            targetId: liveTarget.id,
            targetLabel: liveLabel,
            targetRect: liveRect,
            wrongAttempts: state.wrongAttempts,
          });
        }
        const nextResolved = resolveStep2Control(validScene, state.goal.kind);
        if (!nextResolved) {
          // No distinct Apply/Confirm control: never re-target the step 1 button as a confirm step.
          if (!unchanged) return cancelled('next-target-unavailable', state);
          const dir = state.goal.kind === 'trim-later' ? 'later' : 'earlier';
          const overlay = buildGuideOverlay(1, state.goal.kind, liveLabel, liveRect);
          return deepFreeze({
            status: 'guiding',
            step: 1,
            totalSteps: 2,
            generation: validScene.generation,
            frame: validScene.frame,
            surface: validScene.surface,
            goal: { ...state.goal },
            targetId: liveTarget.id,
            targetLabel: liveLabel,
            targetRect: liveRect,
            overlay: { ...overlay,
              instruction: `Waiting for the cut to move 6 frames ${dir} after "${liveLabel}". The guide finishes when it does.` },
            wrongAttempts: state.wrongAttempts,
            startSplit: carry.startSplit,
            awaitingEffect: true,
          });
        }
        const nextRect = [...nextResolved.control.rect];
        return deepFreeze({
          status: 'guiding',
          step: 2,
          totalSteps: 2,
          generation: validScene.generation,
          frame: validScene.frame,
          surface: validScene.surface,
          goal: { ...state.goal },
          targetId: nextResolved.control.id,
          targetLabel: nextResolved.label,
          targetRect: nextRect,
          overlay: buildGuideOverlay(2, state.goal.kind, nextResolved.label, nextRect),
          wrongAttempts: state.wrongAttempts,
          ...carry,
        });
      }

      return deepFreeze({
        status: 'completed',
        completedBy: 'user',
        step: 2,
        totalSteps: 2,
        generation: validScene.generation,
        frame: validScene.frame,
        surface: validScene.surface,
        goal: { ...state.goal },
        targetId: liveTarget.id,
        targetLabel: liveLabel,
        targetRect: liveRect,
        wrongAttempts: state.wrongAttempts,
      });
    }

    // Wrong click: never execute or advance; refuse protected controls and re-point spotlight.
    // Only a visible, unprotected label is ever echoed; never a raw controlId (M9).
    const clicked = validScene.byId.get(event.controlId);
    const refusedProtected = Boolean(clicked && (clicked.protected === true || clicked.confidential === true));
    const shownLabel = clicked && !refusedProtected && clicked.visible === true && clicked.inert !== true
      ? cleanText(clicked.label, 160) : null;
    const wrongPhrase = refusedProtected ? 'a protected control' : shownLabel ? `"${shownLabel}"` : 'another control';
    return deepFreeze({
      status: 'recovering',
      step: state.step,
      totalSteps: state.totalSteps,
      generation: validScene.generation,
      frame: validScene.frame,
      surface: validScene.surface,
      goal: { ...state.goal },
      targetId: liveTarget.id,
      targetLabel: liveLabel,
      targetRect: liveRect,
      wrongAttempts: state.wrongAttempts + 1,
      lastWrongId: event.controlId,
      refusedProtected,
      overlay: buildRecoverOverlay(state.step, state.goal.kind, liveLabel, liveRect, wrongPhrase, refusedProtected),
      ...sessionCarry(state),
    });
  }

  return cancelled('invalid-event', state);
}
