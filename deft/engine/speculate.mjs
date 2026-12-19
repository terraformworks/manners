// Track AJ (Wave 16), 14 Dec 2026, Claude Opus 5.5: fixes H6, M2, M3, L3 and L4 from the Track AD audit.
// - H6: an `effect` on a plan or step must be read, navigate or edit-copy. Anything else is refused.
// - M2: the post-state is observed after the prefetch settles, as the last await before executeNext.
// - M3: a throw from observe or applyStep inside a chunk returns 'uncertain' with completedCount.
// - L3: an uncommitted prefetch is always aborted. The signal is passed to every callback.
// - L4: steps and plans are cloned and frozen when validated, so callers cannot change them later.
import { createHash } from 'node:crypto';

const HEX64_RE = /^[0-9a-f]{64}$/;
const SAFE_EFFECTS = new Set(['read', 'navigate', 'edit-copy']);

const isPlainObject = (v) =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));

function canonical(value, depth = 0) {
  if (depth > 8) throw new Error('State is too deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite number in state');
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1));
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key], depth + 1);
    }
    return out;
  }
  throw new Error('Unsupported value in state');
}

/**
 * Canonical SHA-256 state pin matching router.mjs computeScenePin conventions.
 * Passing { scene, timeline } produces the exact same digest as computeScenePin(scene, timeline).
 */
export function computeStatePin(state) {
  return createHash('sha256').update(JSON.stringify(canonical(state))).digest('hex');
}

