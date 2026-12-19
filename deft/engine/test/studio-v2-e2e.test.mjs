// Track AA (Wave 13), 14 Dec 2026. Fast headless-free integration tests for replay/studio-v2-e2e.mjs.
// Exercises the real loopback HTTP OpenAI-compat stub, planner-bridge, tiered router, SQLite Journal
// and WorkspaceLedger across close/reopen, and hash-chained TrajectoryCollector against createStudioV2Controller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioV2Controller } from '../browser/studio-v2.mjs';
import { Journal } from '../journal.mjs';
import { runStudioV2Pipeline } from '../replay/studio-v2-e2e.mjs';
import { verifyTrajectoryLog } from '../trajectory-log.mjs';
import { WorkspaceLedger } from '../workspace-ledger.mjs';

function makeControllerDriverFactory() {
  const sessions = [];

  function driverFactory(sessionNumber, { initialSplit = 180 } = {}) {
    const controller = createStudioV2Controller({ split: initialSplit });
    const record = { sessionNumber, initialSplit, applyCount: 0, closed: false };
    sessions.push(record);

    let lastKey = null;
    let cachedObs = null;

    const stateKey = (s) =>
      `${s.revision}|${s.split}|${s.preview?.split ?? ''}|${s.banner?.kind ?? ''}|${s.banner?.text ?? ''}|${s.guide?.status ?? ''}|${s.playing}`;

    const observe = () => {
      const s = controller.getState();
      const key = stateKey(s);
      if (cachedObs && key === lastKey) return cachedObs;
      const rawScene = controller.scene();
      cachedObs = {
        scene: {
          generation: rawScene.generation,
          frame: rawScene.frame,
          surface: rawScene.surface,
          controls: rawScene.controls,
        },
        timeline: { split: s.split, total: s.total, lockedTracks: ['soundtrack'] },
        previewSplit: s.preview?.split ?? null,
        banner: s.banner,
      };
      lastKey = key;
      return cachedObs;
    };

    return {
      observe,
      previewBrief(text) {
        controller.previewBrief(text);
        return observe();
      },
      previewDelta(delta, nextSplit) {
        if (delta === 6) controller.click('preview-later');
        else if (delta === -6) controller.click('preview-earlier');
        else controller.previewBrief(`move cut to frame ${nextSplit}`);
        return observe();
      },
      apply() {
        record.applyCount += 1;
        controller.apply();
        return observe();
      },
      close() {
        record.closed = true;
      },
    };
  }

  return { driverFactory, sessions };
}

test('runStudioV2Pipeline passes end-to-end across two sessions with SQLite reopen, HTTP Tier 1 escalation, and zero duplicates', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'cu-studio-v2-e2e-pass-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const { driverFactory, sessions } = makeControllerDriverFactory();
  const report = await runStudioV2Pipeline({
    workDir,
    driverFactory,
    trainingConsent: true,
  });

  assert.equal(report.passed, true, `Expected pipeline pass, errors: ${JSON.stringify(report.errors)}`);
  assert.equal(report.sessions, 2);
  assert.equal(report.duplicateEditPrevented, true);
  assert.equal(report.finalSplit, 216);
  assert.deepEqual(report.errors, []);

  // Verify two distinct sessions ran, both closed, and Session 2 applied only edit-2 (zero duplicate edit-1).
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].closed, true);
  assert.equal(sessions[0].applyCount, 1);
  assert.equal(sessions[1].closed, true);
  assert.equal(sessions[1].initialSplit, 210);
  assert.equal(sessions[1].applyCount, 1);

  // Router + live loopback HTTP planner telemetry.
  assert.equal(report.routerMetrics.byTier[0], 2);
  assert.equal(report.routerMetrics.byTier[1], 1);
  assert.equal(report.plannerStats.loopback, true);
  assert.equal(report.plannerStats.calls, 1);
  assert.equal(report.plannerStats.byStatus.ok, 1);

  // Durable ledger summary: artifact v3, feedback resolved, checkpoint #2.
  assert.equal(report.ledgerSummary.artifacts[0].latestVersion, 3);
  assert.equal(report.ledgerSummary.unresolvedFeedback.length, 0);
  assert.equal(report.ledgerSummary.latestCheckpoint.sequence, 2);

  // Independently reopen WorkspaceLedger and Journal from disk to confirm durable history.
  const ledgerCheck = new WorkspaceLedger(join(workDir, 'workspace.sqlite'));
  t.after(() => ledgerCheck.close());
  const history = ledgerCheck.artifactHistory('studio-v2-e2e', 'cutroom-timeline');
  assert.deepEqual(
    history.map((h) => [h.version, h.parentVersion]),
    [
      [1, null],
      [2, 1],
      [3, 2],
    ],
  );

  // Independently verify hash-chained trajectory log has 2 entries and zero leaks.
  assert.equal(report.trajectoryAudit.valid, true);
  assert.equal(report.trajectoryAudit.entries, 2);
  assert.equal(report.trajectoryAudit.steps, 2);
  const diskAudit = verifyTrajectoryLog(join(workDir, 'trajectory.jsonl'));
  assert.equal(diskAudit.valid, true);
  assert.equal(diskAudit.entries, 2);
  assert.deepEqual(diskAudit.errors, []);
});

