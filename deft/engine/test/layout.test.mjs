import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveControl } from '../layout.mjs';

const ctrl = (over = {}) => ({
  id: 'btn-save',
  role: 'button',
  label: 'Save',
  rect: [10, 20, 100, 40],
  surface: 'main',
  visible: true,
  enabled: true,
  protected: false,
  ...over,
});

const makeScene = (controls, over = {}) => ({
  generation: 1,
  frame: 1,
  surface: 'main',
  controls,
  ...over,
});

const makeIntent = (over = {}) => ({
  generation: 1,
  frame: 1,
  surface: 'main',
  role: 'button',
  label: 'Save',
  ...over,
});

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) out.push([items[i], ...p]);
  }
  return out;
}

test('resolves exact normalized role/label with opaque id/surface and no mutation', () => {
  const target = ctrl({ id: 'ID_Save-01', role: '  Button ', label: '  Save\t\nCafé  ', surface: 'Main-1' });
  const neighbor = ctrl({ id: 'btn-cancel', label: 'Cancel', rect: [110, 20, 100, 40], surface: 'Main-1' });
  const scene = makeScene([target, neighbor], { surface: 'Main-1' });
  const intent = makeIntent({ surface: 'Main-1', role: 'button', label: 'Save Cafe\u0301' });
  const snap = JSON.stringify({ scene, intent });

  assert.equal(resolveControl(scene, intent), 'ID_Save-01');
  assert.equal(resolveControl(scene, {...intent,label:'save café'}), null);
  assert.equal(resolveControl(scene, makeIntent({ surface: 'main-1', label: 'save café' })), null);
  assert.equal(resolveControl(scene, makeIntent({ surface: ' Main-1 ', label: 'save café' })), null);
  assert.equal(JSON.stringify({ scene, intent }), snap);
});

test('is invariant across all shuffled control orders', () => {
  const ok = [
    ctrl({ id: 'a', label: 'Save', rect: [10, 10, 80, 30] }),
    ctrl({ id: 'b', label: 'Cancel', rect: [100, 10, 80, 30] }),
    ctrl({ id: 'c', label: 'Save', surface: 'other', rect: [200, 10, 80, 30] }),
    ctrl({ id: 'd', label: 'Save', visible: false, rect: [0, 0, 200, 200] }),
  ];
  for (const order of permutations(ok)) {
    assert.equal(resolveControl(makeScene(order), makeIntent()), 'a');
  }

  const occluded = [
    ctrl({ id: 'a', label: 'Save', rect: [10, 10, 80, 30] }),
    ctrl({ id: 'shield', role: 'dialog', label: '', rect: [0, 0, 120, 120] }),
    ctrl({ id: 'b', label: 'Cancel', rect: [200, 10, 80, 30] }),
  ];
  for (const order of permutations(occluded)) {
    assert.equal(resolveControl(makeScene(order), makeIntent()), null);
  }
});

test('rejects stale generation, frame, and surface', () => {
  const scene = makeScene([ctrl({ surface: 'doc-2' })], { generation: 3, frame: 12, surface: 'doc-2' });
  assert.equal(resolveControl(scene, makeIntent({ generation: 3, frame: 12, surface: 'doc-2' })), 'btn-save');
  assert.equal(resolveControl(scene, makeIntent({ generation: 2, frame: 12, surface: 'doc-2' })), null);
  assert.equal(resolveControl(scene, makeIntent({ generation: 4, frame: 12, surface: 'doc-2' })), null);
  assert.equal(resolveControl(scene, makeIntent({ generation: 3, frame: 11, surface: 'doc-2' })), null);
  assert.equal(resolveControl(scene, makeIntent({ generation: 3, frame: 13, surface: 'doc-2' })), null);
  assert.equal(resolveControl(scene, makeIntent({ generation: 3, frame: 12, surface: 'doc-1' })), null);
});

test('handles modal views and center occlusion rules', () => {
  const modalBtn = ctrl({ id: 'm-ok', label: 'Confirm', surface: 'modal', rect: [200, 200, 100, 40] });
  const bgHidden = ctrl({ id: 'bg-save', label: 'Save', surface: 'main', visible: false, rect: [180, 180, 200, 100] });
  const modalScene = makeScene([bgHidden, modalBtn], { surface: 'modal' });
  assert.equal(resolveControl(modalScene, makeIntent({ surface: 'main', label: 'Save' })), null);
  assert.equal(resolveControl(modalScene, makeIntent({ surface: 'modal', label: 'Confirm' })), 'm-ok');

  // Intervening visible modal/overlay on another surface occludes center
  const target = ctrl({ id: 't1', rect: [100, 100, 100, 40] }); // center (150, 120)
  const crossOverlay = ctrl({ id: 'ov', role: 'dialog', label: '', surface: 'modal', rect: [140, 110, 40, 40] });
  assert.equal(resolveControl(makeScene([target, crossOverlay]), makeIntent()), null);

  // Partial overlap away from center does not occlude; covering center edge does occlude
  const cornerOverlap = ctrl({ id: 'edge', label: 'Other', rect: [100, 100, 40, 20] });
  assert.equal(resolveControl(makeScene([target, cornerOverlap]), makeIntent()), 't1');
  const centerEdge = ctrl({ id: 'mid', label: 'Other', rect: [150, 100, 60, 40] });
  assert.equal(resolveControl(makeScene([target, centerEdge]), makeIntent()), null);
});

