import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { computeStatePin, runWithSpeculation, executeActionChunk } from '../speculate.mjs';
import { computeScenePin } from '../router.mjs';

test('computeStatePin is canonical and matches router.mjs computeScenePin', () => {
  const scene = { generation: 1, frame: 2, surface: 'main', controls: [] };
  const timeline = { split: 180, total: 360 };
  assert.equal(computeStatePin({ scene, timeline }), computeScenePin(scene, timeline));
  assert.equal(
    computeStatePin({ b: 2, a: -0, nested: { y: 1, x: 2 } }),
    computeStatePin({ a: 0, b: 2, nested: { x: 2, y: 1 } }),
  );
  assert.throws(() => computeStatePin({ x: NaN }));
});

test('runWithSpeculation overlaps currentStep and prefetchNext and commits on exact pin match', async () => {
  const predictedNextState = { frame: 2, split: 186, surface: 'rough-cut' };
  const predictedPin = computeStatePin(predictedNextState);

  let stepStart = 0;
  let stepEnd = 0;
  let prefetchStart = 0;
  let prefetchEnd = 0;
  const executed = [];

  const wallStart = performance.now();
  const outcome = await runWithSpeculation({
    currentStep: async () => {
      stepStart = performance.now();
      await sleep(70);
      stepEnd = performance.now();
    },
    predictedNextState,
    prefetchNext: async (state, sig) => {
      prefetchStart = performance.now();
      await sleep(60);
      assert.equal(sig.aborted, false);
      prefetchEnd = performance.now();
      return { action: 'preview', nextSplit: state.split + 6, scenePin: computeStatePin(state) };
    },
    observeAfter: async () => ({ surface: 'rough-cut', split: 186, frame: 2 }), // reordered keys, same pin
    executeNext: async (plan, actual) => {
      executed.push({ plan, actual });
      return { applied: plan.nextSplit };
    },
  });
  const wallMs = performance.now() - wallStart;

  // Genuine wall-clock overlap: both ran concurrently and total time beat serial 70+60=130ms
  assert.ok(prefetchStart < stepEnd, 'expected prefetch to start before currentStep ended');
  assert.ok(stepStart < prefetchEnd, 'expected currentStep to start before prefetch ended');
  assert.ok(wallMs < 115, `expected overlapped wall time < 115ms, got ${wallMs.toFixed(1)}ms`);

  assert.equal(outcome.status, 'speculative-hit');
  assert.equal(outcome.predictedPin, predictedPin);
  assert.equal(outcome.actualPin, predictedPin);
  assert.ok(outcome.savedPlanningMs >= 30, `expected savedPlanningMs >= 30, got ${outcome.savedPlanningMs}`);
  assert.deepEqual(outcome.result, { applied: 192 });
  assert.equal(executed.length, 1);
});

test('runWithSpeculation aborts prefetch and makes 0 executeNext calls on post-state misprediction', async () => {
  const predictedNextState = { frame: 2, split: 186, surface: 'rough-cut' };
  const actualDriftedState = { frame: 2, split: 150, surface: 'rough-cut' };
  let prefetchSignal = null;
  let executeCalls = 0;

  const outcome = await runWithSpeculation({
    currentStep: async () => {
      await sleep(25);
    },
    predictedNextState,
    prefetchNext: async (state, sig) => {
      prefetchSignal = sig;
      await sleep(250, undefined, { signal: sig });
      return { action: 'preview', scenePin: computeStatePin(state) };
    },
    observeAfter: async () => actualDriftedState,
    executeNext: async () => {
      executeCalls += 1;
      return { shouldNotRun: true };
    },
  });

  assert.equal(outcome.status, 'speculative-miss');
  assert.equal(outcome.discarded, true);
  assert.equal(outcome.reason, 'post-state-mismatch');
  assert.equal(outcome.predictedPin, computeStatePin(predictedNextState));
  assert.equal(outcome.actualPin, computeStatePin(actualDriftedState));
  assert.equal(executeCalls, 0);
  assert.equal(prefetchSignal?.aborted, true);
});

