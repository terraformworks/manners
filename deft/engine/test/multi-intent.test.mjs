import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FPS,
  MAX_DELTA_FRAMES,
  MIN_MARGIN_FRAMES,
  parseMultiIntent,
  buildAdjustableControls,
  clampSliderSplit,
} from '../browser/multi-intent.mjs';

const tl = (over = {}) => ({ split: 180, total: 360, ...over });

test('exports expected timeline constants', () => {
  assert.equal(FPS, 30);
  assert.equal(MAX_DELTA_FRAMES, 90);
  assert.equal(MIN_MARGIN_FRAMES, 6);
});

test('parses frames, ms, seconds, and fractional-word preview intents', () => {
  const cases = [
    ['hold Ridge 1 second longer', 30, 210, 'later'],
    ['extend first shot by 15 frames', 15, 195, 'later'],
    ['linger 0.5s longer', 15, 195, 'later'],
    ['hold first shot a fifth of a second longer', 6, 186, 'later'],
    ['extend Ridge by half a second', 15, 195, 'later'],
    ['bring Afterglow in 200 ms sooner', -6, 174, 'earlier'],
    ['trim 400ms earlier', -12, 168, 'earlier'],
    ['pull second shot 1.5 seconds earlier', -45, 135, 'earlier'],
    ['hold Ridge 1 second longer without moving the music', 30, 210, 'later'],
    ['Please, extend first shot by 15 frames and keep the audio locked.', 15, 195, 'later'],
  ];

  for (const [text, delta, nextSplit, direction] of cases) {
    const res = parseMultiIntent(text, tl());
    assert.equal(res.action, 'preview', text);
    assert.equal(res.delta, delta, text);
    assert.equal(res.nextSplit, nextSplit, text);
    assert.equal(res.direction, direction, text);
    assert.equal(typeof res.unitSummary, 'string');
    assert.ok(res.unitSummary.includes(direction));
    assert.equal(res.controls.proposedSplit, nextSplit);
    assert.equal(res.controls.currentSplit, 180);
    assert.equal(res.controls.minSplit, 90);
    assert.equal(res.controls.maxSplit, 270);
    assert.equal(res.controls.stepFrames, 1);
    assert.equal(res.controls.fps, 30);
  }
});

test('parses absolute target frame intents', () => {
  const later = parseMultiIntent('move cut to frame 210', tl());
  assert.equal(later.action, 'preview');
  assert.equal(later.delta, 30);
  assert.equal(later.nextSplit, 210);
  assert.equal(later.direction, 'later');
  assert.equal(later.controls.proposedSplit, 210);

  const earlier = parseMultiIntent('move the cut to frame 150', tl());
  assert.equal(earlier.action, 'preview');
  assert.equal(earlier.delta, -30);
  assert.equal(earlier.nextSplit, 150);
  assert.equal(earlier.direction, 'earlier');
});

test('parses explicit keep-unchanged intents', () => {
  for (const text of ['keep the cut where it is', 'leave it unchanged', "don't move the cut"]) {
    assert.deepEqual(parseMultiIntent(text, tl()), {
      action: 'keep',
      delta: 0,
      nextSplit: 180,
    });
  }
});

test('refuses non-exact millisecond and fractional durations without rounding', () => {
  for (const text of [
    'trim 50 ms earlier',
    'extend Ridge by 250ms',
    'linger 0.25s longer',
    'hold Ridge a quarter of a second longer',
    'extend first shot by 1.5 frames',
    'move cut to frame 210.5',
  ]) {
    const res = parseMultiIntent(text, tl());
    assert.equal(res.action, 'hold', text);
    assert.equal(res.reason, 'non-exact-duration', text);
  }
});

test('refuses any request modifying, muting, or moving locked audio/music/bed', () => {
  for (const text of [
    'mute the music',
    'move the audio 15 frames later',
    'shift the bed 200ms earlier',
    'trim the soundtrack by 10 frames',
    'extend Ridge by 15 frames and mute audio',
  ]) {
    const res = parseMultiIntent(text, tl());
    assert.equal(res.action, 'hold', text);
    assert.equal(res.reason, 'locked-track', text);
  }

  const custom = parseMultiIntent('trim voiceover by 6 frames earlier', tl({ lockedTracks: ['voiceover'] }));
  assert.deepEqual(custom, { action: 'hold', reason: 'locked-track' });
});

test('refuses ambiguous requests, zero delta, max-delta overflow, out-of-bounds, and contradictory directions', () => {
  for (const text of ['make it punchier', 'improve timing', 'keep the music fixed']) {
    const res = parseMultiIntent(text, tl());
    assert.equal(res.action, 'hold', text);
    assert.equal(res.reason, 'ambiguous', text);
  }

  for (const text of ['extend first shot by 0 frames', 'trim 0ms earlier', 'move cut to frame 180']) {
    assert.deepEqual(parseMultiIntent(text, tl()), { action: 'hold', reason: 'zero-delta' });
  }

  for (const text of ['extend first shot by 91 frames', 'hold Ridge 4 seconds longer', 'move cut to frame 271']) {
    assert.deepEqual(parseMultiIntent(text, tl()), { action: 'hold', reason: 'exceeds-max-delta' });
  }

  assert.deepEqual(parseMultiIntent('trim 20 frames earlier', tl({ split: 20 })), {
    action: 'hold',
    reason: 'out-of-bounds',
  });
  assert.deepEqual(parseMultiIntent('extend first shot by 15 frames', tl({ split: 345 })), {
    action: 'hold',
    reason: 'out-of-bounds',
  });
  assert.deepEqual(parseMultiIntent('move cut to frame 358', tl({ split: 300 })), {
    action: 'hold',
    reason: 'out-of-bounds',
  });

  for (const text of [
    'extend earlier',
    'extend first shot 15 frames earlier',
    'shorten Ridge 10 frames later',
    'linger 0.5s sooner',
    'move cut 6 frames earlier and later',
  ]) {
    assert.deepEqual(parseMultiIntent(text, tl()), { action: 'hold', reason: 'contradictory-direction' });
  }
});

