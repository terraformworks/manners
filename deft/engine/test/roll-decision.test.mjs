import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRollDecision } from '../browser/roll-decision.mjs';

const scene = (cut = 180, over = {}) => ({ cut, fps: 30, total: 360, ...over });
const forbidden = /\b(approv(e|ed|al)|sav(e|ed|ing)|you|user|owner|agent|applied)\b/i;

test('describes +6 and -6 previews with direction, absolute frames, fixed music, and preview-only copy', () => {
  const later = describeRollDecision(scene(180), { action: 'preview', next: 186 });
  assert.deepEqual(Object.keys(later).sort(), ['kind', 'text', 'title']);
  assert.equal(later.kind, 'plan');
  assert.match(later.title, /Ridge.*longer/i);
  assert.match(later.text, /6 frames later/i);
  assert.match(later.text, /frame 180 to 186/);
  assert.match(later.text, /music stays fixed/i);
  assert.match(later.text, /preview only/i);
  assert.doesNotMatch(later.text, forbidden);

  const earlier = describeRollDecision(scene(180), { action: 'preview', next: 174 });
  assert.equal(earlier.kind, 'plan');
  assert.match(earlier.text, /6 frames earlier/i);
  assert.match(earlier.text, /frame 180 to 174/);
  assert.match(earlier.text, /music stays fixed/i);
  assert.match(earlier.text, /preview only/i);
  assert.doesNotMatch(earlier.text, forbidden);

  assert.equal(describeRollDecision(scene(120), { action: 'preview', next: 126 })?.kind, 'plan');
  assert.equal(describeRollDecision(scene(240), { action: 'preview', next: 234 })?.kind, 'plan');
  assert.equal(describeRollDecision(scene(120), { action: 'preview', next: 114 }), null);
  assert.equal(describeRollDecision(scene(240), { action: 'preview', next: 246 }), null);
});

test('describes keep and hold decisions including single-direction limits', () => {
  const keep = describeRollDecision(scene(180), { action: 'keep', next: null });
  assert.deepEqual(Object.keys(keep).sort(), ['kind', 'text', 'title']);
  assert.equal(keep.kind, 'review');
  assert.match(keep.text, /in place/i);
  assert.match(keep.text, /frame 180/);
  assert.doesNotMatch(keep.text, forbidden);

  const holdMid = describeRollDecision(scene(180), { action: 'hold', next: null });
  assert.equal(holdMid.kind, 'explain');
  assert.match(holdMid.title, /paused at frame 180/i);
  assert.match(holdMid.text, /earlier to 174/);
  assert.match(holdMid.text, /later to 186/);
  assert.match(holdMid.text, /\?$/);
  assert.doesNotMatch(holdMid.text, forbidden);

  const holdLow = describeRollDecision(scene(120), { action: 'hold', next: null });
  assert.equal(holdLow.kind, 'explain');
  assert.match(holdLow.text, /later to 126/);
  assert.doesNotMatch(holdLow.text, /earlier/i);
  assert.doesNotMatch(holdLow.text, forbidden);

  const holdHigh = describeRollDecision(scene(240), { action: 'hold', next: null });
  assert.equal(holdHigh.kind, 'explain');
  assert.match(holdHigh.text, /earlier to 234/);
  assert.doesNotMatch(holdHigh.text, /later/i);
  assert.doesNotMatch(holdHigh.text, forbidden);
});

test('rejects invalid types, keys, ranges, and inconsistent next values', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    assert.equal(describeRollDecision(bad, { action: 'keep', next: null }), null);
    assert.equal(describeRollDecision(scene(), bad), null);
  }
  // Extra or missing keys
  assert.equal(describeRollDecision({ ...scene(), extra: 1 }, { action: 'keep', next: null }), null);
  assert.equal(describeRollDecision({ cut: 180, fps: 30 }, { action: 'keep', next: null }), null);
  assert.equal(describeRollDecision(scene(), { action: 'keep', next: null, extra: true }), null);
  assert.equal(describeRollDecision(scene(), { action: 'keep' }), null);
  const hidden = Object.defineProperty({action:'keep',next:null},'command',{value:'save'});
  assert.equal(describeRollDecision(scene(), hidden), null);

  // Bad scene values & type traps
  for (const badScene of [
    scene(119),
    scene(241),
    scene(180.5),
    scene('180'),
    scene(new Number(180)),
    scene(180, { fps: 24 }),
    scene(180, { total: 300 }),
  ]) {
    assert.equal(describeRollDecision(badScene, { action: 'keep', next: null }), null);
  }

  // Bad decision values
  for (const badDec of [
    { action: 'apply', next: 186 },
    { action: 'Preview', next: 186 },
    { action: 'preview', next: null },
    { action: 'preview', next: 180 },
    { action: 'preview', next: 185 },
    { action: 'preview', next: '186' },
    { action: 'keep', next: 180 },
    { action: 'keep', next: undefined },
    { action: 'hold', next: 186 },
    { action: 'hold', next: 0 },
  ]) {
    assert.equal(describeRollDecision(scene(180), badDec), null);
  }
});