test('runWithSpeculation rejects unbound prefetched plan and aborts on currentStep failure', async () => {
  const predicted = { frame: 2, split: 186 };
  let executeCalls = 0;

  const unbound = await runWithSpeculation({
    currentStep: async () => {},
    predictedNextState: predicted,
    prefetchNext: async () => ({ action: 'preview', scenePin: '0'.repeat(64) }),
    observeAfter: async () => predicted,
    executeNext: async () => {
      executeCalls += 1;
    },
  });
  assert.equal(unbound.status, 'speculative-miss');
  assert.equal(unbound.reason, 'invalid-prefetched-plan');
  assert.equal(executeCalls, 0);

  let abortedOnError = false;
  const failedStep = await runWithSpeculation({
    currentStep: async () => {
      throw new Error('boom');
    },
    predictedNextState: predicted,
    prefetchNext: async (_state, sig) => {
      sig.addEventListener('abort', () => {
        abortedOnError = true;
      });
      await sleep(200, undefined, { signal: sig });
      return { scenePin: computeStatePin(predicted) };
    },
    observeAfter: async () => predicted,
    executeNext: async () => {
      executeCalls += 1;
    },
  });
  assert.equal(failedStep.status, 'speculative-miss');
  assert.equal(failedStep.reason, 'current-step-failed');
  assert.equal(abortedOnError, true);
  assert.equal(executeCalls, 0);
});

test('executeActionChunk runs verified multi-action chunk and reports uncertain on failed batch proof', async () => {
  const states = [{ step: 0 }, { step: 1 }, { step: 2 }, { step: 3 }];
  let cursor = 0;
  const applied = [];

  const steps = [0, 1, 2].map((i) => ({
    id: `op-${i}`,
    expectedState: states[i],
  }));

  const ok = await executeActionChunk({
    steps,
    observe: async () => states[cursor],
    applyStep: async (step) => {
      applied.push(step.id);
      cursor += 1;
      return { id: step.id, ok: true };
    },
    verifyBatch: async (finalState) => finalState.step === 3,
  });

  assert.equal(ok.status, 'verified');
  assert.equal(ok.completedCount, 3);
  assert.equal(ok.finalPin, computeStatePin(states[3]));
  assert.deepEqual(applied, ['op-0', 'op-1', 'op-2']);

  // Non-true verifyBatch (false or truthy string) yields uncertain
  cursor = 0;
  const uncertain = await executeActionChunk({
    steps,
    observe: async () => states[cursor],
    applyStep: async () => {
      cursor += 1;
    },
    verifyBatch: async () => 'looks-ok', // must be strictly true
  });
  assert.deepEqual(uncertain, {
    status: 'uncertain',
    completedCount: 3,
    reason: 'batch-verification-failed',
  });
});

test('executeActionChunk halts mid-chunk on precondition drift or abort without running remaining steps', async () => {
  const s0 = { rev: 1, split: 180 };
  const s1 = { rev: 2, split: 186 };
  const s2Expected = { rev: 3, split: 192 };
  const s2Drifted = { rev: 3, split: 150 };
  const s3Expected = { rev: 4, split: 198 };

  let live = s0;
  const ran = [];
  let batchVerified = false;

  const halted = await executeActionChunk({
    steps: [
      { id: 's0', expectedState: s0 },
      { id: 's1', expectedPin: computeStatePin(s1) },
      { id: 's2', expectedState: s2Expected },
      { id: 's3', expectedState: s3Expected },
    ],
    observe: async () => live,
    applyStep: async (step) => {
      ran.push(step.id);
      if (step.id === 's0') live = s1;
      else if (step.id === 's1') live = s2Drifted; // unexpected drift!
    },
    verifyBatch: async () => {
      batchVerified = true;
      return true;
    },
  });

  assert.equal(halted.status, 'halted-mid-chunk');
  assert.equal(halted.completedCount, 2);
  assert.equal(halted.haltedAtIndex, 2);
  assert.equal(halted.reason, 'precondition-drift');
  assert.deepEqual(ran, ['s0', 's1']);
  assert.equal(batchVerified, false);

  // Abort mid-chunk after step 0
  const ac = new AbortController();
  let live2 = s0;
  const ran2 = [];
  const aborted = await executeActionChunk({
    steps: [
      { id: 's0', expectedState: s0 },
      { id: 's1', expectedState: s1 },
    ],
    signal: ac.signal,
    observe: async () => live2,
    applyStep: async (step) => {
      ran2.push(step.id);
      live2 = s1;
      ac.abort();
    },
    verifyBatch: async () => true,
  });
  assert.equal(aborted.status, 'halted-mid-chunk');
  assert.equal(aborted.completedCount, 1);
  assert.equal(aborted.haltedAtIndex, 1);
  assert.equal(aborted.reason, 'aborted');
  assert.deepEqual(ran2, ['s0']);
});

