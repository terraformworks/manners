import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const READY_TIMEOUT_MS = 6000;

function assertLocalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError('testReview requires a non-empty url');
  }
  const parsed = new URL(rawUrl);
  const ok =
    parsed.protocol === 'file:' ||
    ((parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'));
  if (!ok) throw new Error(`Refusing non-local review url: ${rawUrl}`);
}

const VISIBLE_EXPR = `(el) => {
  if (!el || el.hidden) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && Number.parseFloat(cs.opacity) !== 0;
}`;

async function readState(read) {
  return read(`(() => {
    const isVisible = ${VISIBLE_EXPR};
    const text = (id) => {
      const el = document.getElementById(id);
      return el ? (el.textContent || '').trim() : null;
    };
    const issues = Array.from(document.querySelectorAll('.issue')).filter(isVisible);
    const adjust = document.getElementById('adjust');
    return {
      ready: document.readyState === 'complete' && document.visibilityState === 'visible',
      issueCount: issues.length,
      issueIds: issues.map((el) => el.id),
      openCount: text('open-count'),
      selectedCode: text('selected-code'),
      projectedStock: text('projected-stock'),
      impact: text('impact'),
      details: text('details'),
      adjustVisible: Boolean(adjust && isVisible(adjust)),
      adjustEnabled: Boolean(adjust && !adjust.disabled),
    };
  })()`);
}

async function waitReady(read, paint, timeoutMs = READY_TIMEOUT_MS) {
  const deadline = performance.now() + timeoutMs;
  while (true) {
    try {
      const state = await readState(read);
      if (state?.ready && state.issueCount === 20 && state.openCount !== null && state.selectedCode !== null) {
        return state;
      }
      await paint();
    } catch (err) {
      if (!/context|navigat/i.test(err?.message || '')) throw err;
      await sleep(25);
    }
    if (performance.now() >= deadline) {
      throw new Error('Timed out waiting for stock review page readiness');
    }
  }
}

export async function testReview({ call, read, click, paint, capture, url } = {}) {
  for (const [name, fn] of Object.entries({ call, read, click, paint, capture })) {
    if (typeof fn !== 'function') throw new TypeError(`testReview requires ${name} function`);
  }
  assertLocalUrl(url);

  await call('Page.navigate', { url });
  const initial = await waitReady(read, paint);

  assert.equal(initial.issueCount, 20);
  assert.ok(initial.issueIds.includes('row-P001'), 'Expected row-P001 in initial issues');
  assert.ok(initial.issueIds.every((id) => /^row-P\d+$/.test(id)), 'Unexpected .issue id format');
  assert.equal(initial.openCount, '20');
  assert.equal(initial.selectedCode, 'BRM-7429');
  assert.equal(initial.adjustVisible, true);
  assert.equal(initial.adjustEnabled, true);

  // Preview correction on first item
  await click('adjust');
  await paint();
  const adjusted = await readState(read);
  assert.equal(adjusted.openCount, '19');
  assert.equal(adjusted.projectedStock, '194');
  assert.ok(adjusted.impact?.includes('part-01'), `Expected #impact to mention part-01, got: ${adjusted.impact}`);
  await capture('review-adjusted');
  // The verified correction path only accepts one change per preview.
  await click('row-P002');
  await paint();
  const blocked = await readState(read);
  assert.equal(blocked.openCount, '19');
  assert.equal(blocked.adjustEnabled, false, 'A second change needs a reset');
  await click('row-P001');
  await paint();

  // Toggle preview correction off and confirm restore
  await click('adjust');
  await paint();
  const restored = await readState(read);
  assert.equal(restored.openCount, '20');

  // Filter ambiguous issues, select row-P009, verify duplicate details and hidden #adjust
  await click('filter-ambiguous');
  await paint();
  const ambiguousList = await readState(read);
  assert.equal(ambiguousList.issueCount, 5);
  assert.ok(ambiguousList.issueIds.includes('row-P009'), 'Expected row-P009 in ambiguous filter');

  await click('row-P009');
  await paint();
  const ambiguousDetail = await readState(read);
  assert.ok(ambiguousDetail.details?.includes('S009'), 'Expected #details to mention S009');
  assert.ok(ambiguousDetail.details?.includes('S009-DUP'), 'Expected #details to mention S009-DUP');
  assert.equal(ambiguousDetail.adjustVisible, false);
  await capture('review-ambiguous');

  // Filter missing issues (5) then restore all (20)
  await click('filter-missing');
  await paint();
  const missing = await readState(read);
  assert.equal(missing.issueCount, 5);

  await click('filter-all');
  await paint();
  const all = await readState(read);
  assert.equal(all.issueCount, 20);
  assert.equal(all.openCount, '20');
  await click('adjust');
  await click('reset');
  assert.equal((await readState(read)).openCount, '20');

  return {
    passed: true,
    initialCount: initial.issueCount,
    selectedCode: initial.selectedCode,
    adjustedOpenCount: adjusted.openCount,
    projectedStock: adjusted.projectedStock,
    impact: adjusted.impact,
    restoredOpenCount: restored.openCount,
    ambiguousCount: ambiguousList.issueCount,
    ambiguousAdjustVisible: ambiguousDetail.adjustVisible,
    missingCount: missing.issueCount,
    allCount: all.issueCount,
    screenshots: ['review-adjusted', 'review-ambiguous'],
  };
}
