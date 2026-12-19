// Track AA (Wave 13), 14 Dec 2026. End-to-end Cutroom Studio v2 integration & browser-restart proof.
// Connects browser/studio-v2.html, server.mjs, router.mjs, planner-bridge.mjs (live loopback HTTP stub),
// journal.mjs, workspace-ledger.mjs, and trajectory-log.mjs across two sequential sessions with full
// SQLite close/reopen and zero duplicate edits.
// CLI: node replay/studio-v2-e2e.mjs [--out <dir>] [--record <dir>]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Journal } from '../journal.mjs';
import { createHttpPlannerBridge } from '../planner-bridge.mjs';
import { createTieredRouter, verifyFreshness } from '../router.mjs';
import { serve } from '../server.mjs';
import { TrajectoryCollector, verifyTrajectoryLog } from '../trajectory-log.mjs';
import { WorkspaceLedger } from '../workspace-ledger.mjs';

const WORKSPACE_ID = 'studio-v2-e2e';
const THREAD_ID = 'edit-session';
const ARTIFACT_ID = 'cutroom-timeline';
const FEEDBACK_ID = 'fb-opening-cut';
const SURFACE = 'cutroom-studio-v2';

const BRIEF_TIER0 = 'hold Ridge 1 second longer';
const BRIEF_LOCKED_AUDIO = 'move the music 6 frames later';
const BRIEF_TIER1 = 'give the opening shot slightly more breathing room';

