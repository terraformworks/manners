import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { configSchema, profileSchema } from '../src/settings.ts';
import { Journal, digest } from '../src/journal.ts';
import type { Engine } from '../src/engine.ts';
import type { Native, View } from '../src/native.ts';
import { Helper } from '../src/native.ts';
import { Runner } from '../src/runner.ts';
import { Conductor } from '../src/conductor.ts';

class Demo implements Native {
  history: string[] = [];
  armed = false;
  foreground = 'com.apple.finder';
  title = 'Fixture';
  approved = false;
  desktopBlocker?: string;
  version = 2;
  screen(): View {
    return {
      snapshot: 'fixture',
      window: 1,
      app: this.foreground,
      title: this.title,
      displays: [],
      elements: [
        { id: 0, role: 'AXButton', title: 'Confirm', identifier: 'commit', description: '' },
        {
          id: 1,
          role: 'AXStaticText',
          title: 'Fixture recipient',
          identifier: 'to',
          description: '',
        },
        ...['recipient', 'text', 'payee', 'amount', 'currency', 'path', 'setting', 'value'].map(
          (key, i) => ({
            id: 3 + i,
            role: 'AXStaticText',
            title: key === 'path' ? '/fixture/report' : key + ' fixture',
            identifier: key,
            description: '',
          }),
        ),
        ...(this.approved
          ? [{ id: 2, role: 'AXStaticText', title: 'Saved', identifier: 'status', description: '' }]
          : []),
      ],
    };
  }
  async call<T>(method: string, p: Record<string, unknown> = {}): Promise<T> {
    this.history.push(method + ':' + (p.op ?? ''));
    let out: unknown = {};
    if (method === 'hello') out = { protocol: this.version, desktopBlocker: this.desktopBlocker };
    if (method === 'watch') out = { generation: 1 };
    if (method === 'arm') this.armed = true;
    if (method === 'disarm') this.armed = false;
    if (['gate', 'act', 'observe'].includes(method) && !this.armed) throw Error('human input');
    if (method === 'observe') out = this.screen();
    if (method === 'act' && p.op === 'open') {
      this.foreground = String(p.app);
      out = { focused: p.app };
    }
    if (method === 'act' && p.op === 'press') {
      if (p.window !== this.title) throw Error('stale window');
      this.approved = true;
    }
    return out as T;
  }
}
function rig(engine: Engine, extra?: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'cu-run-')),
    s = new Journal(':memory:', 'mini'),
    native = new Demo();
  const cfg = configSchema.parse({
    machine: 'mini',
    listen: '127.0.0.1',
    port: 7542,
    helper: 'fixture',
    codex: process.execPath,
    profiles: extra ?? {},
  });
  const conductor = new Conductor();
  conductor.list = async () => [{ repo: 'fixture', id: 'a', name: 'Cebu', state: 'ready' }];
  const r = new Runner(s, cfg, native, engine, root, conductor);
  return {
    root,
    r,
    s,
    native,
    close: () => {
      s.db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const constant = (action: string): Engine => ({
  choose: async () => ({ action, evidence: [], reason: 'fixture' }),
});
test('Bluetooth Setup Assistant pauses before arming and holds queued work until explicit resume', async () => {
  const p = rig({ choose: async () => assert.fail('unexpected planner call') });
  try {
    const reason = 'Bluetooth Setup Assistant is open; dismiss it on the worker, then resume';
    p.native.desktopBlocker = reason;
    const id = p.s.enqueue('first', 'open Finder', 'default').id;
    p.s.enqueue('second', 'open Finder', 'default');
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'paused');
    assert.equal(p.s.get(id).reason, reason);
    assert.equal(p.s.held(), reason);
    p.native.desktopBlocker = undefined;
    await p.r.tick();
    assert.deepEqual(p.native.history, ['hello:', 'disarm:']);
  } finally {
    p.close();
  }
});
test('receipt-backed Conductor workflow through the full runner', async () => {
  let turn = 0;
  const p = rig({
    choose: async (context: any) => ({
      action: ['open:com.conductor.app', 'conductor.list', 'finish'][turn++],
      reason: 'fixture',
      evidence: context.evidence.map((e: any) => e.id),
    }),
  });
  try {
    const id = p.s.enqueue('k', 'Open Conductor and list workspaces', 'default').id;
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done');
    assert.equal(p.s.recent(id, 'verified').length, 2);
    assert.match(p.s.recent(id, 'verified').at(-1)!.data, /Cebu/);
    assert.equal(p.native.armed, false);
  } finally {
    p.close();
  }
});
test('finish, nonexistent actions, quota and incompatible helper produce a truthful pause', async () => {
  for (const mode of ['finish', 'shell', 'quota', 'version']) {
    const p = rig(
      mode === 'quota'
        ? {
            choose: async () => {
              throw Error('subscription limit');
            },
          }
        : constant(mode),
    );
    try {
      if (mode === 'version') p.native.version = 1;
      const id = p.s.enqueue(
        'k',
        'Investigate all Conductor workspaces in this project',
        'default',
      ).id;
      await p.r.tick();
      assert.equal(p.s.get(id).state, 'paused');
      assert.equal(p.s.recent(id, 'report').length, 0);
      assert.ok(!p.native.history.some((h) => h.startsWith('act:')));
    } finally {
      p.close();
    }
  }
});
test('three unchanged steps pause and recent context is bounded', async () => {
  const counts: number[] = [];
  const p = rig({
    choose: async (c: any) => {
      counts.push(c.evidence.length);
      return { action: 'inspect', reason: 'check', evidence: [] };
    },
  });
  try {
    const id = p.s.enqueue('k', 'inspect', 'default').id;
    for (let i = 0; i < 32; i++)
      p.s.event(id, 'verified', { action: 'prior', result: 'milestone' });
    await p.r.tick();
    assert.match(p.s.get(id).reason, /three attempts/);
    assert.equal(counts[0], 20);
    assert.equal(p.s.recent(id, 'verified', 100).length, 35);
  } finally {
    p.close();
  }
});
test('human input during a planner turn fences a delayed result and holds queued work', async () => {
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>((r) => (ready = r)),
    waiting = new Promise<void>((r) => (release = r));
  const p = rig({
    choose: async () => {
      ready();
      await waiting;
      return { action: 'open:com.apple.Terminal', reason: 'late', evidence: [] };
    },
  });
  try {
    const id = p.s.enqueue('k', 'open', 'default').id;
    const run = p.r.tick();
    await started;
    p.r.interrupt('human input · Screen Sharing/VNC (event sender screensharingd)');
    release();
    await run;
    assert.equal(p.s.get(id).state, 'paused');
    assert.ok(!p.native.history.includes('act:open'));
    assert.match(p.s.get(id).reason, /Screen Sharing\/VNC/);
    p.s.enqueue('b', 'queued', 'default');
    assert.equal(p.s.claim(), undefined);
    p.r.interrupt('hotkey', true);
    assert.equal(p.s.get(id).state, 'stopped');
  } finally {
    p.close();
  }
});
for (const risk of ['payment', 'deletion', 'security']) {
  test(
    'exact ' + risk + ' fixture remains gated until consumption and fresh observation',
    async () => {
      const app = risk === 'security' ? 'com.apple.systempreferences' : 'com.apple.finder';
      const operands = Object.fromEntries(
        ['recipient', 'text', 'payee', 'amount', 'currency', 'path', 'setting', 'value'].map(
          (k) => [k, { identifier: k }],
        ),
      );
      const cfg = {
        pilot: {
          actions: {
            commit: {
              kind: 'control',
              risk,
              app,
              operands,
              window: 'Fixture',
              description: 'Commit test fixture',
              effect: 'Fixture only',
              selector: { identifier: 'commit' },
              requires: [{ identifier: 'to', title: 'Fixture recipient' }],
              expect: { title: 'Saved' },
            },
          },
          required: ['recipe:commit'],
        },
      };
      const p = rig(
        {
          choose: async (c: any) => ({
            action: c.evidence.length ? 'finish' : 'recipe:commit',
            evidence: c.evidence.map((e: any) => e.id),
            reason: 'fixture',
          }),
        },
        cfg,
      );
      p.native.foreground = app;
      try {
        const id = p.s.enqueue('k', 'fixture', 'pilot').id;
        const running = p.r.tick();
        for (let i = 0; i < 100 && p.s.get(id).state !== 'approval'; i++) await delay(5);
        assert.equal(p.s.get(id).state, 'approval');
        assert.equal(p.native.approved, false);
        const keys = generateKeyPairSync('ed25519');
        p.s.approve(
          id,
          sign(null, Buffer.from(p.s.get(id).pending!), keys.privateKey).toString('base64'),
          keys.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
        );
        if (risk === 'security') p.native.title = 'Other window';
        await running;
        assert.equal(p.native.approved, risk !== 'security');
        assert.equal(p.s.get(id).state, risk === 'security' ? 'uncertain' : 'done');
      } finally {
        p.close();
      }
    },
  );
}
test('hung helper deadline rejects outstanding calls and terminates the process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cu-timeout-'));
  try {
    const binary = join(root, 'idle');
    writeFileSync(binary, '#!/bin/sh\nexec /bin/sleep 20\n', { mode: 0o700 });
    let lost!: () => void;
    const failed = new Promise<void>((r) => (lost = r));
    const h = new Helper(binary, lost, 50);
    await assert.rejects(h.call('hello'), /timed out|lost/);
    await failed;
    assert.ok(h.dead);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('contract leaves protected categories and arbitrary extra fields outside default capabilities', () => {
  assert.throws(() => profileSchema.parse({ actions: { run: { kind: 'shell', cmd: 'echo ok' } } }));
  assert.equal(digest('fixed').length, 64);
});

test('secure-input handoff reaches no planner, records no synthetic password, and holds the queue', async () => {
  const marker = 'disposable protected field';
  let calls = 0;
  const p = rig({
    choose: async () => {
      calls++;
      throw Error('unexpected planner turn');
    },
  });
  const original = p.native.call.bind(p.native);
  p.native.call = async <T>(method: string, args?: Record<string, unknown>): Promise<T> => {
    if (method === 'observe') throw Error('password handoff');
    return original<T>(method, args);
  };
  try {
    const id = p.s.enqueue('k', 'inspect', 'default').id;
    p.native.title = marker;
    await p.r.tick();
    assert.equal(calls, 0);
    assert.equal(p.s.get(id).state, 'paused');
    assert.equal(p.s.held(), 'password handoff');
    assert.ok(!p.native.armed);
    assert.ok(!JSON.stringify(p.s.logs(id)).includes(marker));
  } finally {
    p.close();
  }
});

test('a simulated hour keeps early verified milestones after context pruning', async () => {
  let clock = 0,
    turn = 0;
  const p = rig({
    choose: async (ctx: any) => {
      assert.ok(ctx.evidence.length <= 20);
      clock += 60000;
      p.native.title = 'Verified fixture state ' + ++turn;
      return {
        action: turn === 1 ? 'conductor.list' : turn <= 61 ? 'inspect' : 'finish',
        reason: 'synthetic checkpoint',
        evidence: ctx.evidence.slice(-1).map((f: any) => f.id),
      };
    },
  });
  try {
    p.native.foreground = 'com.conductor.app';
    p.s.clock = () => clock;
    const id = p.s.enqueue(
      'h',
      'Monitor and list Conductor workspaces across the hour',
      'default',
    ).id;
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done');
    assert.ok(clock >= 3600000);
    const report = JSON.parse(p.s.recent(id, 'report')[0].data);
    assert.ok(report.evidence.includes(p.s.lastResult(id, 'conductor.list')!.seq));
    assert.equal(p.s.recent(id, 'verified', 100).length, 61);
  } finally {
    p.close();
  }
});

test('workspace inventory uses MCP from Finder without a GUI read, focus change or screenshot', async () => {
  const p = rig({ choose: async () => assert.fail('unexpected model turn') });
  try {
    const id = p.s.enqueue('inventory', 'List Conductor workspaces', 'default').id;
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done', p.s.get(id).reason);
    const receipt = JSON.parse(p.s.recent(id, 'verified', 1)[0].data);
    assert.equal(receipt.result.source, 'local MCP');
    assert.equal(receipt.result.workspaces[0].name, 'Cebu');
    assert.deepEqual(p.s.recent(id, 'gui-fallback'), []);
    assert.ok(!p.native.history.some((h) => h.startsWith('observe:') || h.startsWith('act:')));
    assert.equal(
      JSON.parse(p.s.recent(id, 'report')[0].data).captureMode,
      'verified-connector-receipts',
    );
  } finally {
    p.close();
  }
});
test('explicit app presentation has a journaled reason, with MCP used for the actual list', async () => {
  const p = rig(constant('pause'));
  try {
    const id = p.s.enqueue(
      'presentation',
      'Open Conductor and tell me which workspaces exist',
      'default',
    ).id;
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done', p.s.get(id).reason);
    const events = p.s.logs(id);
    const reason = events.find(
      (e) => e.kind === 'gui-fallback' && JSON.parse(e.data).operation === 'open',
    )!;
    const dispatch = events.find(
      (e) => e.kind === 'dispatch' && JSON.parse(e.data).primitive === 'open',
    )!;
    assert.match(JSON.parse(reason.data).reason, /explicitly requested/);
    assert.ok(reason.seq < dispatch.seq);
    assert.equal(p.native.history.filter((h) => h.startsWith('act:')).join(','), 'act:open');
  } finally {
    p.close();
  }
});

test('a literal note is created and checked through the filesystem', async () => {
  const p = rig({ choose: async () => assert.fail('unexpected model turn') });
  try {
    const id = p.s.enqueue('note', 'Write a note saying "fixture text"', 'default').id;
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done', p.s.get(id).reason);
    const receipt = JSON.parse(p.s.recent(id, 'verified', 1)[0].data);
    assert.equal(receipt.result.sha256, digest('fixture text'));
    assert.equal(p.s.recent(id, 'gui-fallback').length, 0);
  } finally {
    p.close();
  }
});
test('Tailscale runner journals exactly one GUI operation after exact account approval', async () => {
  const target = 'target@example.test',
    source = 'source@example.test',
    app = 'io.tailscale.ipn.macsys';
  const recipe = { kind: 'tailnet', app, source, target, description: 'fixture' };
  const p = rig(
    { choose: async () => assert.fail('unexpected planner turn') },
    {
      network: {
        required: ['recipe:inventory', 'recipe:account'],
        actions: {
          inventory: { ...recipe, operation: 'inventory' },
          account: { ...recipe, operation: 'account' },
        },
      },
    },
  );
  let added = false;
  const call = p.native.call.bind(p.native);
  p.native.call = async <T>(m: string, params?: Record<string, unknown>) => {
    if (m === 'act') {
      assert.equal(params?.op, 'tailnetAdd');
      added = true;
    }
    return call<T>(m, params);
  };
  p.r.tailnetCommand = async (args) => {
    const cmd = args.join(' ');
    let stdout;
    if (cmd === 'status --json')
      stdout = JSON.stringify({
        BackendState: 'Running',
        CurrentTailnet: { Name: added ? target : source },
        Self: { DNSName: 'fixture.ts.net.' },
      });
    else if (cmd === 'switch --list')
      stdout =
        'ID    Tailnet    Account\nold    ' +
        source +
        '    existing' +
        (added ? '\nnew    ' + target + '    new' : '');
    else if (cmd === 'serve status --json') stdout = '{}';
    else throw Error('unexpected CLI invocation');
    return { code: 0, stdout, stderr: '' };
  };
  try {
    const id = p.s.enqueue('tailnet', 'Consolidate accounts', 'network').id;
    const work = p.r.tick();
    for (let i = 0; i < 100 && p.s.get(id).state !== 'approval'; i++) await delay(5);
    assert.equal(p.s.get(id).state, 'approval', p.s.get(id).reason);
    assert.equal(added, false);
    assert.equal(p.s.recent(id, 'gui-fallback').length, 0);
    const keys = generateKeyPairSync('ed25519');
    p.s.approve(
      id,
      sign(null, Buffer.from(p.s.get(id).pending!), keys.privateKey).toString('base64'),
      keys.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    );
    await work;
    assert.equal(p.s.get(id).state, 'done', p.s.get(id).reason);
    const fallbacks = p.s.recent(id, 'gui-fallback').map((f) => JSON.parse(f.data));
    assert.deepEqual(
      fallbacks.map((f) => f.operation),
      ['tailnetAdd'],
    );
    assert.match(fallbacks[0].reason, /CLI login failed/);
    const commands = p.s
      .logs(id, 0, 1000)
      .filter((e) => e.kind === 'connector-call')
      .map((e) => JSON.parse(e.data).command);
    assert.ok(
      commands.includes('tailscale switch --list') &&
        commands.includes('tailscale serve status --json'),
    );
    assert.ok(commands.every((cmd) => !cmd.includes('@')));
    assert.ok(
      !p.native.history.some((h) => h.startsWith('observe:') || h.startsWith('finalEvidence:')),
    );
  } finally {
    p.close();
  }
});

test('resumed GUI receipts from older workers retain terminal screen evidence', async () => {
  const p = rig(constant('pause'));
  try {
    const id = p.s.enqueue(
      'legacy',
      'Open Conductor and tell me which workspaces exist',
      'default',
    ).id;
    const scope = {};
    p.s.event(id, 'verified', { action: 'open:com.conductor.app', result: scope });
    p.s.event(id, 'verified', { action: 'conductor.list', result: { workspaces: [] } });
    p.native.foreground = 'com.conductor.app';
    await p.r.tick();
    assert.equal(p.s.get(id).state, 'done', p.s.get(id).reason);
    assert.ok(
      p.s.recent(id, 'gui-fallback').some((f) => JSON.parse(f.data).operation === 'finalEvidence'),
    );
    assert.ok(!p.native.history.includes('act:open'));
  } finally {
    p.close();
  }
});