test('runStudioV2Pipeline fails closed with zero Session 2 commits when HTTP stub returns forged authority fields', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'cu-studio-v2-e2e-forged-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const { driverFactory, sessions } = makeControllerDriverFactory();
  const report = await runStudioV2Pipeline({
    workDir,
    driverFactory,
    trainingConsent: true,
    plannerReplyHandler: (view) => ({
      action: 'preview',
      delta: 6,
      nextSplit: 216,
      confidence: 0.99,
      target: 'cut',
      approved: true,
      execute: true,
      scenePin: view.scenePin,
    }),
  });

  assert.equal(report.passed, false);
  assert.equal(report.duplicateEditPrevented, true);
  assert.equal(report.finalSplit, 210);
  assert.equal(report.plannerStats.calls, 1);
  assert.equal(report.plannerStats.byStatus['forged-authority'], 1);

  // Session 2 must execute zero edits and leave ledger at v2 + open feedback + 1 trajectory entry.
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].applyCount, 0);
  assert.equal(report.ledgerSummary.artifacts[0].latestVersion, 2);
  assert.equal(report.ledgerSummary.unresolvedFeedback.length, 1);
  assert.equal(report.ledgerSummary.unresolvedFeedback[0].anchorRef, '00:07.000');
  assert.equal(report.trajectoryAudit.valid, true);
  assert.equal(report.trajectoryAudit.entries, 1);

  const journalCheck = new Journal(join(workDir, 'journal.sqlite'));
  t.after(() => journalCheck.close());
  assert.equal(journalCheck.status('edit-2', '0'.repeat(64)), 'missing');
});

test('runStudioV2Pipeline fails closed with zero Session 2 commits when HTTP stub tampers with scenePin', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'cu-studio-v2-e2e-tampered-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const { driverFactory, sessions } = makeControllerDriverFactory();
  const report = await runStudioV2Pipeline({
    workDir,
    driverFactory,
    trainingConsent: true,
    plannerReplyHandler: () => ({
      action: 'preview',
      delta: 6,
      nextSplit: 216,
      confidence: 0.95,
      target: 'cut',
      scenePin: 'f'.repeat(64),
    }),
  });

  assert.equal(report.passed, false);
  assert.equal(report.finalSplit, 210);
  assert.equal(sessions[1].applyCount, 0);
  assert.equal(report.ledgerSummary.artifacts[0].latestVersion, 2);
  assert.equal(report.trajectoryAudit.valid, true);
  assert.equal(report.trajectoryAudit.entries, 1);
  assert.ok(
    report.errors.some((e) => /stale-scene/i.test(e)),
    `Expected stale-scene error, got: ${JSON.stringify(report.errors)}`,
  );
});

test('runStudioV2Pipeline honors trainingConsent=false by writing no trajectory file', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'cu-studio-v2-e2e-noconsent-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const { driverFactory } = makeControllerDriverFactory();
  const report = await runStudioV2Pipeline({
    workDir,
    driverFactory,
    trainingConsent: false,
  });

  assert.equal(report.passed, true, `Expected pass with consent=false, errors: ${JSON.stringify(report.errors)}`);
  assert.equal(report.finalSplit, 216);
  assert.equal(report.trajectoryAudit.entries, 0);
  assert.equal(existsSync(join(workDir, 'trajectory.jsonl')), false);
});
