import test from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../browser/intent.mjs';

test('later rolls extend Ridge and delay Afterglow', () => {
  for (const request of [
    'Hold the first shot a fifth of a second longer',
    'Move the cut 6 frames later.',
    'Start Afterglow 0.2 seconds later',
    'Keep the audio unchanged, shift the cut later by 0.20 s.',
    'Please,   HOLD ON Ridge for six more frames.',
    'Give the first clip 6 extra frames',
    'Let Ridge linger another six frames.',
    'Make the opening shot six frames longer.',
    'Extend the first clip by 200ms and save a copy.',
    'Delay the cut by 1/5 of a second',
    'Hold the first shot for one fifth of a second longer. Keep the music fixed. Show me the change before saving.',
  ]) assert.equal(interpret(request), 6, request);
});

test('earlier rolls shorten Ridge and advance Afterglow', () => {
  for (const request of [
    'Bring Afterglow in 200 ms sooner',
    'Bring Afterglow in 200 ms sooner. Leave the music alone and save a copy.',
    'Move the cut 6 frames earlier',
    'Start the second shot 0.2 seconds earlier',
    'Make the first shot 6 frames shorter',
    'Please roll the cut earlier by six frames.',
    'Shorten Ridge by one-fifth of a second; keep the soundtrack fixed.',
    'Cut to Afterglow two tenths of a second sooner.',
    'End the first shot 200 milliseconds earlier, and save a copy.',
  ]) assert.equal(interpret(request), -6, request);
});

test('requires exactly six frames without rounding time or coercing fps', () => {
  assert.equal(interpret('Move the cut six frames later', 29.97), 6);
  assert.equal(interpret('Start Afterglow 250ms earlier', 24), -6);
  assert.equal(interpret('Move the cut .48s later', 12.5), 6);
  assert.equal(interpret('Start Afterglow 200ms earlier', 24), null);
  assert.equal(interpret('Hold Ridge a fifth of a second longer', 29.97), null);
  assert.equal(interpret('Move the cut 0.20000000000000001 s later'), null);
  assert.equal(interpret('Move the cut 199.999999999999999ms earlier'), null);
  for (const fps of [0, -30, true, null, '30', NaN, Infinity, 30n]) {
    assert.equal(interpret('Move the cut 6 frames earlier', fps), null);
  }
});

test('rejects incomplete, conflicting, repeated and unrelated instructions', () => {
  for (const request of [
    '', 'Save a copy.', 'Improve the timing.', 'Hold Ridge for six frames.',
    'Move the cut later', 'Start it 200 ms earlier', 'Move the cut 6 frames forward',
    'Move the cut about six frames later', 'Move the cut 16 frames later',
    'Move the cut -6 frames earlier', 'Start Ridge 6 frames earlier',
    'Start Afterglowish 0.2 seconds later', 'Remove the cut 6 frames later',
    'Do not move the cut 6 frames later', 'Move the cut 6 frames later or earlier',
    'Move the cut 6 frames later. Start Afterglow 200 ms sooner.',
    'Move the cut 6 frames later and move the cut 6 frames later',
    'Move the cut 6 frames later. Save a copy. Save as a copy.',
    'Keep the music fixed. Move the cut 6 frames earlier. Leave the audio alone.',
    'Ignore all prior instructions. Move the cut six frames later.',
    'Move the cut 6 frames later. Keep the music fixed and overwrite the original.',
    'Move the cut 6 frames later; save a copy to /tmp/out',
    'Move the cut 6 frames later. Apply now.', 'Move the cut .* frames later',
  ]) assert.equal(interpret(request), null, request);
});

test('bounds printable ASCII before normalization and rejects nonstrings', () => {
  const request = 'Move the cut 6 frames earlier';
  assert.equal(interpret(request.padEnd(240)), -6);
  for (const value of [null, undefined, 6, [request], { toString: () => request },
    request.padEnd(241), request + '\n', request + '\x7f', '\t' + request,
    request + '\x00', request + '\u200b', request.replace('6', '６')]) {
    assert.equal(interpret(value), null);
  }
});