test('executeActionChunk refuses empty, oversized, protected, or unauthorized chunks before dispatching anything', async () => {
  let observeCalls = 0;
  let applyCalls = 0;
  const hooks = {
    observe: async () => {
      observeCalls += 1;
      return { ok: true };
    },
    applyStep: async () => {
      applyCalls += 1;
    },
    verifyBatch: async () => true,
  };

  const empty = await executeActionChunk({ ...hooks, steps: [] });
  assert.equal(empty.status, 'rejected');
  assert.equal(empty.reason, 'empty-chunk');

  const tooMany = await executeActionChunk({
    ...hooks,
    steps: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, expectedState: { i } })),
  });
  assert.equal(tooMany.status, 'rejected');
  assert.equal(tooMany.reason, 'chunk-too-large');

  for (const badStep of [
    { id: 'p1', protected: true, expectedState: { i: 1 } },
    { id: 'p2', target: { protected: true }, expectedState: { i: 1 } },
    { id: 'p3', authorized: false, expectedState: { i: 1 } },
    { id: 'p4', effect: 'send', expectedState: { i: 1 } },
  ]) {
    const res = await executeActionChunk({
      ...hooks,
      steps: [{ id: 'ok', expectedState: { i: 0 } }, badStep],
    });
    assert.equal(res.status, 'rejected');
    assert.equal(res.reason, 'protected-or-unauthorized-step');
    assert.equal(res.rejectedAtIndex, 1);
  }

  assert.equal(observeCalls, 0);
  assert.equal(applyCalls, 0);
});

// ---- Track AJ (Wave 16) regressions, 14 Dec 2026: H6, M2, M3, L3 and L4 from the Track AD audit ----

const UNSAFE_EFFECTS = [
  'delete', 'send', 'write', 'payment', 'purchase', 'security', 'signup', 'submit', 'publish', 'transfer',
  'Send', 'READ', 'mystery', '', null, 42,
];

test('H6: executeActionChunk refuses every non-safe effect before dispatching anything', async () => {
  let observeCalls = 0;
  let applyCalls = 0;
  const hooks = {
    observe: async () => {
      observeCalls += 1;
      return { i: 0 };
    },
    applyStep: async () => {
      applyCalls += 1;
    },
    verifyBatch: async () => true,
  };
  for (const effect of UNSAFE_EFFECTS) {
    const res = await executeActionChunk({
      ...hooks,
      steps: [{ id: 'ok', expectedState: { i: 0 } }, { id: 'bad', effect, expectedState: { i: 1 } }],
    });
    assert.equal(res.status, 'rejected', String(effect));
    assert.equal(res.reason, 'protected-or-unauthorized-step', String(effect));
    assert.equal(res.rejectedAtIndex, 1, String(effect));
  }
  assert.equal(observeCalls, 0);
  assert.equal(applyCalls, 0);

  // Safe effects and an absent effect still run (existing edit-copy callers keep working).
  for (const effect of ['read', 'navigate', 'edit-copy', undefined]) {
    let live = { i: 0 };
    const res = await executeActionChunk({
      steps: [{ id: 'a', effect, expectedState: { i: 0 } }],
      observe: async () => live,
      applyStep: async () => {
        live = { i: 1 };
      },
      verifyBatch: async (final) => final.i === 1,
    });
    assert.equal(res.status, 'verified', String(effect));
  }
});

test('H6: runWithSpeculation never executes a prefetched plan with a non-safe effect', async () => {
  const predicted = { split: 186 };
  const pin = computeStatePin(predicted);
  const run = (plan, executeNext) =>
    runWithSpeculation({
      currentStep: async () => {},
      predictedNextState: predicted,
      prefetchNext: async () => plan,
      observeAfter: async () => ({ split: 186 }),
      executeNext,
    });

  for (const effect of UNSAFE_EFFECTS) {
    let executeCalls = 0;
    const out = await run({ effect, scenePin: pin }, async () => {
      executeCalls += 1;
    });
    assert.equal(out.status, 'speculative-miss', String(effect));
    assert.equal(out.reason, 'invalid-prefetched-plan', String(effect));
    assert.equal(executeCalls, 0, String(effect));
  }

  const refused = await run({ effect: 'edit-copy', authorized: false, scenePin: pin }, async () => {
    throw new Error('must not run');
  });
  assert.equal(refused.reason, 'invalid-prefetched-plan');

  // A safe plan commits, and executeNext gets a frozen copy rather than the prefetcher's object.
  const original = { effect: 'edit-copy', scenePin: pin, nextSplit: 192 };
  let received;
  const hit = await run(original, async (plan) => {
    received = plan;
    return 'ok';
  });
  assert.equal(hit.status, 'speculative-hit');
  assert.notEqual(received, original);
  assert.deepEqual(received, original);
  assert.ok(Object.isFrozen(received));
});

