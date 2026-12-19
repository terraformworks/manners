import assert from 'node:assert/strict';
import test from 'node:test';
import { checkedText, checkedJSON, checkedProfileList, RecipeCLIError } from '../src/cli-result.ts';
import { Journal } from '../src/journal.ts';
const raw =
  'The Tailscale GUI failed to start: The operation couldn’t be completed. (Tailscale.CLIError error 3.)';
test('zero-exit app-launcher error remains verbatim and identifies status --json', () => {
  for (const source of ['stdout', 'stderr'] as const) {
    const r = { code: 0, stdout: '', stderr: '', [source]: raw + '\nadditional output' };
    assert.throws(
      () => checkedJSON('tailscale status --json', r),
      (e) =>
        e instanceof RecipeCLIError &&
        e.firstLine === raw &&
        e.source === source &&
        e.commandName === 'tailscale status --json',
    );
  }
  assert.throws(
    () =>
      checkedJSON('tailscale serve status --json', {
        code: 0,
        stdout: 'not JSON\nnext',
        stderr: '',
      }),
    (e) => e instanceof RecipeCLIError && e.firstLine === 'not JSON',
  );
  assert.throws(
    () => checkedText('tailscale switch', { code: 2, stdout: '', stderr: 'permission denied' }),
    (e) => e instanceof RecipeCLIError && e.exitCode === 2,
  );
  assert.deepEqual(
    checkedJSON('status', { code: 0, stdout: '{"ok":true}', stderr: 'warning: optional update' }),
    { ok: true },
  );
  assert.throws(
    () => checkedProfileList('list', { code: 0, stdout: 'unrelated text', stderr: '' }),
    RecipeCLIError,
  );
});
test('console transitions are timestamped outside tasks and a locked submission is paused immediately', () => {
  const j = new Journal(':memory:', 'mini', () => 1000);
  j.recordConsole({ state: 'unlocked', source: 'initial', observedAt: 900 });
  j.recordConsole({ state: 'locked', source: 'com.apple.screenIsLocked', observedAt: 950 });
  j.recordConsole({ state: 'locked', source: 'CGSession poll', observedAt: 960 });
  const job = j.enqueue('k', 'request', 'default', undefined, true);
  assert.equal(job.state, 'paused');
  assert.match(job.reason, /console locked at submission/);
  assert.equal(j.enqueue('k', 'request', 'default', undefined, false).id, job.id);
  assert.equal(j.claim(), undefined);
  j.recordConsole({ state: 'unlocked', source: 'com.apple.screenIsUnlocked', observedAt: 990 });
  assert.deepEqual(
    j.consoleHistory().map((e) => [e.state, e.observed_at]),
    [
      ['unlocked', 900],
      ['locked', 950],
      ['unlocked', 990],
    ],
  );
  assert.equal(j.get(job.id).state, 'paused');
  j.db.close();
});

test('profile tables recognize the active marker and preserve names containing spaces', () => {
  const profiles = checkedProfileList('tailscale switch --list', {
    code: 0,
    stderr: '',
    stdout: 'ID    Tailnet         Account\nabc   Example Team    Fixture One*\n',
  });
  assert.deepEqual(profiles, [{ id: 'abc', tailnet: 'Example Team', account: 'Fixture One' }]);
});
