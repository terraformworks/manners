import { Credentials, workerIdentity } from './credentials.ts';
import { createServer as https } from 'node:https';
import { createServer as http } from 'node:http';
import { chmodSync, mkdirSync, unlinkSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, privateRead, settings } from './settings.ts';
import { Journal } from './journal.ts';
import { loginwindowReason } from './lock-reason.ts';
import { setTimeout as wait } from 'node:timers/promises';
import { ManagedHelper } from './evidence.ts';
import { spawn } from 'node:child_process';
import { Helper } from './native.ts';
import { CodexEngine } from './engine.ts';
import { Runner } from './runner.ts';
import { Conductor } from './conductor.ts';
import { handler } from './api.ts';
import { pruneMedia } from './files.ts';
import { run } from './process.ts';
import { DatabaseSync } from 'node:sqlite';
process.umask(0o077);
const config = settings(),
  root = join(home(), 'tasks');
mkdirSync(root, { recursive: true });
const socket = join(home(), 'owner.sock');
// The OS releases this separate SQLite lock when the worker dies, including SIGKILL.
const lease = new DatabaseSync(join(home(), 'worker-lock.sqlite'));
lease.exec('BEGIN EXCLUSIVE');
const journal = new Journal(join(home(), 'journal.sqlite'), config.machine);
const secrets = new Credentials(home());
const token = secrets.required('worker.token', 'worker.token').trim();
if (token.length < 32) throw Error('worker token missing');
let runner: Runner,
  shutting = false;
const diagnosingLocks = new Set<number>();
function observeConsole(data: Record<string, unknown>) {
  const lock = journal.recordConsole(data, runner?.active?.id);
  if (!lock || diagnosingLocks.has(lock.seq)) return;
  diagnosingLocks.add(lock.seq);
  // The native gate closes immediately. Unified logging can lag notification
  // delivery, so collect the evidence separately from the interruption path.
  void (async () => {
    let reason = await loginwindowReason(lock);
    if (!reason) {
      await wait(1500);
      reason = await loginwindowReason(lock);
    }
    if (reason) journal.recordLockReason(lock, reason);
  })()
    .catch(() => {})
    .finally(() => diagnosingLocks.delete(lock.seq));
}
const helper = new ManagedHelper(
  (lost) =>
    new Helper(
      config.helper,
      lost,
      15000,
      (data) => {
        if (runner?.active) journal.event(runner.active.id, 'native-audit', data);
      },
      observeConsole,
    ),
  (reason, details) => {
    if (details && runner?.active) journal.event(runner.active.id, 'input-interrupt', details);
    runner?.interrupt(reason, reason === 'hotkey');
    if (reason === 'native helper lost' && !shutting) {
      journal.hold(reason);
      setTimeout(() => process.exit(75), 1500).unref();
    }
  },
);
let conductor: Conductor | undefined = new Conductor();
try {
  if (config.mcp) await conductor.connect(config.mcp);
  else if (!(await conductor.discover(config.codex))) conductor = undefined;
} catch {
  await conductor?.client.close().catch(() => {});
  conductor = undefined;
}
runner = new Runner(journal, config, helper, new CodexEngine(config.codex), root, conductor);
runner.displayAssertion = () => {
  const assertion = spawn('/usr/bin/caffeinate', ['-d', '-w', String(process.pid)], {
    stdio: 'ignore',
  });
  assertion.on('error', () => {
    runner.interrupt('display assertion unavailable');
  });
  return () => {
    assertion.kill('SIGTERM');
  };
};
const health = async () => {
  const [native, auth] = await Promise.all([
    helper.call<Record<string, unknown>>('health'),
    run(config.codex, ['login', 'status'], { timeout: 10_000 }),
  ]);
  const subscription = auth.code === 0 && /using ChatGPT/i.test(auth.stdout + auth.stderr);
  return {
    machine: config.machine,
    ready:
      native.protocol === 2 &&
      native.gui &&
      native.input &&
      native.screen &&
      native.accessibility &&
      !native.secureInput &&
      !native.desktopBlocker &&
      subscription &&
      !journal.held(),
    native,
    subscription,
    hold: journal.held(),
    active: runner.active?.id ?? null,
    routes: {
      files: 'task-scoped',
      process: 'sandboxed',
      api: Object.values(config.profiles).some((p) =>
        Object.values(p.actions).some((r) => r.kind === 'report' && r.api),
      )
        ? 'scoped report API configured'
        : 'unconfigured',
      conductorMcp: conductor ? 'connected' : 'unavailable',
      cdp: Object.values(config.profiles)
        .flatMap((p) => Object.values(p.actions))
        .some((r) => r.kind === 'draft' && r.cdpProfile)
        ? 'configured; verify profile at dispatch'
        : 'unconfigured',
      appleScript: 'per-app Automation grant checked at use',
      ax: native.accessibility ? 'available' : 'permission required',
      pixels: native.screen && native.input ? 'available' : 'permission required',
    },
    conductorMcp: !!conductor,
  };
};
const visionToken =
  existsSync(join(home(), 'vision-access.pub')) || existsSync(join(home(), 'vision.token'))
    ? secrets.get('vision.token', 'vision.token')
    : undefined;