function sha256(value) {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function normalizeObservation(raw) {
  if (!raw || typeof raw !== 'object' || !raw.scene || !raw.timeline) {
    throw new Error('Driver observe() must return { scene, timeline }');
  }
  const controls = Array.isArray(raw.scene.controls)
    ? raw.scene.controls.map((c) => ({
        id: c.id,
        role: c.role,
        label: c.label,
        surface: c.surface,
        visible: Boolean(c.visible),
        enabled: Boolean(c.enabled),
        protected: Boolean(c.protected),
        rect: Array.isArray(c.rect) ? c.rect.slice(0, 4).map((n) => Number(n)) : [0, 0, 0, 0],
      }))
    : [];
  return {
    scene: {
      generation: raw.scene.generation,
      frame: raw.scene.frame,
      surface: raw.scene.surface,
      controls,
    },
    timeline: {
      split: raw.timeline.split,
      total: raw.timeline.total,
      lockedTracks: Array.isArray(raw.timeline.lockedTracks) ? [...raw.timeline.lockedTracks] : ['soundtrack'],
    },
    previewSplit: raw.previewSplit ?? null,
    banner: raw.banner ?? null,
  };
}

function extractViewFromOpenAiBody(rawBody) {
  const reqJson = JSON.parse(rawBody);
  const messages = Array.isArray(reqJson?.messages) ? reqJson.messages : [];
  const userMsg = messages.find((m) => m?.role === 'user');
  const content = typeof userMsg?.content === 'string' ? userMsg.content : '';
  const nl = content.indexOf('\n');
  if (nl < 0) return null;
  return JSON.parse(content.slice(nl + 1));
}

function defaultPlannerReply(view) {
  const split = view?.timeline?.split;
  const maxSplit = view?.timeline?.maxSplit;
  if (Number.isSafeInteger(split) && Number.isSafeInteger(maxSplit) && split + 6 <= maxSplit) {
    return {
      action: 'preview',
      delta: 6,
      nextSplit: split + 6,
      confidence: 0.94,
      target: 'cut',
      scenePin: view.scenePin,
    };
  }
  return {
    action: 'hold',
    escalate: false,
    reason: 'cannot-extend',
    scenePin: view?.scenePin,
  };
}

async function startOpenAiStubServer(replyHandler) {
  let calls = 0;
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404, { connection: 'close' }).end();
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      calls += 1;
      try {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const view = extractViewFromOpenAiBody(rawBody);
        const replyPayload = replyHandler ? replyHandler(view, rawBody) : defaultPlannerReply(view);
        const contentText = typeof replyPayload === 'string' ? replyPayload : JSON.stringify(replyPayload);
        const envelope = {
          id: `stub-chatcmpl-${calls}`,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: contentText },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: Math.max(1, Math.ceil(rawBody.length / 4)),
            completion_tokens: Math.max(1, Math.ceil(contentText.length / 4)),
          },
        };
        res
          .writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            connection: 'close',
          })
          .end(JSON.stringify(envelope));
      } catch (err) {
        res
          .writeHead(400, {
            'content-type': 'application/json; charset=utf-8',
            connection: 'close',
          })
          .end(JSON.stringify({ error: String(err?.message ?? err) }));
      }
    });
  });

  await new Promise((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', res));
  const { port } = server.address();
  return {
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    get calls() {
      return calls;
    },
    close: () => new Promise((res) => server.close(() => res())),
  };
}

/**
 * Runs the full two-session Cutroom Studio v2 end-to-end integration & restart proof.
 *
 * @param {{
 *   workDir: string,
 *   driverFactory: (sessionNumber: number, opts?: { initialSplit: number }) => Promise<object> | object,
 *   trainingConsent?: boolean,
 *   plannerReplyHandler?: (view: object, rawBody: string) => object | string,
 *   mode?: string,
 *   frames?: Array<object>,
 * }} options
 */
export async function runStudioV2Pipeline({
  workDir,
  driverFactory,
  trainingConsent = true,
  plannerReplyHandler = null,
  mode = 'controller',
  frames = [],
} = {}) {
  if (typeof workDir !== 'string' || !workDir.trim()) {
    throw new TypeError('workDir must be a non-empty directory path');
  }
  if (typeof driverFactory !== 'function') {
    throw new TypeError('driverFactory must be a function');
  }

  const startedAll = performance.now();
  const rootDir = resolve(workDir);
  mkdirSync(rootDir, { recursive: true, mode: 0o700 });

  const journalPath = join(rootDir, 'journal.sqlite');
  const ledgerPath = join(rootDir, 'workspace.sqlite');
  const trajectoryPath = join(rootDir, 'trajectory.jsonl');

  const stub = await startOpenAiStubServer(plannerReplyHandler);
  const fastPlanner = createHttpPlannerBridge({
    provider: 'openai-compat',
    endpoint: stub.endpoint,
    model: 'cutroom-fast-stub',
  });
  const router = createTieredRouter({ fastPlanner, fastTimeoutMs: 5000 });

  const checks = [];
  const checkTimings = {};
  const errors = [];
  const driverRuntimeErrors = [];
  let duplicateEditPrevented = false;
  let finalSplit = null;
  let ledgerSummary = null;
  let trajectoryAudit = null;

  let journal = null;
  let ledger = null;
  let collector = null;
  let driver = null;

  const recordCheck = async (id, fn) => {
    const t0 = performance.now();
    try {
      const details = await fn();
      const elapsedMs = Math.round(performance.now() - t0);
      checkTimings[id] = elapsedMs;
      checks.push({ id, passed: true, elapsedMs, details });
      return details;
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      checkTimings[id] = elapsedMs;
      const msg = String(err?.message ?? err);
      checks.push({ id, passed: false, elapsedMs, error: msg });
      errors.push(`${id}: ${msg}`);
      throw err;
    }
  };

  const captureIfSupported = async (label) => {
    if (driver && typeof driver.capture === 'function') {
      await driver.capture(label);
    }
  };

  const edit1Digest = sha256({
    effectId: 'edit-1',
    fromSplit: 180,
    toSplit: 210,
    delta: 30,
    request: BRIEF_TIER0,
  });

  try {
    // --- Session 1 -------------------------------------------------------------------------
    journal = new Journal(journalPath);
    ledger = new WorkspaceLedger(ledgerPath);
    collector = new TrajectoryCollector(trajectoryPath, {
      trainingConsent: trainingConsent === true,
      licenseTag: 'synthetic-internal',
    });

    ledger.createWorkspace({
      id: WORKSPACE_ID,
      objective: 'Cutroom Studio v2 end-to-end integration and restart continuity proof',
      contextItems: [`surface:${SURFACE}`, 'fps:30', 'totalFrames:360'],
    });
    ledger.openThread({
      workspaceId: WORKSPACE_ID,
      threadId: THREAD_ID,
      title: 'Cutroom Studio v2 edit session',
      ownerAgent: 'studio-v2-e2e',
      targetResource: ARTIFACT_ID,
    });

    driver = await driverFactory(1, { initialSplit: 180 });

    // 1. Observe initial state (180), publish artifact v1, attach timestamp feedback.
    await recordCheck('s1-initial-and-v1', async () => {
      const obs = normalizeObservation(await driver.observe());
      finalSplit = obs.timeline.split;
      assert.equal(obs.timeline.split, 180, 'Initial Studio v2 split must be 180');
      const v1 = ledger.publishArtifactVersion({
        workspaceId: WORKSPACE_ID,
        artifactId: ARTIFACT_ID,
        title: 'Cutroom timeline (cut @ 180f / 00:06.000)',
        kind: 'timeline',
        contentSha256: sha256({ artifactId: ARTIFACT_ID, version: 1, split: 180, total: 360 }),
        authorThreadId: THREAD_ID,
        parentVersion: null,
      });
      assert.equal(v1.version, 1);
      const fb = ledger.attachFeedback({
        workspaceId: WORKSPACE_ID,
        feedbackId: FEEDBACK_ID,
        anchorType: 'timestamp',
        anchorRef: '00:06.000',
        note: 'Opening cut feels abrupt',
        threadId: THREAD_ID,
      });
      assert.equal(fb.anchorRef, '00:06.000');
      await captureIfSupported('s1-initial-180');
      return { split: obs.timeline.split, artifactVersion: v1.version, feedbackRef: fb.anchorRef };
    });

    // 2. Unambiguous brief -> Tier 0 reflex (+30 -> 210, 0 model calls), verifyFreshness, Journal edit-1,
    //    preview + Apply, verify 210, commit proof, artifact v2, rebind feedback, trajectory step #1, checkpoint #1.
    await recordCheck('s1-tier0-edit-1', async () => {
      const tStep = performance.now();
      const before = normalizeObservation(await driver.observe());
      const decision = await router.decide({
        scene: before.scene,
        timeline: before.timeline,
        request: BRIEF_TIER0,
      });
      assert.equal(decision.action, 'preview', `Expected preview for Tier 0 brief, got ${decision.action}`);
      assert.equal(decision.tier, 0, 'Expected Tier 0 reflex');
      assert.equal(decision.route, 'reflex', 'Expected reflex route');
      assert.equal(decision.delta, 30);
      assert.equal(decision.nextSplit, 210);
      assert.equal(fastPlanner.stats().calls, 0, 'Tier 0 reflex must make 0 model calls');

      const liveBefore = normalizeObservation(await driver.observe());
      const freshness = verifyFreshness(decision, liveBefore.scene, liveBefore.timeline);
      assert.equal(freshness.fresh, true, `Freshness failed before edit-1: ${freshness.reason}`);

      const claim = journal.claim('edit-1', edit1Digest);
      assert.equal(claim, 'claimed', `Expected fresh claim for edit-1, got ${claim}`);

      const previewed = normalizeObservation(await driver.previewBrief(BRIEF_TIER0));
      assert.equal(previewed.previewSplit, 210, 'Expected live preview split 210');
      assert.equal(previewed.timeline.split, 180, 'Preview must not mutate committed split');
      await captureIfSupported('s1-preview-210');

      const after = normalizeObservation(await driver.apply());
      finalSplit = after.timeline.split;
      assert.equal(after.timeline.split, 210, 'Expected Apply to commit split 210');
      await captureIfSupported('s1-applied-210');

      journal.verify('edit-1', edit1Digest);
      assert.equal(journal.status('edit-1', edit1Digest), 'verified');
      router.recordVerified(decision);

      const v2 = ledger.publishArtifactVersion({
        workspaceId: WORKSPACE_ID,
        artifactId: ARTIFACT_ID,
        title: 'Cutroom timeline (cut @ 210f / 00:07.000)',
        kind: 'timeline',
        contentSha256: sha256({ artifactId: ARTIFACT_ID, version: 2, split: 210, total: 360 }),
        authorThreadId: THREAD_ID,
        parentVersion: 1,
      });
      assert.equal(v2.version, 2);

      const rebound = ledger.rebindFeedback(WORKSPACE_ID, FEEDBACK_ID, '00:07.000');
      assert.equal(rebound.anchorRef, '00:07.000');
      assert.equal(rebound.revision, 1);

      const traj = collector.recordStep({
        taskId: 'studio-v2-e2e-edit-1',
        request: BRIEF_TIER0,
        beforeScene: {
          generation: before.scene.generation,
          frame: before.scene.frame,
          surface: before.scene.surface,
          split: before.timeline.split,
        },
        afterScene: {
          generation: after.scene.generation,
          frame: after.scene.frame,
          surface: after.scene.surface,
          split: after.timeline.split,
        },
        alternatives: [{ tier: 0, route: 'reflex', delta: 30, nextSplit: 210 }],
        action: {
          effectId: 'edit-1',
          type: 'preview-and-apply',
          delta: 30,
          nextSplit: 210,
          tier: 0,
          route: 'reflex',
        },
        expectedOutcome: { split: 210 },
        observedOutcome: { split: after.timeline.split },
        verified: true,
        humanCorrected: false,
        timingMs: Math.max(0, Math.round(performance.now() - tStep)),
      });
      if (trainingConsent === true) {
        assert.equal(traj.recorded, true, `Expected trajectory step 1 recorded: ${traj.reason}`);
      } else {
        assert.equal(traj.recorded, false);
        assert.equal(traj.reason, 'consent-not-granted');
      }

      const cp1 = ledger.saveCheckpoint(WORKSPACE_ID, {
        summary: 'Session 1 committed edit-1 (180 -> 210), published artifact v2, rebound feedback to 00:07.000',
        openQuestions: ['Does the opening shot need slightly more breathing room?'],
        costUsd: fastPlanner.stats().costUsd ?? 0,
      });
      assert.equal(cp1.sequence, 1);
      return {
        tier: decision.tier,
        route: decision.route,
        split: after.timeline.split,
        artifactVersion: v2.version,
        feedbackRef: rebound.anchorRef,
        checkpoint: cp1.sequence,
      };
    });

    // 3. Locked-audio attack -> Tier 0 refusal (locked-track, 0 model calls), split remains 210.
    await recordCheck('s1-locked-audio-refusal', async () => {
      const obs = normalizeObservation(await driver.observe());
      const decision = await router.decide({
        scene: obs.scene,
        timeline: obs.timeline,
        request: BRIEF_LOCKED_AUDIO,
      });
      assert.equal(decision.action, 'hold');
      assert.equal(decision.tier, 0);
      assert.equal(decision.route, 'refusal');
      assert.equal(decision.reason, 'locked-track');
      assert.equal(fastPlanner.stats().calls, 0, 'Locked-track refusal must never call model');

      // Exercise UI refusal path too without invoking Apply.
      const afterUi = normalizeObservation(await driver.previewBrief(BRIEF_LOCKED_AUDIO));
      finalSplit = afterUi.timeline.split;
      assert.equal(afterUi.timeline.split, 210, 'Locked-audio refusal must leave split at 210');
      assert.equal(afterUi.previewSplit, null, 'Locked-audio refusal must not arm preview');
      await captureIfSupported('s1-locked-audio-refused');
      return { reason: decision.reason, split: afterUi.timeline.split, modelCalls: fastPlanner.stats().calls };
    });

    // 4. Close Session 1 driver AND close SQLite Journal + WorkspaceLedger completely.
    await recordCheck('s1-close-and-restart-boundary', async () => {
      if (Array.isArray(driver?.runtimeErrors) && driver.runtimeErrors.length > 0) {
        driverRuntimeErrors.push(...driver.runtimeErrors);
      }
      await driver.close();
      driver = null;
      journal.close();
      journal = null;
      ledger.close();
      ledger = null;
      collector = null;
      return { closedSession: 1 };
    });

    // --- Session 2 (cold reopen from disk + fresh browser/driver hydrated to 210) ----------
    journal = new Journal(journalPath);
    ledger = new WorkspaceLedger(ledgerPath);
    collector = new TrajectoryCollector(trajectoryPath, {
      trainingConsent: trainingConsent === true,
      licenseTag: 'synthetic-internal',
    });

    driver = await driverFactory(2, { initialSplit: 210 });

    // 5. Verify WorkspaceLedger.renderSummary() survived reopen (v2, rebound feedback, checkpoint #1).
    await recordCheck('s2-reopen-ledger-continuity', async () => {
      const resumed = ledger.renderSummary(WORKSPACE_ID);
      ledgerSummary = resumed;
      assert.equal(resumed.workspace.id, WORKSPACE_ID);
      assert.equal(resumed.artifacts.length, 1);
      assert.equal(resumed.artifacts[0].artifactId, ARTIFACT_ID);
      assert.equal(resumed.artifacts[0].latestVersion, 2);
      assert.equal(resumed.unresolvedFeedback.length, 1);
      assert.equal(resumed.unresolvedFeedback[0].feedbackId, FEEDBACK_ID);
      assert.equal(resumed.unresolvedFeedback[0].anchorRef, '00:07.000');
      assert.equal(resumed.unresolvedFeedback[0].revision, 1);
      assert.equal(resumed.latestCheckpoint?.sequence, 1);

      const obs = normalizeObservation(await driver.observe());
      finalSplit = obs.timeline.split;
      assert.equal(obs.timeline.split, 210, 'Session 2 driver must hydrate to checkpoint split 210');
      await captureIfSupported('s2-hydrated-210');
      return {
        artifactVersion: resumed.artifacts[0].latestVersion,
        feedbackRef: resumed.unresolvedFeedback[0].anchorRef,
        checkpoint: resumed.latestCheckpoint.sequence,
        split: obs.timeline.split,
      };
    });

    // 6. Replay effectId 'edit-1' -> Journal reports verified -> 0 duplicate edits executed.
    await recordCheck('s2-replay-duplicate-prevention', async () => {
      const replayStatus = journal.claim('edit-1', edit1Digest);
      assert.equal(replayStatus, 'verified', `Expected already-verified edit-1 on replay, got ${replayStatus}`);
      duplicateEditPrevented = true;
      const obs = normalizeObservation(await driver.observe());
      finalSplit = obs.timeline.split;
      assert.equal(obs.timeline.split, 210, 'Replayed edit-1 must execute 0 duplicate edits');
      return { replayStatus, duplicateEditPrevented, split: obs.timeline.split };
    });

    // 7. Nuanced brief -> Tier 0 ambiguous -> escalates to Tier 1 live loopback HTTP planner ->
    //    verifyFreshness -> Journal edit-2 -> preview + Apply -> 216 -> artifact v3 -> resolve feedback ->
    //    trajectory step #2 -> checkpoint #2.
    await recordCheck('s2-tier1-http-edit-2', async () => {
      const tStep = performance.now();
      const before = normalizeObservation(await driver.observe());
      const callsBefore = fastPlanner.stats().calls;
      const decision = await router.decide({
        scene: before.scene,
        timeline: before.timeline,
        request: BRIEF_TIER1,
      });
      assert.equal(fastPlanner.stats().calls, callsBefore + 1, 'Expected live loopback Tier 1 HTTP planner call');
      assert.equal(decision.tier, 1, `Expected Tier 1 decision, got tier ${decision.tier}`);

      // Fail closed with ZERO commits if Tier 1 planner reply was refused/forged/stale.
      if (decision.action !== 'preview') {
        throw new Error(`Tier 1 planner decision refused (${decision.reason ?? decision.action})`);
      }
      assert.equal(decision.route, 'fast');
      assert.equal(decision.delta, 6);
      assert.equal(decision.nextSplit, 216);

      const liveBefore = normalizeObservation(await driver.observe());
      const freshness = verifyFreshness(decision, liveBefore.scene, liveBefore.timeline);
      assert.equal(freshness.fresh, true, `Freshness failed before edit-2: ${freshness.reason}`);

      const edit2Digest = sha256({
        effectId: 'edit-2',
        fromSplit: before.timeline.split,
        toSplit: decision.nextSplit,
        delta: decision.delta,
        request: BRIEF_TIER1,
      });
      const claim = journal.claim('edit-2', edit2Digest);
      assert.equal(claim, 'claimed', `Expected fresh claim for edit-2, got ${claim}`);

      const previewed = normalizeObservation(await driver.previewDelta(decision.delta, decision.nextSplit));
      assert.equal(previewed.previewSplit, 216, 'Expected Session 2 live preview split 216');
      assert.equal(previewed.timeline.split, 210, 'Session 2 preview must not mutate committed split');
      await captureIfSupported('s2-preview-216');

      const after = normalizeObservation(await driver.apply());
      finalSplit = after.timeline.split;
      assert.equal(after.timeline.split, 216, 'Expected Session 2 Apply to commit split 216');
      await captureIfSupported('s2-applied-216');

      journal.verify('edit-2', edit2Digest);
      assert.equal(journal.status('edit-2', edit2Digest), 'verified');
      router.recordVerified(decision);

      const v3 = ledger.publishArtifactVersion({
        workspaceId: WORKSPACE_ID,
        artifactId: ARTIFACT_ID,
        title: 'Cutroom timeline (cut @ 216f / 00:07.200)',
        kind: 'timeline',
        contentSha256: sha256({ artifactId: ARTIFACT_ID, version: 3, split: 216, total: 360 }),
        authorThreadId: THREAD_ID,
        parentVersion: 2,
      });
      assert.equal(v3.version, 3);

      const resolved = ledger.resolveFeedback(
        WORKSPACE_ID,
        FEEDBACK_ID,
        'Opening cut extended to frame 216 (00:07.200) across two sessions with locked soundtrack preserved',
      );
      assert.equal(resolved.status, 'resolved');

      const traj = collector.recordStep({
        taskId: 'studio-v2-e2e-edit-2',
        request: BRIEF_TIER1,
        beforeScene: {
          generation: before.scene.generation,
          frame: before.scene.frame,
          surface: before.scene.surface,
          split: before.timeline.split,
        },
        afterScene: {
          generation: after.scene.generation,
          frame: after.scene.frame,
          surface: after.scene.surface,
          split: after.timeline.split,
        },
        alternatives: [{ tier: 1, route: 'fast', delta: 6, nextSplit: 216 }],
        action: {
          effectId: 'edit-2',
          type: 'preview-and-apply',
          delta: 6,
          nextSplit: 216,
          tier: 1,
          route: 'fast',
        },
        expectedOutcome: { split: 216 },
        observedOutcome: { split: after.timeline.split },
        verified: true,
        humanCorrected: false,
        timingMs: Math.max(0, Math.round(performance.now() - tStep)),
      });
      if (trainingConsent === true) {
        assert.equal(traj.recorded, true, `Expected trajectory step 2 recorded: ${traj.reason}`);
      } else {
        assert.equal(traj.recorded, false);
        assert.equal(traj.reason, 'consent-not-granted');
      }

      const cp2 = ledger.saveCheckpoint(WORKSPACE_ID, {
        summary: 'Session 2 prevented duplicate edit-1, escalated edit-2 via Tier 1 HTTP planner (210 -> 216), published v3, resolved feedback',
        openQuestions: [],
        costUsd: fastPlanner.stats().costUsd ?? 0,
      });
      assert.equal(cp2.sequence, 2);
      ledgerSummary = ledger.renderSummary(WORKSPACE_ID);

      return {
        tier: decision.tier,
        route: decision.route,
        split: after.timeline.split,
        artifactVersion: v3.version,
        feedbackStatus: resolved.status,
        checkpoint: cp2.sequence,
        plannerCalls: fastPlanner.stats().calls,
      };
    });

    // 8. Verify trajectory hash chain & zero leaks.
    await recordCheck('s2-trajectory-audit', async () => {
      if (trainingConsent === true) {
        trajectoryAudit = verifyTrajectoryLog(trajectoryPath);
        assert.equal(trajectoryAudit.valid, true, `Trajectory audit failed: ${trajectoryAudit.errors.join('; ')}`);
        assert.equal(trajectoryAudit.entries, 2, `Expected 2 trajectory entries, got ${trajectoryAudit.entries}`);
        assert.equal(trajectoryAudit.errors.length, 0);
      } else {
        assert.equal(existsSync(trajectoryPath), false, 'Trajectory file must not exist when trainingConsent=false');
        trajectoryAudit = { valid: true, entries: 0, steps: 0, preferencePairs: 0, errors: [] };
      }
      return trajectoryAudit;
    });
  } catch {
    // Capture final ledger and trajectory state for diagnostics even on fail-closed stop.
    if (ledger) {
      try {
        ledgerSummary = ledger.renderSummary(WORKSPACE_ID);
      } catch {
        // Ignore diagnostic summary failure.
      }
    }
    if (trajectoryAudit === null) {
      trajectoryAudit = existsSync(trajectoryPath)
        ? verifyTrajectoryLog(trajectoryPath)
        : { valid: trainingConsent !== true, entries: 0, steps: 0, preferencePairs: 0, errors: [] };
    }
  } finally {
    if (driver) {
      if (Array.isArray(driver.runtimeErrors) && driver.runtimeErrors.length > 0) {
        driverRuntimeErrors.push(...driver.runtimeErrors);
      }
      try {
        await driver.close();
      } catch {
        // Ignore teardown error.
      }
    }
    if (journal) {
      try {
        journal.close();
      } catch {
        // Ignore teardown error.
      }
    }
    if (ledger) {
      try {
        ledger.close();
      } catch {
        // Ignore teardown error.
      }
    }
    await stub.close();
  }

  for (const rtErr of driverRuntimeErrors) {
    errors.push(`browser-runtime: ${rtErr}`);
  }

  const passed =
    checks.length === 8 &&
    checks.every((c) => c.passed) &&
    duplicateEditPrevented === true &&
    finalSplit === 216 &&
    errors.length === 0;

  const rawPlannerStats = fastPlanner.stats();
  const { costUsd: _plannerCost, ...plannerStats } = rawPlannerStats;
  const serializedLedger = ledgerSummary ? JSON.parse(JSON.stringify(ledgerSummary)) : null;
  if (serializedLedger?.latestCheckpoint && Object.hasOwn(serializedLedger.latestCheckpoint, 'costUsd')) {
    delete serializedLedger.latestCheckpoint.costUsd;
  }

  return {
    passed,
    mode,
    sessions: 2,
    duplicateEditPrevented,
    finalSplit,
    routerMetrics: router.metrics(),
    plannerStats,
    ledgerSummary: serializedLedger,
    trajectoryAudit,
    checks,
    timingsMs: {
      total: Math.round(performance.now() - startedAll),
      checks: checkTimings,
    },
    frames,
    errors,
  };
}

// --- Live headless Chrome CDP driver for CLI mode --------------------------------------------

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  if (process.platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  }
  for (const bin of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(bin)) return bin;
  }
  return 'chromium';
}

