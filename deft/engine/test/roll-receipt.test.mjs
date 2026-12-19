import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRollReceipt } from '../browser/roll-receipt.mjs';

const valid = (over = {}) => ({
  before: 180,
  after: 186,
  delta: 6,
  frames: 360,
  originalPreserved: true,
  correctedPreserved: false,
  ...over,
});

const forbidden = /\b(audio|music|sound|approv(e|ed|al)|you|user|owner|agent)\b/i;

test('describes verified +6 and -6 synthetic Blender duplicate receipts', () => {
  const plus = describeRollReceipt(valid());
  assert.deepEqual(Object.keys(plus).sort(), ['kind', 'text', 'title']);
  assert.equal(plus.kind, 'review');
  assert.equal(plus.title, 'Verified Blender duplicate (180 → 186)');
  assert.match(plus.text, /frame 180 to 186/);
  assert.match(plus.text, /all 360 frames checked/i);
  assert.match(plus.text, /original preserved/i);
  assert.doesNotMatch(plus.text, /corrected/i);
  assert.doesNotMatch(plus.text, forbidden);

  const minus = describeRollReceipt(valid({ before: 240, after: 234, delta: -6, correctedPreserved: true }));
  assert.equal(minus.kind, 'review');
  assert.equal(minus.title, 'Verified Blender duplicate (240 → 234)');
  assert.match(minus.text, /frame 240 to 234/);
  assert.match(minus.text, /original and corrected input preserved/i);
  assert.doesNotMatch(minus.text, forbidden);

  assert.equal(describeRollReceipt(valid({ before: 120, after: 126, delta: 6 }))?.kind, 'review');
});

test('rejects bad types, keys, bounds, deltas, and preservation flags', () => {
  for (const bad of [null, undefined, 'x', 42, []]) assert.equal(describeRollReceipt(bad), null);
  assert.equal(describeRollReceipt({ ...valid(), extra: 1 }), null);
  const { delta: _, ...missing } = valid();
  assert.equal(describeRollReceipt(missing), null);
  for (const over of [
    { before: 119, after: 125 }, { before: 235, after: 241 }, { before: '180' }, { before: new Number(180) },
    { after: 185 }, { delta: -6 }, { delta: 0 }, { delta: '6' }, { frames: 359 }, { frames: '360' },
    { originalPreserved: false }, { originalPreserved: 1 }, { correctedPreserved: 0 }, { correctedPreserved: null },
  ]) {
    assert.equal(describeRollReceipt(valid(over)), null);
  }
});
