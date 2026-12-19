import assert from 'node:assert/strict';
import test from 'node:test';
import { loginwindowReason, matchLockReason } from '../src/lock-reason.ts';
import { Journal } from '../src/journal.ts';

const reason = 'kLWLockFromScreenSaverIdleLaunch';
const at = Date.parse('2026-01-01T22:37:05.571Z');
const event = { seq: 2, observedAt: at, since: at - 25_000 };
const row = {
  processID: 41,
  processImagePath: '/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow',
  subsystem: 'com.apple.loginwindow.logging',
  eventMessage: '-[LWScreenLock startScreenLock:] | entered ' + reason + ' (3)',
  timestamp: '2026-01-02 04:07:05.440849+0530',
};
const evidence = { symbol: reason, loggedAt: at - 131, pid: 41 };
const line = (updates: Partial<typeof row> = {}) => JSON.stringify({ ...row, ...updates });

test('lock attribution uses an explicit decision from the session creator and a bounded instant', async () => {
  const commands: string[][] = [];
  const found = await loginwindowReason(event, async (p, args) => {
    commands.push([p, ...args]);
    if (p === '/bin/launchctl') return 'gui/501 = {\n\tcreator = loginwindow[41]\n}';
    return [
      line({ processID: 42 }),
      line({ eventMessage: 'an unrelated message' }),
      line(),
      JSON.stringify({ finished: true }),
    ].join('\n');
  });
  assert.deepEqual(found, evidence);
  assert.ok(
    commands[1].includes('2026-01-01 22:37:03+0000') &&
      commands[1].includes('2026-01-01 22:37:06+0000'),
  );
  for (const raw of [
    line({ timestamp: '2026-01-01 22:37:03.570+0000' }),
    line({ timestamp: '2026-01-01 22:37:05.600+0000' }),
    line({ processID: 42 }),
    line({ processImagePath: '/opt/fixture/loginwindow' }),
    line({ subsystem: 'another' }),
    line({ eventMessage: 'previous reason ' + reason }),
    line({ eventMessage: row.eventMessage + ' private text' }),
    line() + '\n' + line({ timestamp: '2026-01-01 22:37:05.001+0000' }),
    '<private>',
  ])
    assert.equal(matchLockReason(raw, 41, event), undefined);
  assert.equal(matchLockReason(line(), 41, { ...event, since: at - 50 }), undefined);
  assert.equal(
    await loginwindowReason(event, async () => {
      throw Error('permission denied');
    }),
    undefined,
  );
});

test('slow cause lookup enriches the matching pause without touching state, time, pending work or queue hold', () => {
  let now = at - 1000;
  const j = new Journal(':memory:', 'mini', () => now);
  try {
    j.recordConsole({ state: 'unlocked', source: 'initial', observedAt: now });
    now = at;
    const lock = j.recordConsole({
      state: 'locked',
      source: 'com.apple.screenIsLocked',
      observedAt: now,
    })!;
    const job = j.enqueue('one', 'fixture', 'default', undefined, true);
    const held = j.enqueue('two', 'fixture', 'default', undefined, true);
    const uncertain = j.enqueue('uncertain', 'fixture', 'default');
    j.set(uncertain.id, 'uncertain', 'console locked', 'pending-fixture');
    j.hold('owner hold');
    j.set(held.id, 'stopped', 'owner stop');
    now += 15;
    j.recordLockReason(lock, evidence);
    const result = j.get(job.id);
    assert.equal(result.state, 'paused');
    assert.equal(result.updated, job.updated);
    assert.equal(result.pending, job.pending);
    assert.equal(result.reason, job.reason + ' · loginwindow ' + reason);
    assert.equal(j.get(held.id).reason, 'owner stop');
    assert.equal(j.get(uncertain.id).state, 'uncertain');
    assert.equal(j.get(uncertain.id).pending, 'pending-fixture');
    assert.equal(j.get(uncertain.id).updated, job.updated);
    assert.match(j.get(uncertain.id).reason, /loginwindow/);
    assert.equal(j.held(), 'owner hold');
    assert.match(
      j.enqueue('three', 'fixture', 'default', undefined, true).reason,
      /kLWLockFromScreenSaverIdleLaunch/,
    );
    j.recordLockReason(lock, evidence);
    assert.equal(j.recent(job.id, 'lock-reason').length, 1);
    assert.equal(j.consoleHistory().at(-1)?.loginwindow_reason, reason);
    now += 1000;
    j.recordConsole({ state: 'unlocked', source: 'com.apple.screenIsUnlocked', observedAt: now });
    now += 1000;
    j.recordConsole({ state: 'locked', source: 'CGSession poll', observedAt: now });
    assert.doesNotMatch(
      j.enqueue('four', 'fixture', 'default', undefined, true).reason,
      /loginwindow/,
    );
  } finally {
    j.db.close();
  }
});

test('restart can recover an earlier witnessed lock but cannot attribute an initial locked sample or a later pause across a gap', () => {
  let now = at - 2000;
  const j = new Journal(':memory:', 'air', () => now);
  try {
    assert.equal(
      j.recordConsole({ state: 'locked', source: 'initial', observedAt: now }),
      undefined,
    );
    now += 1000;
    j.recordConsole({ state: 'unlocked', source: 'CGSession poll', observedAt: now });
    now = at;
    const lock = j.recordConsole({
      state: 'locked',
      source: 'com.apple.screenIsLocked',
      observedAt: now,
    })!;
    const first = j.enqueue('first', 'fixture', 'default', undefined, true);
    now += 5000;
    const backfill = j.recordConsole({ state: 'locked', source: 'initial', observedAt: now });
    assert.deepEqual(backfill, lock);
    now += 1;
    const later = j.enqueue('later', 'fixture', 'default', undefined, true);
    j.recordLockReason(lock, evidence);
    assert.match(j.get(first.id).reason, /loginwindow/);
    assert.doesNotMatch(j.get(later.id).reason, /loginwindow/);
    assert.doesNotMatch(
      j.enqueue('new', 'fixture', 'default', undefined, true).reason,
      /loginwindow/,
    );
  } finally {
    j.db.close();
  }
});

test('a poll can identify a delayed lock after a notification sampled the old dictionary', () => {
  const j = new Journal(':memory:', 'mini', () => at + 700);
  try {
    j.recordConsole({ state: 'unlocked', source: 'initial', observedAt: at - 5000 });
    j.recordConsole({ state: 'unlocked', source: 'com.apple.screenIsLocked', observedAt: at });
    const lock = j.recordConsole({
      state: 'locked',
      source: 'CGSession poll',
      observedAt: at + 600,
    })!;
    assert.equal(lock.since, at - 5000);
    j.recordLockReason(lock, evidence);
    assert.match(
      j.enqueue('poll', 'fixture', 'default', undefined, true).reason,
      /kLWLockFromScreenSaverIdleLaunch/,
    );
  } finally {
    j.db.close();
  }
});
