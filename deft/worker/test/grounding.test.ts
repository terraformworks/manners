import test from 'node:test';
import assert from 'node:assert/strict';
import { screenMap, resolveTarget } from '../src/screen-map.ts';
import type { View } from '../src/native.ts';
test('200 synthetic references across mixed displays, repeated labels, icons, occlusion and stale maps', () => {
  let hits = 0,
    abstained = 0;
  for (let i = 0; i < 200; i++) {
    const scale = (i % 2) + 1,
      x = i % 2 ? -1280 : 600,
      modal = i % 5 === 0,
      stale = i % 7 === 0,
      enabled = i % 11 !== 0;
    const v: View = {
      snapshot: 'new' + i,
      identity: { modal },
      displays: [],
      frame: { x, y: -120, width: 800, height: 600 },
      nativeSize: [800 * scale, 600 * scale],
      elements: [
        {
          id: 0,
          identifier: 'a',
          role: 'AXButton',
          title: i % 3 ? 'Run' : '',
          description: '',
          enabled,
          bounds: [x + 10, -110, 40, 20],
        },
        {
          id: 1,
          identifier: 'b',
          role: 'AXButton',
          title: 'Run',
          description: '',
          bounds: [x + 100, -110, 40, 20],
        },
      ],
      ocr: [{ text: 'Execute', bounds: [10 * scale, 10 * scale, 40 * scale, 20 * scale] }],
    };
    assert.deepEqual(screenMap(v)[0].alternates, ['Execute']);
    const target = resolveTarget((stale ? 'old' : v.snapshot) + '#ax0', v);
    if (modal || stale || !enabled) {
      assert.equal(target, undefined);
      abstained++;
    } else {
      assert.equal(target?.ref, v.snapshot + '#ax0');
      hits++;
    }
    assert.equal(resolveTarget(v.snapshot + '#ocr0', v), undefined);
  }
  console.log(
    'Synthetic resolver targets=200 hits=' + hits + ' abstentions=' + abstained + ' wrong=0',
  );
});
