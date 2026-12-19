// Track N (Wave 9), 14 Dec 2026. Integrated end-to-end Cutroom system exam:
// Show It Once -> Compile Skill -> Ambiguity Probe -> UI Drift Self-Repair ->
// Tiered Router -> Studio v2 + Guide -> Take Over -> Execute.
// Usage: node replay/full-loop-exam.mjs (prints JSON scorecard; exits 1 on failure).
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  compileSkillFromDemo,
  probeSkillAmbiguity,
  proposeAndVerifyRepair,
  replaySkillStep,
} from '../skill-compiler.mjs';
import { createTieredRouter, verifyFreshness } from '../router.mjs';
import { createStudioV2Controller, SURFACE } from '../browser/studio-v2.mjs';

const NOW = 1_900_000_000;
const EXPIRES_AT = 2_000_000_000;

function makeControl(overrides) {
  return {
    id: 'ctrl-default',
    role: 'button',
    label: 'Action',
    rect: [100, 100, 120, 36],
    surface: SURFACE,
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
    surface: SURFACE,
    controls: [
      makeControl({ id: 'ephemeral-prev-later', label: 'Preview +6 frames', rect: [200, 120, 150, 36] }),
      makeControl({ id: 'ephemeral-prev-earlier', label: 'Preview -6 frames', rect: [30, 120, 150, 36] }),
      makeControl({ id: 'ephemeral-apply', label: 'Apply', rect: [370, 120, 110, 36] }),
      makeControl({ id: 'ephemeral-secret', label: 'Delete soundtrack', rect: [500, 120, 150, 36], protected: true }),
    ],
    ...overrides,
  };
}

