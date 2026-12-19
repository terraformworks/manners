import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../src/journal.ts';
import { boundOperands } from '../src/actions.ts';
import { profileSchema } from '../src/settings.ts';
import { run, plannerSandbox } from '../src/process.ts';

test('full SQLite journal retains the unresolved intent and never confirms the write', () => {
  const s = new Journal(':memory:', 'mini'),
    j = s.enqueue('key', 'safe', 'default');
  s.claim();
  const pending = s.intent(j.id, 'write', 'fixture', false);
  const n = s.db.prepare('PRAGMA page_count').get()!.page_count;
  s.db.exec('PRAGMA max_page_count=' + n);
  assert.throws(() => s.receipt(j.id, 'write', 'x'.repeat(2_000_000)));
  assert.deepEqual(JSON.parse(s.get(j.id).pending!), pending);
  assert.deepEqual(s.recent(j.id, 'verified'), []);
  s.db.close();
});
test('partial, ambiguous, multi-recipient and oversized approval operands have no action', () => {
  const cfg = profileSchema.parse({
    actions: {
      x: {
        kind: 'control',
        app: 'com.apple.mail',
        description: 'fixture',
        effect: 'fixture',
        risk: 'message',
        selector: { identifier: 'send' },
        window: 'Fixture',
        expect: { title: 'Done' },
        operands: { recipient: { identifier: 'to' }, text: { identifier: 'body' } },
      },
    },
  });
  const r = cfg.actions.x;
  if (r.kind !== 'control') throw Error();
  const field = (identifier: string, value: string) => ({
    id: 1,
    role: 'AXStaticText',
    identifier,
    value,
    title: '',
    description: '',
  });
  const to = field('to', 'Fixture'),
    body = field('body', 'one body');
  for (const fields of [
    [to],
    [to, to, body],
    [field('to', 'A;B'), body],
    [to, field('body', 'x'.repeat(450))],
  ]) {
    assert.equal(boundOperands(r, { elements: fields, displays: [] }), undefined);
  }
  assert.deepEqual(boundOperands(r, { elements: [to, body], displays: [] })?.bound, {
    recipient: 'Fixture',
    text: 'one body',
  });
});
test(
  'real planner OS profile denies subprocess creation even when a process tries directly',
  { skip: process.platform !== 'darwin' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cu-fork-'));
    try {
      const result = await run(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          plannerSandbox,
          process.execPath,
          '-e',
          'const r=require("node:child_process").spawnSync("/usr/bin/true"); process.exit(r.error?.code==="EPERM"?0:1)',
        ],
        { cwd: dir },
      );
      assert.equal(result.code, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('killing the orchestrator also terminates its owned subprocess', async () => {
  const { spawn } = await import('node:child_process');
  const { existsSync, readFileSync } = await import('node:fs');
  const { setTimeout: wait } = await import('node:timers/promises');
  const dir = mkdtempSync(join(tmpdir(), 'cu-crash-')),
    pidFile = join(dir, 'pid');
  const module = new URL('../src/process.ts', import.meta.url).href;
  const program =
    'require("node:fs").writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>{},20000)';
  const caller = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import {run} from ' +
        JSON.stringify(module) +
        ';await run(process.execPath,JSON.parse(process.argv[1]));',
      JSON.stringify(['-e', program, pidFile]),
    ],
    { stdio: 'ignore' },
  );
  const exit = once(caller, 'exit');
  try {
    for (let i = 0; i < 200 && !existsSync(pidFile); i++) await wait(20);
    assert.ok(existsSync(pidFile));
    const pid = Number(readFileSync(pidFile, 'utf8'));
    caller.kill('SIGKILL');
    await exit;
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch (e) {
        assert.equal((e as NodeJS.ErrnoException).code, 'ESRCH');
        return;
      }
      await wait(20);
    }
    assert.fail('owned command outlived its worker');
  } finally {
    caller.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Conductor accepts equivalent managed constraints and rejects widened grants', async () => {
  const { isolatedPolicy } = await import('../src/conductor.ts');
  const { parse } = await import('smol-toml');
  const { readFileSync } = await import('node:fs');
  const policy = parse(
    readFileSync(new URL('../conductor-requirements.toml', import.meta.url), 'utf8'),
  );
  const effective = {
    defaultPermissions: policy.default_permissions,
    allowedPermissionProfiles: policy.allowed_permission_profiles,
    allowBrowserAndComputerUse: false,
    allowRemoteControl: false,
    featureRequirements: policy.features,
    allowedApprovalPolicies: ['never'],
    allowedWebSearchModes: ['disabled'],
  };
  assert.ok(isolatedPolicy(policy, effective));
  assert.ok(!isolatedPolicy({ ...policy, mcp_servers: { external: {} } }, effective));
  assert.ok(
    !isolatedPolicy(policy, {
      ...effective,
      allowedPermissionProfiles: { cu_workspace: true, ':danger-full-access': true },
    }),
  );
  assert.ok(
    !isolatedPolicy(policy, {
      ...effective,
      featureRequirements: { ...(effective.featureRequirements as object), hooks: true },
    }),
  );
});
