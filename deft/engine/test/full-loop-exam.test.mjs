import test from 'node:test';
import assert from 'node:assert/strict';
import { runFullLoopExam } from '../replay/full-loop-exam.mjs';

test('runFullLoopExam passes all 4 integrated stages and returns valid JSON report', async () => {
  const report = await runFullLoopExam();

  assert.equal(report.passed, true, `Full-loop exam failed: ${JSON.stringify(report.failures)}`);
  assert.deepEqual(report.failures, []);
  assert.ok(Number.isSafeInteger(report.totalChecks) && report.totalChecks >= 25);
  assert.equal(report.stages.length, 4);

  const ids = report.stages.map((s) => s.id);
  assert.deepEqual(ids, [
    'show-it-once-compile-and-probe',
    'ui-drift-and-self-repair',
    'tiered-router-and-freshness',
    'studio-v2-guide-takeover-execute',
  ]);

  for (const stage of report.stages) {
    assert.equal(stage.passed, true, `Stage ${stage.id} failed: ${stage.error}`);
    assert.ok(typeof stage.elapsedMs === 'number' && Number.isFinite(stage.elapsedMs) && stage.elapsedMs >= 0);
    assert.ok(Number.isSafeInteger(stage.checks) && stage.checks > 0);
  }

  const byId = Object.fromEntries(report.stages.map((s) => [s.id, s.details]));
  assert.equal(byId['show-it-once-compile-and-probe'].resolved, 3);
  assert.equal(byId['show-it-once-compile-and-probe'].abstained, 3);
  assert.equal(byId['show-it-once-compile-and-probe'].falseTargets, 0);

  assert.equal(byId['ui-drift-and-self-repair'].repairedVersion, 2);
  assert.equal(byId['ui-drift-and-self-repair'].replayedTargetId, 'v2-confirm');

  assert.equal(byId['tiered-router-and-freshness'].reflexNextSplit, 210);
  assert.equal(byId['tiered-router-and-freshness'].audioRefusalReason, 'locked-track');
  assert.equal(byId['tiered-router-and-freshness'].escalatedTier, 2);
  assert.deepEqual(byId['tiered-router-and-freshness'].modelCalls, { fast: 1, deep: 1 });

  assert.equal(byId['studio-v2-guide-takeover-execute'].appliedSliderSplit, 195);
  assert.equal(byId['studio-v2-guide-takeover-execute'].restoredAfterUndo, 180);
  assert.equal(byId['studio-v2-guide-takeover-execute'].handoffStatus, 'handoff-execute');
  assert.equal(byId['studio-v2-guide-takeover-execute'].finalSplit, 186);

  // Report must be cleanly JSON-serializable without loss.
  const roundTrip = JSON.parse(JSON.stringify(report));
  assert.deepEqual(roundTrip, report);
});