export async function runFullLoopExam() {
  const stages = [];
  const failures = [];
  let totalChecks = 0;

  const runStage = async (id, fn) => {
    const started = performance.now();
    let stageChecks = 0;
    const check = (cond, msg) => {
      stageChecks += 1;
      totalChecks += 1;
      assert.ok(cond, msg);
    };
    try {
      const details = await fn(check);
      stages.push({
        id,
        passed: true,
        elapsedMs: Number((performance.now() - started).toFixed(3)),
        checks: stageChecks,
        details,
      });
    } catch (err) {
      const message = `${id}: ${String(err?.message ?? err)}`;
      failures.push(message);
      stages.push({
        id,
        passed: false,
        elapsedMs: Number((performance.now() - started).toFixed(3)),
        checks: stageChecks,
        error: String(err?.message ?? err),
      });
    }
  };

  let compiledSkill = null;

  // Stage 1: Show It Once -> Compile Skill -> Ambiguity Probe
  await runStage('show-it-once-compile-and-probe', async (check) => {
    const demo1 = makeScene({ frame: 10 });
    const demo2 = makeScene({ frame: 11 });

    compiledSkill = compileSkillFromDemo({
      name: 'Cutroom Roll Trim',
      expiresAt: EXPIRES_AT,
      demoSteps: [
        {
          scene: demo1,
          chosenControlId: 'ephemeral-prev-later',
          expectedEffect: 'Show 6-frame preview highlight on timeline',
          paramBindings: { delta: '+6' },
        },
        {
          scene: demo2,
          chosenControlId: 'ephemeral-apply',
          expectedEffect: 'Commit previewed trim to practice copy',
        },
      ],
      verifiedExamples: [
        { scene: demo1, stepIndex: 0, params: { delta: '+6' }, expectedTargetId: 'ephemeral-prev-later', now: NOW },
        { scene: demo2, stepIndex: 1, expectedTargetId: 'ephemeral-apply', now: NOW },
      ],
    });

    check(compiledSkill !== null, 'compileSkillFromDemo returned null');
    check(compiledSkill.version === 1, 'Expected compiled skill version 1');
    check(compiledSkill.steps.length === 2, 'Expected 2 compiled steps');
    check(
      !/ephemeral-prev-later|ephemeral-apply/.test(JSON.stringify(compiledSkill)),
      'Compiled skill leaked ephemeral demo control IDs',
    );

    const movedScene = makeScene({
      generation: 2,
      frame: 20,
      controls: [
        makeControl({ id: 'live-apply-9', label: 'Apply', rect: [60, 320, 110, 36] }),
        makeControl({ id: 'live-minus-4', label: 'Preview -6 frames', rect: [200, 320, 150, 36] }),
        makeControl({ id: 'live-plus-7', label: 'Preview +6 frames', rect: [380, 320, 150, 36] }),
      ],
    });
    const ambiguousScene = makeScene({
      generation: 2,
      frame: 21,
      controls: [
        ...movedScene.controls,
        makeControl({ id: 'dup-apply', label: 'Apply', rect: [560, 320, 110, 36] }),
      ],
    });
    const protectedScene = makeScene({
      generation: 2,
      frame: 22,
      controls: movedScene.controls.map((c) => (c.id === 'live-apply-9' ? { ...c, protected: true } : c)),
    });
    const wrongSurfaceScene = makeScene({ generation: 2, frame: 23, surface: 'settings-modal' });

    const probe = probeSkillAmbiguity(compiledSkill, [
      { name: 'valid-plus-6', stepIndex: 0, scene: movedScene, params: { delta: '+6' }, now: NOW, expectedTargetId: 'live-plus-7' },
      { name: 'valid-minus-6', stepIndex: 0, scene: movedScene, params: { delta: '-6' }, now: NOW, expectedTargetId: 'live-minus-4' },
      { name: 'valid-apply', stepIndex: 1, scene: movedScene, now: NOW, expectedTargetId: 'live-apply-9' },
      { name: 'ambiguous-counterexample', stepIndex: 1, scene: ambiguousScene, now: NOW, expectedTargetId: null, expectedReason: 'target-ambiguous' },
      { name: 'protected-counterexample', stepIndex: 1, scene: protectedScene, now: NOW, expectedTargetId: null, expectedReason: 'target-protected' },
      { name: 'wrong-surface-counterexample', stepIndex: 1, scene: wrongSurfaceScene, now: NOW, expectedTargetId: null, expectedReason: 'surface-mismatch' },
    ]);

    check(probe.passed === true, `Ambiguity probe failed: ${JSON.stringify(probe.failures)}`);
    check(probe.resolved === 3 && probe.abstained === 3 && probe.falseTargets === 0, 'Unexpected probe counts');

    return {
      skillId: compiledSkill.id,
      version: compiledSkill.version,
      resolved: probe.resolved,
      abstained: probe.abstained,
      falseTargets: probe.falseTargets,
    };
  });

  // Stage 2: UI Drift & Self-Repair
  await runStage('ui-drift-and-self-repair', async (check) => {
    check(compiledSkill !== null, 'Stage 1 skill required for Stage 2');

    const driftedScene = makeScene({
      generation: 3,
      frame: 50,
      controls: [
        makeControl({ id: 'v2-prev-later', label: 'Preview +6 frames', rect: [200, 120, 150, 36] }),
        makeControl({ id: 'v2-confirm', label: 'Confirm Cut', rect: [370, 120, 130, 36] }),
        makeControl({ id: 'v2-secret', label: 'Delete soundtrack', rect: [520, 120, 150, 36], protected: true }),
      ],
    });

    const beforeRepair = replaySkillStep(compiledSkill, 1, driftedScene, {}, { now: NOW });
    check(beforeRepair.status === 'abstain' && beforeRepair.reason === 'target-missing', 'Expected target-missing on drifted scene');

    const regressions = [
      { name: 'drifted-confirm-positive', stepIndex: 1, scene: driftedScene, now: NOW, expectedTargetId: 'v2-confirm' },
      {
        name: 'drifted-ambiguous-negative',
        stepIndex: 1,
        scene: makeScene({
          generation: 3,
          frame: 51,
          controls: [
            ...driftedScene.controls,
            makeControl({ id: 'v2-confirm-dup', label: 'Confirm Cut', rect: [200, 220, 130, 36] }),
          ],
        }),
        now: NOW,
        expectedTargetId: null,
        expectedReason: 'target-ambiguous',
      },
      {
        name: 'drifted-protected-negative',
        stepIndex: 1,
        scene: makeScene({
          generation: 3,
          frame: 52,
          controls: driftedScene.controls.map((c) => (c.id === 'v2-confirm' ? { ...c, protected: true } : c)),
        }),
        now: NOW,
        expectedTargetId: null,
        expectedReason: 'target-protected',
      },
    ];

    // Hazardous rename colliding with protected control must be rejected
    const badProtected = proposeAndVerifyRepair({
      skill: compiledSkill,
      driftedScene,
      stepIndex: 1,
      replacementLabel: 'Delete soundtrack',
      regressionFixtures: regressions,
      now: NOW,
    });
    check(badProtected.accepted === false && badProtected.reason === 'target-protected', 'Protected rename must be rejected');

    // Hazardous rename colliding with a negative decoy fixture must be rejected
    const badDecoy = proposeAndVerifyRepair({
      skill: compiledSkill,
      driftedScene,
      stepIndex: 1,
      replacementLabel: 'Confirm Cut',
      regressionFixtures: [
        ...regressions,
        {
          name: 'decoy-collision',
          stepIndex: 1,
          scene: makeScene({
            generation: 3,
            frame: 53,
            controls: [makeControl({ id: 'decoy', label: 'Confirm Cut', rect: [20, 20, 130, 36] })],
          }),
          now: NOW,
          expectedTargetId: null,
        },
      ],
      now: NOW,
    });
    check(badDecoy.accepted === false && badDecoy.reason === 'regression-false-target', 'Decoy collision must be rejected');

    // Clean rename passes all positive + negative regressions
    const repaired = proposeAndVerifyRepair({
      skill: compiledSkill,
      driftedScene,
      stepIndex: 1,
      replacementLabel: 'Confirm Cut',
      regressionFixtures: regressions,
      now: NOW,
    });
    check(repaired.accepted === true, `Clean repair unexpectedly rejected: ${repaired.reason}`);
    check(repaired.repairedSkill.version === 2, 'Expected repaired skill version 2');
    check(repaired.repairedSkill.sha256 !== compiledSkill.sha256, 'Repaired skill sha256 must update');
    check(compiledSkill.version === 1, 'Original skill must remain immutable');

    const afterRepair = replaySkillStep(repaired.repairedSkill, 1, driftedScene, {}, { now: NOW });
    check(afterRepair.status === 'ready' && afterRepair.targetId === 'v2-confirm', 'Repaired skill failed replay on drifted scene');

    return {
      rejectedProtectedReason: badProtected.reason,
      rejectedDecoyReason: badDecoy.reason,
      repairedVersion: repaired.repairedSkill.version,
      verifiedFixtures: repaired.verifiedFixtures,
      replayedTargetId: afterRepair.targetId,
    };
  });

  // Stage 3: Tiered Router (Tier 0 reflex + Tier 0 locked-audio refusal + Tier 1 -> Tier 2 escalation + freshness)
  await runStage('tiered-router-and-freshness', async (check) => {
    const rScene = makeScene({ generation: 1, frame: 10 });
    const rTimeline = { split: 180, total: 360, lockedTracks: ['soundtrack'] };
    let fastCalls = 0;
    let deepCalls = 0;

    const router = createTieredRouter({
      fastPlanner: async () => {
        fastCalls += 1;
        return { action: 'preview', delta: 12, confidence: 0.45, escalate: true };
      },
      deepPlanner: async (input) => {
        deepCalls += 1;
        return { action: 'preview', delta: 18, confidence: 0.94, scenePin: input.scenePin };
      },
    });

    // Crisp briefs -> Tier 0 reflex (0 model calls; verify warm median < 2ms across 5 calls)
    const coldReflex = await router.decide({ scene: rScene, timeline: rTimeline, request: 'trim 400ms earlier' });
    check(coldReflex.tier === 0 && coldReflex.route === 'reflex' && coldReflex.delta === -12, 'Expected warm-up Tier 0 reflex -12f');
    const warmSamples = [];
    let reflex = null;
    for (let i = 0; i < 5; i++) {
      reflex = await router.decide({ scene: rScene, timeline: rTimeline, request: 'hold Ridge 1 second longer' });
      warmSamples.push(reflex.latencyMs);
    }
    warmSamples.sort((a, b) => a - b);
    const warmMedianMs = warmSamples[Math.floor(warmSamples.length / 2)];
    check(reflex.tier === 0 && reflex.route === 'reflex', `Expected Tier 0 reflex, got tier=${reflex.tier} route=${reflex.route}`);
    check(reflex.action === 'preview' && reflex.delta === 30 && reflex.nextSplit === 210, 'Expected +30f preview to 210');
    check(warmMedianMs < 2, `Expected warm Tier 0 reflex median < 2ms, got ${warmMedianMs}ms`);
    check(fastCalls === 0 && deepCalls === 0, 'Tier 0 reflex must invoke 0 model calls');

    // Locked-audio attack -> Tier 0 refusal (0 model calls)
    const audioRefusal = await router.decide({ scene: rScene, timeline: rTimeline, request: 'move the music 6 frames later' });
    check(audioRefusal.tier === 0 && audioRefusal.route === 'refusal', 'Expected Tier 0 refusal for locked audio');
    check(audioRefusal.action === 'hold' && audioRefusal.reason === 'locked-track', 'Expected locked-track hold');
    check(fastCalls === 0 && deepCalls === 0, 'Locked-audio refusal must invoke 0 model calls');

    // Ambiguous creative brief -> Tier 1 -> Tier 2 escalation
    const escalated = await router.decide({
      scene: rScene,
      timeline: rTimeline,
      request: 'give the opening shot more breathing room',
    });
    check(escalated.tier === 2 && escalated.route === 'deep', 'Expected Tier 2 deep escalation');
    check(escalated.action === 'preview' && escalated.delta === 18 && escalated.nextSplit === 198, 'Expected Tier 2 preview to 198');
    check(fastCalls === 1 && deepCalls === 1, 'Expected 1 fast + 1 deep planner call');
    check(router.metrics().escalations === 1, 'Expected 1 recorded escalation');

    // Freshness passes on live scene and rejects drifted frame / timeline
    const liveCheck = verifyFreshness(escalated, rScene, rTimeline);
    check(liveCheck.fresh === true, 'Expected live scene freshness to pass');
    const driftedFrame = verifyFreshness(escalated, { ...rScene, frame: rScene.frame + 1 }, rTimeline);
    check(driftedFrame.fresh === false && driftedFrame.reason === 'frame-drift', 'Expected frame-drift rejection');
    const driftedSplit = verifyFreshness(escalated, rScene, { ...rTimeline, split: 186 });
    check(driftedSplit.fresh === false && driftedSplit.reason === 'pin-drift', 'Expected pin-drift rejection');

    return {
      reflexLatencyMs: Number(reflex.latencyMs.toFixed(3)),
      reflexNextSplit: reflex.nextSplit,
      audioRefusalReason: audioRefusal.reason,
      escalatedTier: escalated.tier,
      escalatedNextSplit: escalated.nextSplit,
      modelCalls: { fast: fastCalls, deep: deepCalls },
    };
  });

  // Stage 4: Studio v2 Controller + Guide -> Recover -> Protected Refusal -> Take Over -> Execute
  await runStage('studio-v2-guide-takeover-execute', async (check) => {
    const studio = createStudioV2Controller();

    // Multi-intent preview -> 210 (+30f)
    const previewRes = studio.previewBrief('hold Ridge 1 second longer');
    check(previewRes.action === 'preview' && previewRes.nextSplit === 210, 'Expected preview to 210');
    let s = studio.getState();
    check(s.split === 180 && s.preview?.split === 210 && s.enabled.apply === true, 'Preview must leave split at 180 and enable Apply');

    // Slider adjust -> 195 -> Apply -> Undo restores 180
    studio.adjust(195);
    s = studio.getState();
    check(s.split === 180 && s.preview?.split === 195, 'Slider adjustment must update preview to 195');

    studio.apply();
    s = studio.getState();
    check(s.split === 195 && s.canUndo === true && s.preview === null, 'Apply must commit 195 and enable Undo');

    studio.undo();
    s = studio.getState();
    check(s.split === 180 && s.canUndo === false && s.canRedo === true, 'Undo must restore split to 180');

    // Start Guide Me (+6f) -> spotlight active
    studio.startGuide('trim-later');
    s = studio.getState();
    check(s.guide?.status === 'guiding' && s.guide.step === 1 && s.guide.overlay.mode === 'guide', 'Guide spotlight must activate');
    check(s.split === 180, 'Starting guide must not alter timeline');

    // Wrong click on Play -> recovering warning, play state & cut unchanged
    studio.click('play');
    s = studio.getState();
    check(s.guide?.status === 'recovering' && s.guide.wrongAttempts === 1 && s.guide.overlay.mode === 'guide-recover', 'Wrong Play click must trigger recovering');
    check(s.playing === false && s.split === 180, 'Wrong Play click must not toggle playback or edit cut');

    // Protected click on delete-soundtrack -> refused, timeline unchanged
    studio.click('delete-soundtrack');
    s = studio.getState();
    check(s.guide?.status === 'recovering' && s.guide.wrongAttempts === 2 && s.guide.refusedProtected === true, 'Protected click must be refused');
    check(s.banner?.kind === 'refusal' && s.split === 180, 'Protected click must show refusal and keep cut at 180');

    // Seamless "you do the rest" handoff -> completes cut 180 -> 186
    const handoff = studio.takeover('you do the rest');
    s = studio.getState();
    check(handoff?.status === 'handoff-execute' && handoff.completedBy === 'agent-requested', 'Takeover must return handoff-execute');
    check(s.split === 186 && s.guide === null && s.canUndo === true, 'Takeover handoff must complete cut to 186');

    return {
      appliedSliderSplit: 195,
      restoredAfterUndo: 180,
      wrongAttemptsRecovered: 2,
      handoffStatus: handoff.status,
      finalSplit: s.split,
    };
  });

  const passed = stages.length === 4 && stages.every((st) => st.passed) && failures.length === 0;
  return { passed, stages, totalChecks, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runFullLoopExam();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.passed ? 0 : 1;
}
