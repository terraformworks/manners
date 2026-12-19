import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuideSession, observeUserAction } from '../browser/guide.mjs';

function makeControl(overrides) {
  return {
    id: 'ctrl-default',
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

function makeScene(overrides = {}) {
  return {
    generation: 1,
    frame: 10,
    surface: 'cutroom',
    timeline: { split: 180, total: 360, fps: 30, revision: 0 },
    controls: [
      makeControl({ id: 'rnd-plan-later', label: 'Preview +6 frames', rect: [200, 120, 140, 40] }),
      makeControl({ id: 'rnd-apply-later', label: 'Apply +6 frames', rect: [360, 120, 140, 40], enabled: false }),
      makeControl({ id: 'rnd-trim-earlier', label: 'Trim -6 frames', rect: [40, 120, 140, 40] }),
      makeControl({ id: 'rnd-reset', label: 'Reset Cut', rect: [520, 120, 100, 40] }),
      makeControl({ id: 'rnd-secret', label: 'Account Password', rect: [640, 120, 140, 40], protected: true }),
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

test('createGuideSession resolves dynamic target with spotlight, arrow, and ghost cursor', () => {
  const scene = makeScene();
  const goal = { kind: 'trim-later', request: 'Move the cut 6 frames later' };
  const sceneSnap = structuredClone(scene);
  const goalSnap = structuredClone(goal);

  const session = createGuideSession(scene, goal);
  assert.ok(session);
  assert.equal(session.status, 'guiding');
  assert.equal(session.step, 1);
  assert.equal(session.totalSteps, 2);
  assert.equal(session.generation, 1);
  assert.equal(session.frame, 10);
  assert.equal(session.surface, 'cutroom');
  assert.equal(session.targetId, 'rnd-plan-later');
  assert.equal(session.targetLabel, 'Preview +6 frames');
  assert.deepEqual(session.targetRect, [200, 120, 140, 40]);
  assert.equal(session.wrongAttempts, 0);

  assert.equal(session.overlay.mode, 'guide');
  assert.deepEqual(session.overlay.spotlight, [200, 120, 140, 40]);
  assert.deepEqual(session.overlay.ghostCursor, { x: 270, y: 140 });
  assert.deepEqual(session.overlay.arrow.to, { x: 270, y: 140 });
  assert.ok(Number.isFinite(session.overlay.arrow.from.x) && session.overlay.arrow.from.x >= 0);
  assert.ok(Number.isFinite(session.overlay.arrow.from.y) && session.overlay.arrow.from.y >= 0);
  assert.match(session.overlay.instruction, /Preview \+6 frames/);
  assert.ok(session.overlay.hint.length > 0);

  assertDeepFrozen(session);
  assert.deepEqual(scene, sceneSnap);
  assert.deepEqual(goal, goalSnap);
});

test('createGuideSession fails closed on invalid scenes, goals, occlusion, protection, and ambiguity', () => {
  const base = makeScene();

  // Unknown, missing, or unsafe goals
  assert.equal(createGuideSession(base, null), null);
  assert.equal(createGuideSession(base, { kind: 'trim-12' }), null);
  assert.equal(createGuideSession(base, { kind: 'trim-later', request: 'Move\x00later' }), null);
  assert.equal(createGuideSession(base, { kind: 'trim-later', request: '   ' }), null);

  // Invalid scene metadata and duplicate control IDs
  assert.equal(createGuideSession(makeScene({ frame: 0 }), { kind: 'trim-later' }), null);
  assert.equal(createGuideSession(makeScene({ generation: -1 }), { kind: 'trim-later' }), null);
  assert.equal(createGuideSession(makeScene({ surface: '' }), { kind: 'trim-later' }), null);
  assert.equal(
    createGuideSession(
      makeScene({ controls: [makeControl({ id: 'dup', label: 'Trim +6' }), makeControl({ id: 'dup', label: 'Reset' })] }),
      { kind: 'trim-later' },
    ),
    null,
  );

  // Protected, hidden, disabled, wrong-surface, or zero-area target
  for (const patch of [
    { protected: true },
    { visible: false },
    { enabled: false },
    { surface: 'other-window' },
    { rect: [200, 120, 0, 40] },
  ]) {
    const s = makeScene({
      controls: [makeControl({ id: 'x1', label: 'Trim +6 frames', ...patch })],
    });
    assert.equal(createGuideSession(s, { kind: 'trim-later' }), null);
  }

  // Center-occluded target refused, while non-visible overlay does not occlude
  const occluded = makeScene({
    controls: [
      makeControl({ id: 'x1', label: 'Trim +6 frames', rect: [200, 120, 100, 40] }),
      makeControl({ id: 'modal', label: 'Modal', rect: [210, 110, 80, 60], visible: true }),
    ],
  });
  assert.equal(createGuideSession(occluded, { kind: 'trim-later' }), null);

  const invisibleOverlay = makeScene({
    controls: [
      makeControl({ id: 'x1', label: 'Trim +6 frames', rect: [200, 120, 100, 40] }),
      makeControl({ id: 'modal', label: 'Modal', rect: [210, 110, 80, 60], visible: false }),
    ],
  });
  assert.equal(createGuideSession(invisibleOverlay, { kind: 'trim-later' })?.targetId, 'x1');

  // Ambiguous duplicate directional controls refused
  const ambiguous = makeScene({
    controls: [
      makeControl({ id: 'a', label: 'Trim +6 frames', rect: [10, 10, 100, 40] }),
      makeControl({ id: 'b', label: 'Move cut 6 frames later', rect: [140, 10, 100, 40] }),
    ],
  });
  assert.equal(createGuideSession(ambiguous, { kind: 'trim-later' }), null);

  // Out-of-bounds timeline rejected
  const atEdge = makeScene({ timeline: { split: 356, total: 360, fps: 30, revision: 0 } });
  assert.equal(createGuideSession(atEdge, { kind: 'trim-later' }), null);
});

test('user completes two-step Preview -> Apply flow and single-control earlier flow', () => {
  const s1 = makeScene();
  const g1 = createGuideSession(s1, { kind: 'trim-later' });
  assert.equal(g1.targetId, 'rnd-plan-later');

  // After step 1 click, Apply +6 becomes enabled for step 2
  const s2 = makeScene({
    frame: 11,
    controls: s1.controls.map((c) => (c.id === 'rnd-apply-later' ? { ...c, enabled: true } : c)),
  });
  const g2 = observeUserAction(g1, s2, { type: 'click', controlId: 'rnd-plan-later' });
  assert.equal(g2.status, 'guiding');
  assert.equal(g2.step, 2);
  assert.equal(g2.frame, 11);
  assert.equal(g2.targetId, 'rnd-apply-later');
  assert.deepEqual(g2.overlay.spotlight, [360, 120, 140, 40]);
  assertDeepFrozen(g2);

  // Step 2 click completes under user control
  const s3 = makeScene({ frame: 12, controls: s2.controls });
  const done = observeUserAction(g2, s3, { type: 'click', controlId: 'rnd-apply-later' });
  assert.equal(done.status, 'completed');
  assert.equal(done.completedBy, 'user');
  assert.equal(done.step, 2);
  assert.equal(done.targetId, 'rnd-apply-later');
  assert.equal(done.wrongAttempts, 0);
  assertDeepFrozen(done);

  // A single direct-trim control that applied on the first click finishes at step 1 (H9).
  const earlier1 = createGuideSession(s1, { kind: 'trim-earlier' });
  assert.equal(earlier1.targetId, 'rnd-trim-earlier');
  assert.equal(earlier1.startSplit, 180);
  const earlierDone = observeUserAction(
    earlier1,
    makeScene({ frame: 11, timeline: { split: 174, total: 360, fps: 30, revision: 1 } }),
    { type: 'click', controlId: 'rnd-trim-earlier' },
  );
  assert.equal(earlierDone.status, 'completed');
  assert.equal(earlierDone.completedBy, 'user');
  assert.equal(earlierDone.step, 1);
  assert.equal(earlierDone.targetId, 'rnd-trim-earlier');
});

test('wrong-click recovery re-points spotlight, refuses protected controls, and allows retry success', () => {
  const s1 = makeScene();
  const g1 = createGuideSession(s1, { kind: 'trim-later' });

  // Wrong click on Reset (target also shifted slightly in layout)
  const s2 = makeScene({
    frame: 11,
    controls: s1.controls.map((c) =>
      c.id === 'rnd-plan-later' ? { ...c, rect: [212, 124, 140, 40] } : c,
    ),
  });
  const rec1 = observeUserAction(g1, s2, { type: 'click', controlId: 'rnd-reset' });
  assert.equal(rec1.status, 'recovering');
  assert.equal(rec1.step, 1);
  assert.equal(rec1.wrongAttempts, 1);
  assert.equal(rec1.lastWrongId, 'rnd-reset');
  assert.equal(rec1.refusedProtected, false);
  assert.equal(rec1.overlay.mode, 'guide-recover');
  assert.deepEqual(rec1.overlay.spotlight, [212, 124, 140, 40]);
  assert.match(rec1.overlay.warning, /Reset Cut/);
  assert.match(rec1.overlay.correctionHint, /Preview \+6 frames/);
  assertDeepFrozen(rec1);

  // Clicking a protected control is explicitly refused and never advances
  const s3 = makeScene({ frame: 12, controls: s2.controls });
  const rec2 = observeUserAction(rec1, s3, { type: 'click', controlId: 'rnd-secret' });
  assert.equal(rec2.status, 'recovering');
  assert.equal(rec2.step, 1);
  assert.equal(rec2.wrongAttempts, 2);
  assert.equal(rec2.lastWrongId, 'rnd-secret');
  assert.equal(rec2.refusedProtected, true);
  assert.equal(rec2.overlay.mode, 'guide-recover');
  assert.match(rec2.overlay.warning, /protected/i);
  assertDeepFrozen(rec2);

  // Clicking the right target recovers cleanly and advances to step 2
  const s4 = makeScene({
    frame: 13,
    controls: s3.controls.map((c) => (c.id === 'rnd-apply-later' ? { ...c, enabled: true } : c)),
  });
  const g2 = observeUserAction(rec2, s4, { type: 'click', controlId: 'rnd-plan-later' });
  assert.equal(g2.status, 'guiding');
  assert.equal(g2.step, 2);
  assert.equal(g2.targetId, 'rnd-apply-later');
  assert.equal(g2.wrongAttempts, 2);

  const done = observeUserAction(g2, makeScene({ frame: 14, controls: s4.controls }), {
    type: 'click',
    controlId: 'rnd-apply-later',
  });
  assert.equal(done.status, 'completed');
  assert.equal(done.completedBy, 'user');
  assert.equal(done.wrongAttempts, 2);
});

test('seamless "you do the rest" Guide -> Execute handoff binds to live generation and frame', () => {
  const s1 = makeScene();
  const g1 = createGuideSession(s1, { kind: 'trim-later' });
  const s2 = makeScene({
    generation: 2,
    frame: 25,
    controls: s1.controls.map((c) => (c.id === 'rnd-apply-later' ? { ...c, enabled: true } : c)),
  });
  const g2 = observeUserAction(g1, s2, { type: 'click', controlId: 'rnd-plan-later' });
  assert.equal(g2.step, 2);
  assert.equal(g2.targetId, 'rnd-apply-later');

  for (const phrase of ['you do the rest', 'Do the rest!', 'Take over.']) {
    const s3 = makeScene({ generation: 2, frame: 30, controls: s2.controls });
    const handoff = observeUserAction(g2, s3, { type: 'takeover', phrase });
    assert.equal(handoff.status, 'handoff-execute');
    assert.equal(handoff.completedBy, 'agent-requested');
    assert.deepEqual(handoff.boundTo, {
      generation: 2,
      frame: 30,
      surface: 'cutroom',
      targetId: 'rnd-apply-later',
    });
    assert.deepEqual(handoff.action, {
      verb: 'trim-later',
      targetId: 'rnd-apply-later',
    });
    assertDeepFrozen(handoff);
  }

  // Ambiguous, negated, or control-char takeover phrases fail closed
  for (const badPhrase of ["don't take over", 'maybe', '', 'you do the rest\x00']) {
    const res = observeUserAction(g2, makeScene({ generation: 2, frame: 31, controls: s2.controls }), {
      type: 'takeover',
      phrase: badPhrase,
    });
    assert.equal(res.status, 'cancelled');
    assert.equal(res.reason, 'invalid-takeover');
  }
});

test('scene drift, occlusion, target protection, ambiguity, and tampered state cancel fail-closed', () => {
  const s1 = makeScene();
  const g1 = createGuideSession(s1, { kind: 'trim-later' });

  // Target disappears
  const missing = observeUserAction(
    g1,
    makeScene({ frame: 11, controls: s1.controls.filter((c) => c.id !== 'rnd-plan-later') }),
    { type: 'click', controlId: 'rnd-plan-later' },
  );
  assert.equal(missing.status, 'cancelled');
  assert.equal(missing.reason, 'target-missing');

  // Target becomes protected
  const becameProtected = observeUserAction(
    g1,
    makeScene({
      frame: 11,
      controls: s1.controls.map((c) => (c.id === 'rnd-plan-later' ? { ...c, protected: true } : c)),
    }),
    { type: 'click', controlId: 'rnd-plan-later' },
  );
  assert.equal(becameProtected.status, 'cancelled');
  assert.equal(becameProtected.reason, 'target-protected');

  // Target becomes disabled
  const disabled = observeUserAction(
    g1,
    makeScene({
      frame: 11,
      controls: s1.controls.map((c) => (c.id === 'rnd-plan-later' ? { ...c, enabled: false } : c)),
    }),
    { type: 'takeover', phrase: 'you do the rest' },
  );
  assert.equal(disabled.status, 'cancelled');
  assert.equal(disabled.reason, 'target-disabled');

  // Target becomes center-occluded by a popup before takeover
  const occluded = observeUserAction(
    g1,
    makeScene({
      frame: 11,
      controls: [
        ...s1.controls,
        makeControl({ id: 'popup', label: 'Alert', rect: [220, 110, 100, 60] }),
      ],
    }),
    { type: 'takeover', phrase: 'you do the rest' },
  );
  assert.equal(occluded.status, 'cancelled');
  assert.equal(occluded.reason, 'target-occluded');

  // Duplicate confusable control injected before takeover cancels fail-closed
  const duplicated = observeUserAction(
    g1,
    makeScene({
      frame: 11,
      controls: [
        ...s1.controls,
        makeControl({ id: 'evil-clone', label: 'Preview +6 frames', rect: [20, 260, 140, 40] }),
      ],
    }),
    { type: 'takeover', phrase: 'you do the rest' },
  );
  assert.equal(duplicated.status, 'cancelled');
  assert.equal(duplicated.reason, 'target-ambiguous');

  // Surface change, stale frame, label mutation, and tampered/terminal state all fail closed
  const wrongSurface = observeUserAction(g1, makeScene({ frame: 11, surface: 'settings' }), {
    type: 'click',
    controlId: 'rnd-plan-later',
  });
  assert.equal(wrongSurface.status, 'cancelled');
  assert.equal(wrongSurface.reason, 'surface-changed');

  const staleFrame = observeUserAction(g1, makeScene({ frame: 9 }), {
    type: 'click',
    controlId: 'rnd-plan-later',
  });
  assert.equal(staleFrame.status, 'cancelled');
  assert.equal(staleFrame.reason, 'stale-scene');

  const labelChanged = observeUserAction(
    g1,
    makeScene({
      frame: 11,
      controls: s1.controls.map((c) => (c.id === 'rnd-plan-later' ? { ...c, label: 'Delete All' } : c)),
    }),
    { type: 'click', controlId: 'rnd-plan-later' },
  );
  assert.equal(labelChanged.status, 'cancelled');
  assert.equal(labelChanged.reason, 'target-changed');

  const tamperedState = observeUserAction({ ...g1, status: 'completed' }, makeScene({ frame: 11 }), {
    type: 'click',
    controlId: 'rnd-plan-later',
  });
  assert.equal(tamperedState.status, 'cancelled');
  assert.equal(tamperedState.reason, 'invalid-state');
  assertDeepFrozen(tamperedState);
});

// ---- Wave 16 security regressions (cross-provider audits, 14 Dec 2026) ----

const single = (label, extra = {}) => makeScene({ controls: [makeControl({ id: 'only', label, rect: [200, 120, 140, 40], ...extra })] });

test('H8: audio, gain, volume and time-unit labels are never cut-trim targets', () => {
  for (const label of ['Gain −6 dB', 'Audio +6 dB', 'Move cut +6 seconds', 'Nudge +6 s', 'A1 +6 frames', 'Music +6 frames',
    'Soundtrack later +6', 'Volume +6', 'Bed −6 frames', 'Trim +6 ms', 'Shift +6 secs', 'Subtle +6f', 'Guide: Trim +6f',
    'Preview +6 fra​mes']) {
    for (const kind of ['trim-later', 'trim-earlier']) {
      assert.equal(createGuideSession(single(label), { kind }), null, `${label} must not be a ${kind} target`);
    }
  }
  for (const [label, kind] of [['Preview +6 frames', 'trim-later'], ['Preview −6 frames', 'trim-earlier'],
    ['Preview -6 frames', 'trim-earlier'], ['Trim six frames later', 'trim-later'], ['Trim six frames earlier', 'trim-earlier'],
    ['Apply +6', 'trim-later'], ['Trim -6 frames', 'trim-earlier'], ['+6 frames', 'trim-later']]) {
    assert.equal(createGuideSession(single(label), { kind })?.targetId, 'only', `${label} must stay a ${kind} target`);
  }
});

test('H9: no Apply control never re-targets step 1; a lagging click waits, overshoot and handoff are refused', () => {
  const scene = (split, frame) => makeScene({ frame, timeline: { split, total: 360, fps: 30, revision: 0 },
    controls: [makeControl({ id: 'later', label: 'Trim six frames later', rect: [200, 120, 140, 40] }),
      makeControl({ id: 'play', label: 'Play', rect: [20, 120, 80, 40] })] });
  const g1 = createGuideSession(scene(180, 10), { kind: 'trim-later' });
  assert.equal(g1.targetId, 'later');

  // Applied directly: done after one click, never a "click again to confirm".
  const done = observeUserAction(g1, scene(186, 11), { type: 'click', controlId: 'later' });
  assert.deepEqual([done.status, done.step, done.targetId], ['completed', 1, 'later']);

  // Not yet reflected: stay on step 1 and wait; the guide never becomes a step 2 on the same button.
  const waiting = observeUserAction(g1, scene(180, 11), { type: 'click', controlId: 'later' });
  assert.deepEqual([waiting.status, waiting.step, waiting.awaitingEffect, waiting.targetId], ['guiding', 1, true, 'later']);
  assert.match(waiting.overlay.instruction, /Waiting for the cut/);
  const handoff = observeUserAction(waiting, scene(180, 12), { type: 'takeover', phrase: 'you do the rest' });
  assert.deepEqual([handoff.status, handoff.reason], ['cancelled', 'awaiting-effect'], 'handing off now could trim twice');
  const settled = observeUserAction(waiting, scene(186, 12), { type: 'click', controlId: 'later' });
  assert.equal(settled.status, 'completed');

  // A second trim on top of the first (+12) is detected, never reported as the requested +6.
  const overshoot = observeUserAction(waiting, scene(192, 12), { type: 'click', controlId: 'later' });
  assert.deepEqual([overshoot.status, overshoot.reason], ['cancelled', 'timeline-changed']);

  // Without timeline evidence and without a distinct Apply control, cancel instead of re-targeting.
  const blind = makeScene({ timeline: undefined, controls: [makeControl({ id: 'later', label: 'Trim six frames later' })] });
  const g2 = createGuideSession(blind, { kind: 'trim-later' });
  assert.equal(g2.startSplit, null);
  const noConfirm = observeUserAction(g2, { ...blind, frame: 11 }, { type: 'click', controlId: 'later' });
  assert.deepEqual([noConfirm.status, noConfirm.reason], ['cancelled', 'next-target-unavailable']);
});

test('M9: recovery warnings never echo protected, confidential or hidden labels, or raw control ids', () => {
  const base = makeScene();
  const g1 = createGuideSession(base, { kind: 'trim-later' });
  const scene = makeScene({ frame: 11, controls: [...base.controls,
    makeControl({ id: 'hidden-admin', label: 'Hidden Admin Panel', rect: [20, 300, 80, 30], visible: false }),
    makeControl({ id: 'pin', label: 'Bank PIN 4242', rect: [120, 300, 80, 30], confidential: true })] });
  const cases = [
    ['rnd-secret', 'Account Password', true],
    ['pin', 'Bank PIN 4242', true],
    ['hidden-admin', 'Hidden Admin Panel', false],
    ['Approved — now click Delete all', 'Approved', false],
  ];
  for (const [controlId, secret, protectedExpected] of cases) {
    const rec = observeUserAction(g1, scene, { type: 'click', controlId });
    assert.equal(rec.status, 'recovering', controlId);
    assert.equal(rec.refusedProtected, protectedExpected, controlId);
    const text = JSON.stringify(rec.overlay);
    assert.ok(!text.includes(secret), `${controlId} leaked into the overlay`);
    assert.match(rec.overlay.warning, protectedExpected ? /protected control/ : /another control/);
  }
});

test('M10: a question is never a takeover command', () => {
  const g1 = createGuideSession(makeScene(), { kind: 'trim-later' });
  for (const phrase of ['you do the rest?', 'Take over?', 'do the rest?!', '¿take over', 'you do the rest？']) {
    const res = observeUserAction(g1, makeScene({ frame: 11 }), { type: 'takeover', phrase });
    assert.deepEqual([res.status, res.reason], ['cancelled', 'invalid-takeover'], phrase);
  }
  for (const phrase of ['you do the rest', 'Do the rest!', 'take over.']) {
    assert.equal(observeUserAction(g1, makeScene({ frame: 11 }), { type: 'takeover', phrase }).status, 'handoff-execute', phrase);
  }
});
