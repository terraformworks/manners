import test from 'node:test';
import assert from 'node:assert/strict';
import { mappingState } from '../src/tailnet.ts';
const name = 'fixture.example.ts.net:10000',
  backend = 'http://127.0.0.1:7440';
test('Funnel binds one public endpoint and cannot expose existing private paths', () => {
  assert.equal(mappingState({}, name, backend, true), false);
  const cfg = {
    Web: { [name]: { Handlers: { '/': { Proxy: backend } } } },
    AllowFunnel: { [name]: true },
  };
  assert.equal(mappingState(cfg, name, backend, true), true);
  assert.throws(() => mappingState(cfg, name, backend, false), /conflict/);
  assert.throws(
    () =>
      mappingState(
        { Web: { [name]: { Handlers: { '/private': { Proxy: backend } } } } },
        name,
        backend,
        true,
      ),
    /additional/,
  );
  assert.throws(() => mappingState(cfg, name, 'http://127.0.0.1:7430', true), /conflict/);
  assert.throws(
    () => mappingState({ TCP: { 10000: { TCPForward: '127.0.0.1:22' } } }, name, backend, true),
    /conflict/,
  );
});

import { networkAction } from '../src/tailnet.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Native } from '../src/native.ts';

for (const mode of [
  'inventory',
  'already connected',
  'saved profile',
  'new sign-in',
  'CLI error',
] as const) {
  test('Tailscale route for ' + mode, async () => {
    const area = mkdtempSync(join(tmpdir(), 'cu-tailnet-'));
    const target = 'target@example.test',
      source = 'source@example.test';
    let current = mode === 'already connected' ? target : source,
      added = false;
    const commands: string[] = [];
    const operations: string[] = [];
    const invoke = async (args: string[]) => {
      const cmd = args.join(' ');
      commands.push(cmd);
      const reply = (stdout: string) => ({ stdout, stderr: '', code: 0 });
      if (mode === 'CLI error') return { code: 2, stdout: '', stderr: 'access denied' };
      if (cmd === 'status --json')
        return reply(
          JSON.stringify({
            BackendState: 'Running',
            CurrentTailnet: { Name: current },
            Self: { DNSName: 'fixture.example.ts.net.' },
          }),
        );
      if (cmd === 'switch --list')
        return reply(
          'ID    Tailnet    Account\nold    ' +
            source +
            '    old-user\n' +
            (mode !== 'new sign-in' || added ? 'saved    ' + target + '    new-user\n' : ''),
        );
      if (cmd === 'switch saved') {
        current = target;
        return reply('');
      }
      if (cmd === 'serve status --json') return reply('{}');
      throw Error('unexpected CLI call');
    };
    const native: Native = {
      call: async <T>(method: string, params?: Record<string, unknown>) => {
        operations.push(method + ':' + params?.op);
        assert.equal(method, 'act');
        assert.equal(params?.op, 'tailnetAdd');
        added = true;
        current = target;
        return {} as T;
      },
    };
    try {
      const a = networkAction(
        {
          kind: 'tailnet',
          app: 'io.tailscale.ipn.macsys',
          description: 'fixture',
          operation: mode === 'inventory' ? 'inventory' : 'account',
          target,
          source,
        },
        native,
        area,
        invoke,
      );
      if (mode === 'CLI error') {
        await assert.rejects(a.binding!(), /access denied/);
        assert.deepEqual(operations, []);
        return;
      }
      await a.binding!();
      assert.equal(a.approval, ['new sign-in', 'saved profile'].includes(mode));
      await a.execute(async () => {}, new AbortController().signal);
      if (mode === 'new sign-in') {
        assert.equal(a.route, 'ax');
        assert.match(a.guiReason!, /no saved Tailscale profile/);
        assert.deepEqual(operations, ['act:tailnetAdd']);
      } else {
        assert.equal(a.route, 'process');
        assert.deepEqual(operations, []);
      }
      if (mode === 'inventory') assert.ok(commands.includes('serve status --json'));
      if (mode === 'saved profile')
        assert.equal(commands.filter((c) => c === 'switch saved').length, 1);
      assert.ok(!commands.some((c) => c.startsWith('login') || c.startsWith('logout')));
    } finally {
      rmSync(area, { recursive: true, force: true });
    }
  });
}