function tryStatePin(state) {
  try {
    return computeStatePin(state);
  } catch {
    return null;
  }
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

/** Validation-time snapshot: a frozen structured clone, or null if the value cannot be cloned (L4). */
function snapshot(value) {
  try {
    return deepFreeze(structuredClone(value));
  } catch {
    return null;
  }
}

/** H6: an absent effect is allowed. A present effect must be in SAFE_EFFECTS. */
function hasSafeEffect(item) {
  return !Object.hasOwn(item, 'effect') || item.effect === undefined || SAFE_EFFECTS.has(item.effect);
}

function isPlanBoundToPin(plan, expectedPin) {
  if (!isPlainObject(plan)) return false;
  if (plan.protected === true || plan.authorized === false || !hasSafeEffect(plan)) return false;
  const boundPin =
    plan.scenePin ??
    plan.statePin ??
    plan.boundTo?.scenePin ??
    plan.boundTo?.statePin ??
    null;
  return typeof boundPin === 'string' && boundPin === expectedPin;
}

/**
 * Speculates next-step planning concurrently while currentStep executes.
 * Commits executeNext ONLY when actual post-step state pin matches predictedPin
 * AND the prefetched plan is explicitly bound to predictedPin with a safe effect.
 *
 * Observation order (M2):
 * - If the prefetch has already settled when currentStep ends, observeAfter runs once.
 * - If it is still pending, observeAfter runs once at once, so a miss aborts the prefetch early.
 *   After the prefetch settles it runs a second time.
 * - The final observation is the last await before executeNext(plan, actualState, signal).
 * - An uncommitted prefetch is always aborted (L3).
 */
export async function runWithSpeculation({
  currentStep,
  predictedNextState,
  prefetchNext,
  observeAfter,
  executeNext,
  signal,
} = {}) {
  for (const [name, fn] of Object.entries({ currentStep, prefetchNext, observeAfter, executeNext })) {
    if (typeof fn !== 'function') {
      throw new TypeError(`runWithSpeculation requires ${name} function`);
    }
  }

  const predictedPin = tryStatePin(predictedNextState);
  if (!predictedPin) {
    return {
      status: 'speculative-miss',
      discarded: true,
      reason: 'invalid-predicted-state',
      actualPin: null,
      predictedPin: null,
    };
  }

  if (signal?.aborted) {
    return {
      status: 'speculative-miss',
      discarded: true,
      reason: 'aborted',
      actualPin: null,
      predictedPin,
    };
  }

  const prefetchController = new AbortController();
  const onParentAbort = () => prefetchController.abort(signal?.reason);
  signal?.addEventListener?.('abort', onParentAbort, { once: true });

  const prefetchStartedAt = performance.now();
  let rawPrefetch;
  try {
    rawPrefetch = Promise.resolve(prefetchNext(predictedNextState, prefetchController.signal));
  } catch (error) {
    rawPrefetch = Promise.reject(error);
  }
  let prefetchSettled = false;
  const settledPrefetch = rawPrefetch.then(
    (plan) => {
      prefetchSettled = true;
      return { ok: true, plan, endedAt: performance.now() };
    },
    (error) => {
      prefetchSettled = true;
      return { ok: false, error, endedAt: performance.now() };
    },
  );

  const miss = (reason, actualPin) => ({ status: 'speculative-miss', discarded: true, reason, actualPin, predictedPin });
  let committed = false;

  try {
    let stepEndedAt;
    try {
      await currentStep(signal);
      stepEndedAt = performance.now();
    } catch {
      return miss(signal?.aborted ? 'aborted' : 'current-step-failed', null);
    }
    if (signal?.aborted) return miss('aborted', null);

    // M2: a prefetch that is still pending may outlast the screen. Observe now so a miss aborts it early,
    // then observe again below once it settles.
    if (!prefetchSettled) {
      const earlyPin = tryStatePin(await observeAfter(signal));
      if (!earlyPin || earlyPin !== predictedPin) {
        return miss(earlyPin ? 'post-state-mismatch' : 'invalid-actual-state', earlyPin);
      }
    }

    const prefetched = await settledPrefetch;
    if (signal?.aborted) return miss('aborted', null);

    // Final observation: nothing else is awaited between it and executeNext.
    const actualState = await observeAfter(signal);
    const actualPin = tryStatePin(actualState);
    if (!actualPin || actualPin !== predictedPin) {
      return miss(actualPin ? 'post-state-mismatch' : 'invalid-actual-state', actualPin);
    }
    if (signal?.aborted) return miss('aborted', actualPin);

    // H6 + L4: validate a frozen copy of the plan so the prefetcher cannot change it after the check.
    const plan = prefetched.ok && isPlainObject(prefetched.plan) ? snapshot(prefetched.plan) : null;
    if (!plan || !isPlanBoundToPin(plan, predictedPin)) return miss('invalid-prefetched-plan', actualPin);

    const overlapEnd = Math.min(stepEndedAt, prefetched.endedAt);
    const savedPlanningMs = Math.max(0, Math.round((overlapEnd - prefetchStartedAt) * 100) / 100);
    committed = true;
    const result = await executeNext(plan, actualState, signal);

    return {
      status: 'speculative-hit',
      savedPlanningMs,
      predictedPin,
      actualPin,
      result,
    };
  } finally {
    // L3: any path that did not commit, including a throw from observeAfter, stops the prefetch.
    if (!committed) prefetchController.abort(signal?.aborted ? signal.reason : new Error('speculation-not-committed'));
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

function resolveStepPreconditionPin(step) {
  if (typeof step.expectedPin === 'string' && HEX64_RE.test(step.expectedPin)) {
    return step.expectedPin;
  }
  if ('expectedState' in step && step.expectedState !== undefined) {
    return tryStatePin(step.expectedState);
  }
  return null;
}

function isStepProtectedOrUnauthorized(step) {
  return (
    step.protected === true ||
    step.target?.protected === true ||
    step.authorized === false ||
    !hasSafeEffect(step)
  );
}

/**
 * Executes a bounded sequence of verified actions, re-checking each step's exact
 * precondition state pin immediately before dispatch, halting mid-chunk on any drift
 * or abort, and requiring strict batch verification at completion.
 *
 * - Steps are cloned and frozen when validated, and applyStep receives only those copies (L4).
 * - A step whose `effect` is not read, navigate or edit-copy is refused before anything runs (H6).
 * - A throw from observe or applyStep returns status 'uncertain' with completedCount and uncertainAtIndex (M3).
 * - The signal is passed as the last argument to observe(i, signal), applyStep(step, observed, i, signal)
 *   and verifyBatch(finalObserved, signal).
 */
export async function executeActionChunk({
  steps,
  observe,
  applyStep,
  verifyBatch,
  maxChunkSize = 5,
  signal,
} = {}) {
  for (const [name, fn] of Object.entries({ observe, applyStep, verifyBatch })) {
    if (typeof fn !== 'function') {
      throw new TypeError(`executeActionChunk requires ${name} function`);
    }
  }

  if (!Number.isSafeInteger(maxChunkSize) || maxChunkSize < 1) {
    return { status: 'rejected', completedCount: 0, reason: 'invalid-max-chunk-size' };
  }
  const count = Array.isArray(steps) ? steps.length : 0;
  if (count === 0) {
    return { status: 'rejected', completedCount: 0, reason: 'empty-chunk' };
  }
  if (count > maxChunkSize) {
    return { status: 'rejected', completedCount: 0, reason: 'chunk-too-large' };
  }

  const expectedPins = [];
  const frozenSteps = [];
  for (let i = 0; i < count; i++) {
    const original = steps[i];
    // L4: validate and later dispatch one frozen copy, never the caller's mutable object.
    const step = isPlainObject(original) ? snapshot(original) : null;
    if (!step) {
      return { status: 'rejected', completedCount: 0, rejectedAtIndex: i, reason: 'invalid-step' };
    }
    frozenSteps.push(step);
    if (isStepProtectedOrUnauthorized(step)) {
      return {
        status: 'rejected',
        completedCount: 0,
        rejectedAtIndex: i,
        reason: 'protected-or-unauthorized-step',
      };
    }
    const pin = resolveStepPreconditionPin(step);
    if (!pin) {
      return {
        status: 'rejected',
        completedCount: 0,
        rejectedAtIndex: i,
        reason: 'missing-precondition-pin',
      };
    }
    expectedPins.push(pin);
  }

  let completedCount = 0;
  const results = [];
  // M3: a throw partway through still reports how many steps completed and where it stopped.
  const uncertainAt = (index, reason) => ({ status: 'uncertain', completedCount, uncertainAtIndex: index, reason });

  for (let i = 0; i < count; i++) {
    if (signal?.aborted) {
      return { status: 'halted-mid-chunk', completedCount, haltedAtIndex: i, reason: 'aborted' };
    }

    let observed;
    try {
      observed = await observe(i, signal);
    } catch {
      return uncertainAt(i, 'observe-failed');
    }
    if (observed?.protected === true || observed?.locked === true) {
      return { status: 'halted-mid-chunk', completedCount, haltedAtIndex: i, reason: 'protected-state' };
    }

    const actualPin = tryStatePin(observed);
    if (!actualPin) {
      return { status: 'halted-mid-chunk', completedCount, haltedAtIndex: i, reason: 'invalid-observed-state' };
    }
    if (actualPin !== expectedPins[i]) {
      return {
        status: 'halted-mid-chunk',
        completedCount,
        haltedAtIndex: i,
        reason: 'precondition-drift',
        expectedPin: expectedPins[i],
        actualPin,
      };
    }

    if (signal?.aborted) {
      return { status: 'halted-mid-chunk', completedCount, haltedAtIndex: i, reason: 'aborted' };
    }

    let stepResult;
    try {
      stepResult = await applyStep(frozenSteps[i], observed, i, signal);
    } catch {
      // The step may have partly applied. The caller must reconcile from index i.
      return uncertainAt(i, 'apply-failed');
    }
    results.push(stepResult);
    completedCount += 1;
  }

  if (signal?.aborted) {
    return { status: 'halted-mid-chunk', completedCount, haltedAtIndex: count, reason: 'aborted' };
  }

  let finalObserved;
  let verified;
  try {
    finalObserved = await observe(count, signal);
    verified = await verifyBatch(finalObserved, signal);
  } catch {
    verified = false;
  }
  if (verified !== true) {
    return { status: 'uncertain', completedCount, reason: 'batch-verification-failed' };
  }

  return {
    status: 'verified',
    completedCount,
    finalPin: tryStatePin(finalObserved),
    results,
  };
}
