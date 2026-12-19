import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRollHistory } from '../browser/roll-history.mjs';

const valid = (over = {}) => ({
  original: 180,
  corrected: 150,
  generation: 2,
  before: 150,
  after: 156,
  ...over,
});

test('describes discarded and replacement +6 proposals with neutral wording', () => {
  const input = valid();
  const snap = JSON.stringify(input);
  const out = describeRollHistory(input);

  assert.deepEqual(Object.keys(out).sort(), ['text', 'title']);
  assert.equal(out.title, 'Updated proposal (150 → 156)');
  assert.equal(
    out.text,
    'The cut changed from 180 to 150. The 180 → 186 preview was discarded. The new proposal is 150 → 156.',
  );
  assert.doesNotMatch(out.text, /\b(sav(e|ed|ing)|approv(e|ed|al)|you|user|owner|agent|applied)\b/i);
  assert.equal(JSON.stringify(input), snap);

  const low = describeRollHistory({ original: 234, corrected: 120, generation: 5, before: 120, after: 126 });
  assert.equal(low.title, 'Updated proposal (120 → 126)');
  assert.match(low.text, /234 → 240/);
  assert.match(low.text, /120 → 126/);

  const high = describeRollHistory({ original: 120, corrected: 234, generation: 2, before: 234, after: 240 });
  assert.equal(high.title, 'Updated proposal (234 → 240)');
  assert.match(high.text, /120 → 126/);
  assert.match(high.text, /234 → 240/);
});

test('describes discarded and replacement -6 proposals and validates inferred old/new bounds', () => {
  const earlier = describeRollHistory({
    original: 180,
    corrected: 150,
    generation: 2,
    before: 150,
    after: 144,
  });
  assert.deepEqual(Object.keys(earlier).sort(), ['text', 'title']);
  assert.equal(earlier.title, 'Updated proposal (150 → 144)');
  assert.equal(
    earlier.text,
    'The cut changed from 180 to 150. The 180 → 174 preview was discarded. The new proposal is 150 → 144.',
  );
  assert.doesNotMatch(earlier.text, /\b(sav(e|ed|ing)|approv(e|ed|al)|you|user|owner|agent|applied)\b/i);

  const lowEdge = describeRollHistory({
    original: 240,
    corrected: 126,
    generation: 3,
    before: 126,
    after: 120,
  });
  assert.equal(lowEdge.title, 'Updated proposal (126 → 120)');
  assert.match(lowEdge.text, /240 → 234/);
  assert.match(lowEdge.text, /126 → 120/);

  const highEdge = describeRollHistory({
    original: 126,
    corrected: 240,
    generation: 2,
    before: 240,
    after: 234,
  });
  assert.equal(highEdge.title, 'Updated proposal (240 → 234)');
  assert.match(highEdge.text, /126 → 120/);
  assert.match(highEdge.text, /240 → 234/);

  // Out-of-bounds inferred old destination or new destination
  assert.equal(describeRollHistory({ original: 240, corrected: 180, generation: 2, before: 180, after: 186 }), null);
  assert.equal(describeRollHistory({ original: 120, corrected: 180, generation: 2, before: 180, after: 174 }), null);
  assert.equal(describeRollHistory({ original: 125, corrected: 180, generation: 2, before: 180, after: 174 }), null);
  assert.equal(describeRollHistory({ original: 180, corrected: 120, generation: 2, before: 120, after: 114 }), null);
  assert.equal(describeRollHistory({ original: 180, corrected: 240, generation: 2, before: 240, after: 246 }), null);
});

test('rejects type traps, stale generations, out-of-range cuts, and inconsistent positions', () => {
  for (const bad of [null, undefined, 'x', 42, [], true]) {
    assert.equal(describeRollHistory(bad), null);
  }
  for (const trap of [new Number(150), '150', 150n, 150.5, NaN, Infinity, true, null, undefined]) {
    assert.equal(describeRollHistory(valid({ original: trap })), null);
    assert.equal(describeRollHistory(valid({ corrected: trap, before: trap })), null);
    assert.equal(describeRollHistory(valid({ after: trap })), null);
  }
  for (const generation of [1, 0, -2, 2.5, '2', new Number(2), 2n, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(describeRollHistory(valid({ generation })), null);
  }
  for (const cut of [119, 235, 240, 0, -6]) {
    assert.equal(describeRollHistory(valid({ original: cut })), null);
    assert.equal(describeRollHistory(valid({ corrected: cut, before: cut, after: cut + 6 })), null);
  }
  assert.equal(describeRollHistory(valid({ original: 150, corrected: 150, before: 150, after: 156 })), null);
  assert.equal(describeRollHistory(valid({ corrected: 150, before: 156, after: 162 })), null);
  assert.equal(describeRollHistory(valid({ before: 150, after: 155 })), null);
  assert.equal(describeRollHistory(valid({ before: 150, after: 145 })), null);
  assert.equal(describeRollHistory(valid({ before: 150, after: 186 })), null);
});