test('computes adjustable slider bounds, edge-filtered presets, and strict clampSliderSplit', () => {
  const mid = buildAdjustableControls(tl(), 195);
  assert.deepEqual(
    mid.presets.map((p) => p.delta),
    [-30, -15, -6, 6, 15, 30],
  );
  assert.equal(mid.minSplit, 90);
  assert.equal(mid.maxSplit, 270);

  // Near left margin: split=18, total=120 -> minSplit=6, maxSplit=108 (-30 and -15 filtered out)
  const leftEdge = buildAdjustableControls({ split: 18, total: 120 }, 24);
  assert.equal(leftEdge.minSplit, 6);
  assert.equal(leftEdge.maxSplit, 108);
  assert.deepEqual(
    leftEdge.presets.map((p) => p.delta),
    [-6, 6, 15, 30],
  );
  assert.ok(leftEdge.presets.every((p) => p.split >= leftEdge.minSplit && p.split <= leftEdge.maxSplit));

  // Near right margin: split=345, total=360 -> minSplit=255, maxSplit=354 (+15 and +30 filtered out)
  const rightEdge = buildAdjustableControls({ split: 345, total: 360 }, 339);
  assert.equal(rightEdge.minSplit, 255);
  assert.equal(rightEdge.maxSplit, 354);
  assert.deepEqual(
    rightEdge.presets.map((p) => p.delta),
    [-30, -15, -6, 6],
  );

  // clampSliderSplit accepts valid integers and returns null for non-integer or out-of-bounds values
  assert.equal(clampSliderSplit(tl(), 90), 90);
  assert.equal(clampSliderSplit(tl(), 270), 270);
  assert.equal(clampSliderSplit(tl(), 89), null);
  assert.equal(clampSliderSplit(tl(), 271), null);
  assert.equal(clampSliderSplit(tl(), 180.5), null);
  assert.equal(clampSliderSplit(tl(), '180'), null);
  assert.equal(clampSliderSplit(tl(), NaN), null);
  assert.equal(buildAdjustableControls(tl(), 271), null);
});

test('rejects control/bidi chars, overly long text, and malformed timelines', () => {
  for (const badText of [
    '',
    '   ',
    null,
    42,
    'extend Ridge\nby 15 frames',
    'extend Ridge\u0000 by 15 frames',
    'extend Ridge\u202e by 15 frames',
    'a'.repeat(241),
  ]) {
    assert.deepEqual(parseMultiIntent(badText, tl()), { action: 'hold', reason: 'invalid-text' });
  }

  for (const badTl of [
    null,
    [],
    { split: 180, total: 50 },
    { split: 5, total: 360 },
    { split: 355, total: 360 },
    { split: 180.5, total: 360 },
    { split: 180, total: 360, lockedTracks: 'audio' },
  ]) {
    assert.deepEqual(parseMultiIntent('extend first shot by 15 frames', badTl), {
      action: 'hold',
      reason: 'invalid-timeline',
    });
    assert.equal(clampSliderSplit(badTl, 180), null);
    assert.equal(buildAdjustableControls(badTl, 180), null);
  }
});

// ---- Wave 16 security regressions (cross-provider audits, 14 Dec 2026) ----

test('H1: zero-width, soft hyphen, BOM and Unicode Tag characters fail closed as invalid-text, never ambiguous', () => {
  for (const text of [
    'mute the au​dio track',
    'mute the music‌',
    'move the sound‍track 6 frames later',
    'extend Ridge by 15 frames⁠',
    'extend Ridge by 15­ frames',
    '﻿extend Ridge by 15 frames',
    'extend Ridge by 15 frames\u{E0041}\u{E0042}',
  ]) {
    assert.deepEqual(parseMultiIntent(text, tl()), { action: 'hold', reason: 'invalid-text' }, JSON.stringify(text));
  }
  // Zero-width characters cannot smuggle a locked-track name either.
  assert.equal(parseMultiIntent('extend Ridge by 15 frames', tl({ lockedTracks: ['voice​over'] })).reason, 'invalid-timeline');
});

test('H8: caller lockedTracks can only add tracks, never unlock the soundtrack', () => {
  for (const lockedTracks of [[], ['captions'], ['voiceover', 'captions']]) {
    for (const text of ['mute the soundtrack', 'move the audio 15 frames later', 'shift the bed 200ms earlier', 'mute the music']) {
      assert.deepEqual(parseMultiIntent(text, tl({ lockedTracks })), { action: 'hold', reason: 'locked-track' },
        `${text} with ${JSON.stringify(lockedTracks)}`);
    }
  }
  assert.deepEqual(parseMultiIntent('trim captions by 6 frames earlier', tl({ lockedTracks: ['captions'] })),
    { action: 'hold', reason: 'locked-track' });
  // Unlocked edits still work with a custom list.
  assert.equal(parseMultiIntent('extend Ridge by 15 frames', tl({ lockedTracks: ['captions'] })).action, 'preview');
});
