import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Journal } from '../src/journal.ts';
const pair = generateKeyPairSync('ed25519'),
  pub = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
const signature = (s: string) => sign(null, Buffer.from(s), pair.privateKey).toString('base64');
function setup() {
  let now = 100;
  const s = new Journal(':memory:', 'mini', () => now);
  const id = s.enqueue('k', 'work', 'default').id;
  s.claim();
  return { s, id, advance: () => (now += 300001) };
}
test('retry returns same task and conflicting reuse fails', () => {
  const { s, id } = setup();
  assert.equal(s.enqueue('k', 'work', 'default').id, id);
  assert.throws(() => s.enqueue('k', 'different', 'default'), /conflict/);
});
for (const key of ['task', 'machine', 'action', 'effect', 'expires', 'nonce']) {
  test('signature binds ' + key, () => {
    const { s, id } = setup(),
      challenge = s.intent(id, 'send', 'exact recipient and body', true);
    const altered = { ...challenge, [key]: 'different' };
    assert.throws(() => s.approve(id, signature(JSON.stringify(altered)), pub), /invalid/);
    assert.equal(s.get(id).state, 'approval');
  });
}
test('single-use, expired, stopped and held approvals fail closed', () => {
  for (const mode of ['reuse', 'expired', 'stopped', 'held']) {
    const { s, id, advance } = setup();
    const text = JSON.stringify(s.intent(id, 'do', 'one precise effect', true));
    const proof = signature(text);
    if (mode === 'reuse') s.approve(id, proof, pub);
    if (mode === 'expired') advance();
    if (mode === 'stopped') s.interrupt(id, 'stop', true);
    if (mode === 'held') s.hold('human input');
    assert.throws(() => s.approve(id, proof, pub));
    s.db.close();
  }
});
test('verify + checkpoint are atomic, crash windows retain uncertainty', () => {
  for (const at of ['before', 'dispatch', 'verify', 'approval', 'stop']) {
    const dir = mkdtempSync(join(tmpdir(), 'cu-db-'));
    const file = join(dir, 'db');
    try {
      const s = new Journal(file, 'air');
      const id = s.enqueue('k', 'work', 'default').id;
      s.claim();
      if (at !== 'before') s.intent(id, 'do', 'effect', at === 'approval');
      if (at === 'verify') s.receipt(id, 'do', { sha256: 'fixture' });
      if (at === 'stop') s.interrupt(id, 'hotkey', true);
      s.db.close();
      const next = new Journal(file, 'air');
      next.recover();
      assert.equal(
        next.get(id).state,
        (
          {
            before: 'queued',
            dispatch: 'uncertain',
            verify: 'queued',
            approval: 'paused',
            stop: 'stopped',
          } as Record<string, string>
        )[at],
      );
      assert.equal(next.recent(id, 'verified').length, at === 'verify' ? 1 : 0);
      next.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
test('machine hold survives recovery and prevents dispatch or claim', () => {
  const { s, id } = setup();
  s.hold('human input');
  s.interrupt(id, 'human input');
  s.recover();
  s.enqueue('k2', 'other', 'default');
  assert.equal(s.claim(), undefined);
  assert.throws(() => s.requireRunning(id));
  s.resume(id);
  assert.equal(s.claim()?.id, id);
});
test('expired completed records pruned, active checkpoint preserved', () => {
  let now = 10;
  const s = new Journal(':memory:', 'mini', () => now);
  const a = s.enqueue('a', 'a', 'default'),
    b = s.enqueue('b', 'b', 'default');
  s.set(a.id, 'done', 'complete');
  now += 31 * 86400_000;
  s.prune();
  assert.throws(() => s.get(a.id));
  assert.equal(s.get(b.id).state, 'queued');
});