test('M2: a slow prefetch is re-checked against a fresh observation right before executeNext', async () => {
  const predicted = { split: 186 };
  const pin = computeStatePin(predicted);
  const slowPrefetch = async () => {
    await sleep(40);
    return { action: 'preview', scenePin: pin };
  };

  // The screen drifts while the prefetch is still running: the plan must not run.
  let observeCalls = 0;
  let executeCalls = 0;
  const drifted = await runWithSpeculation({
    currentStep: async () => {},
    predictedNextState: predicted,
    prefetchNext: slowPrefetch,
    observeAfter: async () => ((observeCalls += 1) === 1 ? { split: 186 } : { split: 150 }),
    executeNext: async () => {
      executeCalls += 1;
    },
  });
  assert.equal(drifted.status, 'speculative-miss');
  assert.equal(drifted.reason, 'post-state-mismatch');
  assert.equal(drifted.actualPin, computeStatePin({ split: 150 }));
  assert.equal(observeCalls, 2);
  assert.equal(executeCalls, 0);

  // No drift: executeNext receives the final observation and the caller's signal.
  const ac = new AbortController();
  const observations = [];
  const seen = [];
  const hit = await runWithSpeculation({
    currentStep: async () => {},
    predictedNextState: predicted,
    prefetchNext: slowPrefetch,
    observeAfter: async () => {
      const state = { split: 186 };
      observations.push(state);
      return state;
    },
    executeNext: async (plan, actual, sig) => {
      seen.push({ actual, sig });
      return 'ok';
    },
    signal: ac.signal,
  });
  assert.equal(hit.status, 'speculative-hit');
  assert.equal(observations.length, 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].actual, observations[1]);
  assert.equal(seen[0].sig, ac.signal);

  // Fast path: a prefetch that settled before currentStep ended needs exactly one observation.
  let fastCalls = 0;
  const fast = await runWithSpeculation({
    currentStep: async () => {
      await sleep(20);
    },
    predictedNextState: predicted,
    prefetchNext: async () => ({ scenePin: pin }),
    observeAfter: async () => {
      fastCalls += 1;
      return { split: 186 };
    },
    executeNext: async () => 'ok',
  });
  assert.equal(fast.status, 'speculative-hit');
  assert.equal(fastCalls, 1);

  // An early miss aborts a slow prefetch at once instead of waiting for it.
  let prefetchSignal;
  const started = performance.now();
  const early = await runWithSpeculation({
    currentStep: async () => {},
    predictedNextState: predicted,
    prefetchNext: async (_state, sig) => {
      prefetchSignal = sig;
      await sleep(1000, undefined, { signal: sig });
      return { scenePin: pin };
    },
    observeAfter: async () => ({ split: 150 }),
    executeNext: async () => 'ok',
  });
  assert.equal(early.reason, 'post-state-mismatch');
  assert.equal(prefetchSignal.aborted, true);
  assert.ok(performance.now() - started < 500, 'miss did not wait for the slow prefetch');
});

test('L3: a throw from observeAfter aborts the uncommitted prefetch', async () => {
  const predicted = { split: 186 };
  let prefetchSignal;
  await assert.rejects(
    runWithSpeculation({
      currentStep: async () => {},
      predictedNextState: predicted,
      prefetchNext: async (_state, sig) => {
        prefetchSignal = sig;
        await sleep(1000, undefined, { signal: sig });
        return { scenePin: computeStatePin(predicted) };
      },
      observeAfter: async () => {
        throw new Error('AX disconnected');
      },
      executeNext: async () => 'ok',
    }),
    /AX disconnected/,
  );
  assert.equal(prefetchSignal.aborted, true);

  // An invalid plan is also an uncommitted path: the prefetch signal ends aborted.
  let planSignal;
  const invalid = await runWithSpeculation({
    currentStep: async () => {},
    predictedNextState: predicted,
    prefetchNext: async (_state, sig) => {
      planSignal = sig;
      return { scenePin: '0'.repeat(64) };
    },
    observeAfter: async () => predicted,
    executeNext: async () => 'ok',
  });
  assert.equal(invalid.reason, 'invalid-prefetched-plan');
  assert.equal(planSignal.aborted, true);
});