const vision =
  visionToken !== undefined
    ? {
        token: visionToken.trim(),
        access: privateRead('vision-access.pub'),
        exit: privateRead('vision-exit.pub'),
        proof: existsSync(join(home(), 'owner-proof.pub'))
          ? privateRead('owner-proof.pub')
          : undefined,
      }
    : undefined;
if (vision && (vision.token.length < 32 || vision.token === token))
  throw Error('Vision needs a distinct enrollment');
const base = {
  store: journal,
  config,
  runner,
  token,
  health,
  consoleLocked: async () =>
    (await helper.call<{ console?: string }>('health')).console === 'locked',
  vision,
  owner: () => privateRead('owner.pub'),
};
const server = https({ ...workerIdentity(secrets), minVersion: 'TLSv1.2' }, handler(base));
server.requestTimeout = 15000;
server.headersTimeout = 10000;
const local = http(handler({ ...base, local: true }));
// Bind the unique TCP port before recovering or replacing a prior worker's socket.
await new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(config.port, config.listen, resolve);
});
if (existsSync(socket)) unlinkSync(socket);
await new Promise<void>((resolve, reject) => {
  local.once('error', reject);
  local.listen(socket, resolve);
});
chmodSync(socket, 0o600);
journal.recover();
for (const row of journal.db.prepare("SELECT id FROM jobs WHERE state='uncertain'").all()) {
  const id = String(row.id);
  if (!journal.held()) await runner.reconcile(id);
  if (journal.get(id).state === 'paused' && !journal.held())
    journal.set(id, 'queued', 'recovered; observe again');
  if (journal.get(id).state === 'uncertain') journal.hold('unresolved effect for ' + id);
  const child = journal.recent(id, 'child', 1)[0];
  if (child) {
    const { sessionId } = JSON.parse(child.data);
    try {
      if (!conductor) throw Error();
      await conductor.cancel(sessionId);
      journal.event(id, 'child-stopped', { sessionId });
    } catch {
      journal.event(id, 'child-unconfirmed', { sessionId });
      journal.hold('child cancellation unconfirmed');
    }
  }
}
const maintain = () => {
  pruneMedia(root);
  journal.prune();
};
maintain();
setInterval(maintain, 60_000).unref();
const timer = setInterval(() => {
  void runner.tick().catch(() => {
    journal.hold('journal or scheduler failure');
    process.exit(75);
  });
}, 300);
const shutdown = () => {
  if (shutting) return;
  shutting = true;
  clearInterval(timer);
  // A clean redeploy releases children; durable intent decides how to resume.
  runner.active?.abort.abort();
  server.close();
  local.close();
  void helper
    .call('disarm')
    .catch(() => {})
    .finally(() => {
      helper.current.terminate();
      void conductor?.client.close().catch(() => {});
    });
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