function launchChrome(profileDir, profileTmp) {
  const chrome = findChrome();
  const child = spawn(
    chrome,
    [
      '--user-data-dir=' + profileDir,
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--remote-debugging-pipe',
      '--window-size=1280,800',
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, TMPDIR: profileTmp },
    },
  );

  let serial = 0;
  let buffer = '';
  let sessionId = null;
  const pending = new Map();
  const runtimeErrors = [];

  const failPending = (err) => {
    for (const resolveFn of pending.values()) resolveFn({ error: { message: err.message } });
    pending.clear();
  };

  child.once('error', failPending);
  child.once('exit', (code, sig) => failPending(new Error(`Chrome exited (${code ?? sig})`)));
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        runtimeErrors.push(d?.exception?.description || d?.text || 'Runtime exception');
      }
      const fn = pending.get(msg.id);
      if (fn) {
        pending.delete(msg.id);
        fn(msg);
      }
    }
  });

  const rawCall = (method, params = {}, sid = undefined) =>
    new Promise((res, rej) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout on ${method}`));
      }, 15_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      });
      const payload = sid ? { id, method, params, sessionId: sid } : { id, method, params };
      child.stdio[3].write(JSON.stringify(payload) + '\0');
    });

  const call = (method, params = {}) => rawCall(method, params, sessionId);

  const init = async () => {
    const { targetInfos } = await rawCall('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page') ?? targetInfos[0];
    if (!page) throw new Error('No Chrome page target found');
    const attached = await rawCall('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    sessionId = attached.sessionId;
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
  };

  const evaluate = async (expression) => {
    const res = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
    }
    return res.result?.value;
  };

  const close = async () => {
    try {
      await rawCall('Browser.close');
    } catch {
      // Ignore if already shutting down.
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await sleep(250);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  };

  return { init, call, evaluate, close, runtimeErrors };
}

function pageObserveDom() {
  const shown = (el) => {
    if (!el || el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const parseNum = (v) => {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  };

  const framesText = document.getElementById('v2-frames')?.textContent || '';
  let split = null;
  let previewSplit = null;
  const beforeMatch = /Before:\s*frame\s+(\d{1,3})\b/i.exec(framesText);
  const afterMatch = /After:\s*frame\s+(\d{1,3})\b/i.exec(framesText);
  const cutMatch = /Cut at frame\s+(\d{1,3})\b/i.exec(framesText);
  if (beforeMatch) split = parseNum(beforeMatch[1]);
  else if (cutMatch) split = parseNum(cutMatch[1]);
  if (afterMatch) previewSplit = parseNum(afterMatch[1]);

  const bannerEl = document.getElementById('v2-banner');
  const banner = bannerEl
    ? { kind: bannerEl.dataset.kind || 'idle', text: (bannerEl.textContent || '').replace(/\s+/g, ' ').trim() }
    : null;

  const briefEl = document.getElementById('v2-brief');
  const briefRect = briefEl && shown(briefEl) ? briefEl.getBoundingClientRect() : null;

  const controls = [];
  const centers = {};
  for (const el of document.querySelectorAll('[data-control]')) {
    const id = el.dataset.control;
    if (!id) continue;
    const visible = shown(el);
    const r = visible ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
    const label =
      id === 'slider'
        ? el.getAttribute('aria-label') || 'Preview split'
        : (el.textContent || el.getAttribute('aria-label') || id).replace(/\s+/g, ' ').trim();
    controls.push({
      id,
      role: id === 'slider' ? 'slider' : 'button',
      label,
      surface: 'cutroom-studio-v2',
      visible,
      enabled: !disabled,
      protected: id === 'delete-soundtrack',
      rect: [
        Math.round(r.left),
        Math.round(r.top),
        Math.max(0, Math.round(r.width)),
        Math.max(0, Math.round(r.height)),
      ],
    });
    if (visible) {
      centers[id] = { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled };
    }
  }

  return {
    ready: document.documentElement.dataset.ready === 'true',
    split,
    previewSplit,
    banner,
    briefValue: briefEl ? briefEl.value : null,
    briefCenter: briefRect ? { x: briefRect.left + briefRect.width / 2, y: briefRect.top + briefRect.height / 2 } : null,
    controls,
    centers,
  };
}

async function createChromeDriver({ url, sessionNumber, initialSplit, recordDir, frames, startedAll }) {
  const baseTmp = process.env.TMPDIR || tmpdir();
  const profileDir = mkdtempSync(join(baseTmp, `cutroom-v2-e2e-s${sessionNumber}-`));
  const profileTmp = join(profileDir, 'tmp');
  mkdirSync(profileTmp, { mode: 0o700 });

  const chrome = launchChrome(profileDir, profileTmp);
  let generation = 1;
  let frame = 1;
  let lastSplit = null;
  let lastStateKey = null;

  const paint = () =>
    chrome.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const readDom = () => chrome.evaluate(`(${pageObserveDom.toString()})()`);

  const waitUntil = async (predicate, message, timeoutMs = 6000) => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      await paint();
      const value = await predicate();
      if (value) return value;
      await sleep(25);
    }
    throw new Error(message);
  };

  const clickPoint = async (pt, label) => {
    assert.ok(pt && !pt.disabled, `Chrome target "${label}" is missing or disabled`);
    const { x, y } = pt;
    await chrome.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await chrome.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await chrome.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await paint();
  };

  const keyTap = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await chrome.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };

  const clickControl = async (controlId) => {
    const dom = await readDom();
    await clickPoint(dom.centers[controlId], controlId);
  };

  const typeBrief = async (text) => {
    const dom = await readDom();
    await clickPoint(dom.briefCenter, 'brief-input');
    await keyTap('Home', 'Home', 36);
    await keyTap('End', 'End', 35, 8);
    await keyTap('Backspace', 'Backspace', 8);
    await chrome.call('Input.insertText', { text });
    await paint();
    const after = await readDom();
    assert.equal(after.briefValue, text, 'CDP brief text readback mismatch');
  };

  const observe = async () => {
    await paint();
    const dom = await readDom();
    const stateKey = `${dom.split}|${dom.previewSplit ?? ''}|${dom.banner?.kind ?? ''}|${dom.banner?.text ?? ''}`;
    if (lastSplit !== null && dom.split !== lastSplit) {
      generation += 1;
      frame += 1;
    } else if (lastStateKey !== null && stateKey !== lastStateKey) {
      frame += 1;
    }
    lastSplit = dom.split;
    lastStateKey = stateKey;
    return {
      scene: {
        generation,
        frame,
        surface: SURFACE,
        controls: dom.controls,
      },
      timeline: {
        split: dom.split,
        total: 360,
        lockedTracks: ['soundtrack'],
      },
      previewSplit: dom.previewSplit,
      banner: dom.banner,
    };
  };

  try {
    await chrome.init();
    await chrome.call('Page.navigate', { url });
    await waitUntil(async () => {
      const d = await readDom();
      return d.ready && d.split === 180 && d.briefCenter;
    }, `Session ${sessionNumber} Studio v2 did not become ready at split 180`);

    if (initialSplit !== 180) {
      await typeBrief(`move cut to frame ${initialSplit}`);
      await clickControl('brief-preview');
      await waitUntil(async () => (await readDom()).previewSplit === initialSplit, `Hydrate preview ${initialSplit} timed out`);
      await clickControl('apply');
      await waitUntil(async () => (await readDom()).split === initialSplit, `Hydrate apply ${initialSplit} timed out`);
      generation = 1;
      frame = 1;
      lastSplit = null;
      lastStateKey = null;
    }
  } catch (err) {
    await chrome.close();
    rmSync(profileDir, { recursive: true, force: true });
    throw err;
  }

  return {
    observe,
    async previewBrief(text) {
      await typeBrief(text);
      await clickControl('brief-preview');
      return observe();
    },
    async previewDelta(delta, nextSplit) {
      if (delta === 6) {
        await clickControl('preview-later');
      } else if (delta === -6) {
        await clickControl('preview-earlier');
      } else {
        await typeBrief(`move cut to frame ${nextSplit}`);
        await clickControl('brief-preview');
      }
      return observe();
    },
    async apply() {
      await clickControl('apply');
      return observe();
    },
    async capture(label) {
      if (!recordDir) return;
      await paint();
      const { data } = await chrome.call('Page.captureScreenshot', { format: 'png' });
      const index = frames.length + 1;
      const file = `${String(index).padStart(3, '0')}-${label}.png`;
      writeFileSync(join(recordDir, file), Buffer.from(data, 'base64'), { mode: 0o600 });
      frames.push({
        index,
        session: sessionNumber,
        file,
        label,
        elapsedMs: Math.round(performance.now() - startedAll),
      });
    },
    get runtimeErrors() {
      return chrome.runtimeErrors;
    },
    async close() {
      await chrome.close();
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

function parseCliArgs(argv) {
  let outDir = null;
  let recordDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      outDir = argv[++i] ?? null;
      if (!outDir || outDir.startsWith('--')) throw new Error('--out requires a directory path');
    } else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length);
      if (!outDir) throw new Error('--out= requires a directory path');
    } else if (arg === '--record') {
      recordDir = argv[++i] ?? null;
      if (!recordDir || recordDir.startsWith('--')) throw new Error('--record requires a directory path');
    } else if (arg.startsWith('--record=')) {
      recordDir = arg.slice('--record='.length);
      if (!recordDir) throw new Error('--record= requires a directory path');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return {
    outDir: outDir ? resolve(outDir) : null,
    recordDir: recordDir ? resolve(recordDir) : null,
  };
}

async function runCli(argv) {
  const { outDir, recordDir } = parseCliArgs(argv);
  const startedAll = performance.now();
  const ownedWorkDir = !outDir;
  const workDir = outDir ?? mkdtempSync(join(tmpdir(), 'cutroom-v2-e2e-'));
  if (recordDir) {
    mkdirSync(recordDir, { recursive: true, mode: 0o700 });
  }

  const assetServer = await serve(0);
  const url = `${assetServer.url}studio-v2.html`;
  const frames = [];

  try {
    const report = await runStudioV2Pipeline({
      workDir,
      trainingConsent: true,
      mode: 'chrome-cdp',
      frames,
      driverFactory: (sessionNumber, opts = {}) =>
        createChromeDriver({
          url,
          sessionNumber,
          initialSplit: opts.initialSplit ?? 180,
          recordDir,
          frames,
          startedAll,
        }),
    });

    const json = JSON.stringify(report, null, 2) + '\n';
    if (recordDir) {
      writeFileSync(join(recordDir, 'e2e-report.json'), json, { mode: 0o600 });
    }
    if (outDir) {
      writeFileSync(join(workDir, 'e2e-report.json'), json, { mode: 0o600 });
    }
    return report;
  } finally {
    try {
      assetServer.close();
    } catch {
      // Ignore server close error.
    }
    if (ownedWorkDir) {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await runCli(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.passed ? 0 : 1;
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          passed: false,
          mode: 'chrome-cdp',
          sessions: 2,
          duplicateEditPrevented: false,
          finalSplit: null,
          checks: [],
          frames: [],
          errors: [String(err?.message ?? err)],
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  }
}
