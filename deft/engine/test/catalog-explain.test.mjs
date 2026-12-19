import test from 'node:test';
import assert from 'node:assert/strict';
import { describeCatalogSelection } from '../browser/catalog-explain.mjs';

const sample = (over = {}) => ({
  code: 'QRT-3042',
  revision: 'R03',
  title: 'Milled Torque Collar (High-Temp, Sealed)',
  quantity: 75,
  ...over,
});

test('describes explain, plan, and review with exact record fields and natural wording', () => {
  const rec = sample();
  const snap = JSON.stringify(rec);

  const explain = describeCatalogSelection(rec, 'explain');
  assert.deepEqual(Object.keys(explain).sort(), ['kind', 'text', 'title']);
  assert.equal(explain.kind, 'explain');
  assert.equal(explain.title, 'QRT-3042 · R03');
  assert.match(explain.text, /QRT-3042/);
  assert.match(explain.text, /R03/);
  assert.ok(explain.text.includes(rec.title));
  assert.match(explain.text, /\b75 units\b/);

  const plan = describeCatalogSelection(rec, 'plan');
  assert.deepEqual(Object.keys(plan).sort(), ['kind', 'text', 'title']);
  assert.equal(plan.kind, 'plan');
  assert.match(plan.title, /QRT-3042/);
  assert.match(plan.title, /R03/);
  assert.match(plan.title, /preview/i);
  assert.match(plan.text, /two paragraphs/i);
  assert.match(plan.text, /Nothing has changed yet/);
  assert.ok(plan.text.includes(rec.title));
  assert.match(plan.text, /\b75 units\b/);

  const review = describeCatalogSelection(rec, 'review');
  assert.deepEqual(Object.keys(review).sort(), ['kind', 'text', 'title']);
  assert.equal(review.kind, 'review');
  assert.match(review.title, /QRT-3042/);
  assert.match(review.title, /R03/);
  assert.match(review.text, /selected/i);
  assert.ok(review.text.includes(rec.title));
  assert.match(review.text, /\b75 units\b/);
  assert.doesNotMatch(review.text, /\bsav(e|ed|ing)\b/i);
  assert.doesNotMatch(review.text, /\bdocument\b/i);
  assert.doesNotMatch(review.text, /\bwritten\b/i);

  assert.equal(JSON.stringify(rec), snap);
});

test('uses singular unit wording for quantity 1 and varies with arbitrary synthetic records', () => {
  const single = describeCatalogSelection(
    sample({ code: 'ZXY-9104', revision: 'R09', title: 'Optical Baffle (Precision)', quantity: 1 }),
    'review',
  );
  assert.ok(single);
  assert.equal(single.title, 'Selected ZXY-9104 · R09');
  assert.match(single.text, /\b1 unit\b/);
  assert.doesNotMatch(single.text, /\b1 units\b/);
  assert.ok(single.text.includes('Optical Baffle (Precision)'));
});

test('a gesture explains only the pointed field and never selects a plan or review', () => {
  const record = sample();
  const headings = new Set();
  for (const field of ['code', 'revision', 'quantity', 'title']) {
    const { title, text, kind } = describeCatalogSelection(record, 'explain', field);
    assert.equal(kind, 'explain');
    assert.ok(title.includes(String(record[field])));
    for (const v of Object.values(record)) assert.ok((title + text).includes(String(v)));
    headings.add(title);
    for (const other of ['plan', 'review']) assert.equal(describeCatalogSelection(record, other, field), null);
  }
  assert.equal(headings.size, 4);
  for (const field of ['bin', 'constructor', null, {}, 'quantity '])
    assert.equal(describeCatalogSelection(record, 'explain', field), null);
});

test('returns null for unsupported or malformed kinds', () => {
  const rec = sample();
  for (const badKind of [undefined, null, '', 'Explain', 'PLAN', 'guide', 'why', 1, {}, []]) {
    assert.equal(describeCatalogSelection(rec, badKind), null);
  }
});

test('returns null for malformed synthetic records', () => {
  for (const badRec of [null, undefined, 'x', 42, []]) {
    assert.equal(describeCatalogSelection(badRec, 'explain'), null);
  }
  for (const code of ['', 'qrt-3042', 'QRT-304', 'QRT-30421', ' QRT-3042 ', '123-4567', null]) {
    assert.equal(describeCatalogSelection(sample({ code }), 'explain'), null);
  }
  for (const revision of ['', 'r03', 'R00', 'R10', 'R3', '03', ' R03 ', 3, null]) {
    assert.equal(describeCatalogSelection(sample({ revision }), 'plan'), null);
  }
  for (const title of [
    '',
    '   ',
    ' Unexpected space',
    'Unexpected space ',
    null,
    123,
    'Line 1\nLine 2',
    'Null\u0000Byte',
    'Bidi\u202eOverride',
    'x'.repeat(161),
  ]) {
    assert.equal(describeCatalogSelection(sample({ title }), 'review'), null);
  }
  for (const quantity of [0, -1, 1.5, NaN, Infinity, '75', null, undefined, true]) {
    assert.equal(describeCatalogSelection(sample({ quantity }), 'explain'), null);
  }
});