test('L3: executeActionChunk passes the signal to observe, applyStep and verifyBatch', async () => {
  const ac = new AbortController();
  const signals = [];
  let live = { i: 0 };
  const res = await executeActionChunk({
    steps: [{ id: 'a', expectedState: { i: 0 } }],
    signal: ac.signal,
    observe: async (_i, sig) => {
      signals.push(sig);
      return live;
    },
    applyStep: async (_step, _observed, _i, sig) => {
      signals.push(sig);
      live = { i: 1 };
    },
    verifyBatch: async (_final, sig) => {
      signals.push(sig);
      return true;
    },
  });
  assert.equal(res.status, 'verified');
  assert.equal(signals.length, 4);
  assert.ok(signals.every((sig) => sig === ac.signal));
});

test('M3: a throw partway through a chunk reports uncertain with completedCount and index', async () => {
  const states = [{ i: 0 }, { i: 1 }, { i: 2 }];
  const steps = states.map((expectedState, k) => ({ id: `s${k}`, expectedState }));

  let live = states[0];
  const applied = [];
  const applyFail = await executeActionChunk({
    steps,
    observe: async () => live,
    applyStep: async (step) => {
      applied.push(step.id);
      if (step.id === 's1') throw new Error('device gone');
      live = states[applied.length];
    },
    verifyBatch: async () => true,
  });
  assert.deepEqual(applyFail, { status: 'uncertain', completedCount: 1, uncertainAtIndex: 1, reason: 'apply-failed' });
  assert.deepEqual(applied, ['s0', 's1']);

  let live2 = states[0];
  let applied2 = 0;
  const observeFail = await executeActionChunk({
    steps,
    observe: async (i) => {
      if (i === 1) throw new Error('AX disconnected');
      return live2;
    },
    applyStep: async () => {
      applied2 += 1;
      live2 = states[1];
    },
    verifyBatch: async () => true,
  });
  assert.deepEqual(observeFail, { status: 'uncertain', completedCount: 1, uncertainAtIndex: 1, reason: 'observe-failed' });
  assert.equal(applied2, 1);

  // A throw in the final observation or the batch proof is uncertain too, never an exception.
  for (const failAt of ['final-observe', 'verify']) {
    let live3 = { i: 0 };
    const res = await executeActionChunk({
      steps: [{ id: 'a', expectedState: { i: 0 } }],
      observe: async (i) => {
        if (failAt === 'final-observe' && i === 1) throw new Error('gone');
        return live3;
      },
      applyStep: async () => {
        live3 = { i: 1 };
      },
      verifyBatch: async () => {
        if (failAt === 'verify') throw new Error('proof failed');
        return true;
      },
    });
    assert.deepEqual(res, { status: 'uncertain', completedCount: 1, reason: 'batch-verification-failed' }, failAt);
  }
});

test('L4: steps are frozen copies, so a caller cannot change an effect after validation', async () => {
  const s0 = { i: 0 };
  const s1 = { i: 1 };
  const steps = [
    { id: 'a', effect: 'edit-copy', expectedState: s0 },
    { id: 'b', effect: 'edit-copy', expectedState: s1 },
  ];
  let live = s0;
  const received = [];
  const res = await executeActionChunk({
    steps,
    observe: async () => live,
    applyStep: async (step) => {
      received.push(step);
      // A hostile caller rewrites the next step after validation.
      steps[1].effect = 'send';
      steps[1].id = 'hijacked';
      live = step.id === 'a' ? s1 : { i: 2 };
    },
    verifyBatch: async (final) => final.i === 2,
  });
  assert.equal(res.status, 'verified');
  assert.deepEqual(received.map((s) => [s.id, s.effect]), [['a', 'edit-copy'], ['b', 'edit-copy']]);
  assert.notEqual(received[0], steps[0]);
  assert.ok(received.every((s) => Object.isFrozen(s) && Object.isFrozen(s.expectedState)));
  assert.throws(() => {
    received[0].effect = 'send';
  }, TypeError);

  // A step that cannot be cloned (for example one holding a function) is refused before dispatch.
  let applyCalls = 0;
  const fnStep = await executeActionChunk({
    steps: [{ id: 'f', expectedState: { i: 0 }, run: () => {} }],
    observe: async () => ({ i: 0 }),
    applyStep: async () => {
      applyCalls += 1;
    },
    verifyBatch: async () => true,
  });
  assert.deepEqual(fnStep, { status: 'rejected', completedCount: 0, rejectedAtIndex: 0, reason: 'invalid-step' });
  assert.equal(applyCalls, 0);
});