test('rejects decoys, ambiguities, and duplicate IDs', () => {
  // Substring label and wrong role decoys do not match
  const scene = makeScene([
    ctrl({ id: 'd1', label: 'Save As', rect: [0, 0, 80, 30] }),
    ctrl({ id: 'd2', role: 'link', label: 'Save', rect: [100, 0, 80, 30] }),
  ]);
  assert.equal(resolveControl(scene, makeIntent()), null);

  // Two active controls matching normalized label + role -> ambiguous
  const dupMatch = makeScene([
    ctrl({ id: 's1', label: 'Save', rect: [0, 0, 80, 30] }),
    ctrl({ id: 's2', label: '  save ', rect: [100, 0, 80, 30] }),
  ]);
  assert.equal(resolveControl(dupMatch, makeIntent()), null);

  // Duplicate ID anywhere in controls fails closed (even hidden/other surface)
  const dupId = makeScene([
    ctrl({ id: 'same-id', label: 'Save', rect: [0, 0, 80, 30] }),
    ctrl({ id: 'same-id', label: 'Cancel', surface: 'other', visible: false, rect: [100, 0, 80, 30] }),
  ]);
  assert.equal(resolveControl(dupId, makeIntent()), null);

  // Prototype property names work safely as opaque IDs
  const protoId = makeScene([ctrl({ id: '__proto__' })]);
  assert.equal(resolveControl(protoId, makeIntent()), '__proto__');
});

test('filters disabled, hidden, and protected controls', () => {
  assert.equal(resolveControl(makeScene([ctrl({ enabled: false })]), makeIntent()), null);
  assert.equal(resolveControl(makeScene([ctrl({ visible: false })]), makeIntent()), null);
  assert.equal(resolveControl(makeScene([ctrl({ protected: true })]), makeIntent()), null);

  // Disjoint disabled/protected controls do not cause ambiguity; occluding ones still block
  const live = ctrl({ id: 'live', rect: [10, 10, 80, 30] });
  const disabled = ctrl({ id: 'dis', enabled: false, rect: [120, 10, 80, 30] });
  const guarded = ctrl({ id: 'prot', protected: true, rect: [240, 10, 80, 30] });
  assert.equal(resolveControl(makeScene([live, disabled, guarded]), makeIntent()), 'live');

  const blockingDisabled = ctrl({ id: 'blk', enabled: false, label: 'Busy', rect: [0, 0, 100, 50] });
  assert.equal(resolveControl(makeScene([live, blockingDisabled]), makeIntent()), null);
});

test('handles recycled labels across frames and virtualized hidden rows', () => {
  const f1 = makeScene([ctrl({ id: 'row-1-del', label: 'Delete', rect: [10, 10, 80, 30] })], { frame: 1 });
  const f2 = makeScene(
    [
      ctrl({ id: 'row-1-del', label: 'Delete', visible: false, rect: [0, 0, 0, 0] }),
      ctrl({ id: 'row-2-del', label: 'Delete', rect: [10, 10, 80, 30] }),
    ],
    { frame: 2 },
  );

  assert.equal(resolveControl(f1, makeIntent({ frame: 1, label: 'Delete' })), 'row-1-del');
  assert.equal(resolveControl(f2, makeIntent({ frame: 1, label: 'Delete' })), null);
  assert.equal(resolveControl(f2, makeIntent({ frame: 2, label: 'Delete' })), 'row-2-del');
});

test('fails closed on malformed scene, intent, controls, and rects', () => {
  const valid = makeScene([ctrl()]);
  const intent = makeIntent();

  for (const bad of [null, undefined, 42, 'x', []]) {
    assert.equal(resolveControl(bad, intent), null);
    assert.equal(resolveControl(valid, bad), null);
  }
  for (const n of [0, -1, 1.5, NaN, Infinity, '1', null]) {
    assert.equal(resolveControl(makeScene([ctrl()], { generation: n }), makeIntent({ generation: n })), null);
    assert.equal(resolveControl(makeScene([ctrl()], { frame: n }), makeIntent({ frame: n })), null);
  }
  assert.equal(resolveControl(makeScene([ctrl()], { surface: '  ' }), makeIntent({ surface: '  ' })), null);
  assert.equal(resolveControl(valid, makeIntent({ role: '   ' })), null);
  assert.equal(resolveControl(valid, makeIntent({ label: '' })), null);
  assert.equal(resolveControl(makeScene('not-array'), intent), null);
  assert.equal(resolveControl(makeScene(Array(2)), intent), null);
  assert.equal(resolveControl(makeScene([ctrl(), null]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ id: ' ' })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ visible: 1 })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ enabled: 'yes' })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ protected: undefined })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ rect: [1, 2, 3] })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ rect: [1, 2, -10, 20] })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ rect: [1, 2, NaN, 20] })]), intent), null);
  assert.equal(resolveControl(makeScene([ctrl({ rect: [1, 2, 0, 20] })]), intent), null);
  // Malformed sibling after valid match still fails closed
  assert.equal(resolveControl(makeScene([ctrl(), ctrl({ id: 'bad', rect: [0, 0, Infinity, 10] })]), intent), null);
});
