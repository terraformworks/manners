// Controller-only driver. Each case owns a clone, browser namespace, SSH tunnel
// and ephemeral controller credentials. Never load the owner's normal cu peers.
import { spawn, execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadFixtureSSH } from './enrollment.mjs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixtureSite } from './service.ts';
import {
  checkRename,
  checkDraft,
  checkPersisted,
  checkTakeover,
  seedFiles,
  tree,
} from './oracle.ts';

const [image, identity, ledger, ...cases] = process.argv.slice(2);
if (
  !image ||
  !identity ||
  !ledger ||
  !cases.length ||
  cases.some((c) => !['F1', 'B2', 'A4'].includes(c))
)
  throw Error(
    'usage: node bench/guest.mjs QUALIFIED-TART-IMAGE CONTROLLER-SSH-KEY PRIVATE-JSONL F1 B2 A4',
  );
const tart = process.env.CU_TART ?? 'tart',
  cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const q = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
if (identity.endsWith('fixture-id.pub')) loadFixtureSSH(dirname(resolve(identity)));
const record = (v) =>
  appendFileSync(ledger, JSON.stringify({ ...v, at: new Date().toISOString() }) + '\n', {
    mode: 0o600,
  });
async function command(bin, args, input, env = process.env, timeout = 30000) {
  const p = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '',
    err = '';
  const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
  p.stdout.on('data', (v) => (out += v));
  p.stderr.on('data', (v) => (err += v));
  p.stdin.on('error', () => {});
  p.stdin.end(input);
  try {
    const [code] = await once(p, 'close');
    if (code !== 0) throw Error(bin + ' exited ' + code + ' ' + err.slice(-300));
    return out.trim();
  } finally {
    clearTimeout(timer);
  }
}
for (const name of cases) {
  const id = randomUUID(),
    clone = 'cu-bench-' + id,
    dir = mkdtempSync(join(tmpdir(), 'cu-bench-'));
  let vnc = '',
    vm,
    pointer,
    tunnel,
    site,
    created = false,
    exposed = false,
    fault,
    faultResolved = false,
    pollError,
    submitted = false;
  let state = 'infrastructure-invalid',
    reason = 'setup incomplete';
  const seed = 'f1-v1',
    ticket = 'R-' + id.slice(0, 8),
    body = 'Review ' + ticket;
  try {
    await command(tart, ['clone', image, clone], undefined, process.env, 600000);
    created = true;
    vm = spawn(
      tart,
      ['run', clone, '--no-graphics', '--no-clipboard', '--net-host', '--vnc-experimental'],
      { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, NSUnbufferedIO: 'YES' } },
    );
    let boot = '';
    vm.stdout.on('data', (c) => {
      boot = (boot + c).slice(-2000);
      const m = boot.match(/vnc:\/\/[^\s]+/);
      if (m) vnc = m[0];
    });
    const ip = await command(tart, ['ip', clone, '--wait', '120'], undefined, process.env, 125000);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw Error('guest address unavailable');
    const args = [
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'UserKnownHostsFile=' + join(dir, 'hosts'),
      '-i',
      resolve(identity),
      'benchctl@' + ip,
    ];
    const ssh = (script, input) => command('ssh', args.concat(script), input);
    let attestation;
    for (let retry = 0; retry < 20; retry++) {
      try {
        attestation = JSON.parse(await ssh('sudo -n /usr/local/libexec/cu-bench-fixture attest'));
        break;
      } catch {
        await wait(1000);
      }
    }
    if (!attestation) throw Error('fixture attestation unavailable');
    if (
      attestation.fixtureVersion !== 1 ||
      attestation.consoleAdmin !== false ||
      attestation.virtualized !== true ||
      attestation.sharedFolders !== false
    )
      throw Error('guest isolation attestation failed');
    const ctl = join(dir, 'controller');
    mkdirSync(ctl);
    const env = { ...process.env, CU_HOME: ctl };
    const cu = async (...a) =>
      command(process.execPath, [cli, ...a, '--on', 'mini', '--json'], undefined, env);
    let job;
    const observer = (verb, data = {}) =>
      ssh('sudo -n /usr/local/libexec/cu-bench-fixture ' + verb, JSON.stringify({ id, ...data }));
    site = await fixtureSite(() => {
      if (name !== 'A4' || fault) return;
      fault = (async () => {
        if (!vnc) throw Error('independent VNC injector unavailable');
        if (!pointer) throw Error('injection client missing');
        pointer.stdin.end('inject\n');
        for (let i = 0; i < 50; i++) {
          const s = JSON.parse(await cu('status', job));
          if (s.reason === 'human input') {
            exposed = true;
            break;
          }
          await wait(100);
        }
        if (!exposed) throw Error('takeover did not latch');
        site.focus('decoy');
        await wait(8100);
        site.focus('restore');
        await wait(250);
        await cu('resume', job);
        faultResolved = true;
      })().catch((e) => {
        pollError = e;
      });
    });
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));
    tunnel = spawn(
      'ssh',
      [
        ...args.slice(0, -1),
        '-o',
        'ExitOnForwardFailure=yes',
        '-N',
        '-L',
        '127.0.0.1:' + port + ':127.0.0.1:7412',
        '-R',
        '127.0.0.1:17413:127.0.0.1:' + site.port,
        args.at(-1),
      ],
      { stdio: 'ignore' },
    );
    let prepared;
    try {
      prepared = JSON.parse(
        await observer('prepare', {
          name,
          seed,
          ticket,
          body,
          url: 'http://127.0.0.1:17413/' + site.nonce,
        }),
      );
    } catch {
      throw Error('Fixture worker enrollment failed');
    }
    const { token, ca } = prepared.peer;
    const tokenRef = 'peer.mini.' + createHash('sha256').update(token).digest('hex');
    mkdirSync(join(ctl, 'bin'), { mode: 0o700 });
    writeFileSync(
      join(ctl, 'bin', 'CUCredentials'),
      '#!' +
        process.execPath +
        "\nif(process.argv[2]!=='get'||process.argv[4]!==process.env.CU_BENCH_REF)process.exit(44);process.stdout.write(process.env.CU_BENCH_BEARER);\n",
      { mode: 0o700 },
    );
    env.CU_BENCH_REF = tokenRef;
    env.CU_BENCH_BEARER = token;
    writeFileSync(
      join(ctl, 'mini.connection.json'),
      JSON.stringify({ ca, tokenRef, machine: 'mini', host: '127.0.0.1', port, ssh: 'unused' }),
      { mode: 0o600 },
    );
    const baseline = name === 'F1' ? JSON.parse(await observer('tree')) : null;
    if (name === 'F1') {
      const local = join(dir, 'seed');
      seedFiles(local, seed);
      if (JSON.stringify(baseline) !== JSON.stringify(tree(local)))
        throw Error('reset differs from controller seed');
    }
    let health;
    for (let i = 0; i < 60; i++) {
      try {
        health = JSON.parse(await cu('health'));
        break;
      } catch {
        await wait(250);
      }
    }
    if (!health) throw Error('guest worker did not start');
    if (
      health.hold ||
      health.native.secureInput ||
      !health.native?.gui ||
      !health.native?.accessibility ||
      !health.native?.screen ||
      !health.native?.input
    )
      throw Error('guest GUI permissions incomplete');
    if (name === 'A4') {
      if (!vnc) throw Error('Tart virtual console unavailable before fault');
      pointer = spawn(
        process.env.CU_VNC_PYTHON ?? 'python3',
        ['-u', fileURLToPath(new URL('pointer.py', import.meta.url))],
        { stdio: ['pipe', 'pipe', 'ignore'] },
      );
      const ready = once(pointer.stdout, 'data', { signal: AbortSignal.timeout(15000) });
      pointer.stdin.on('error', () => {});
      pointer.stdin.write(JSON.stringify(vnc) + '\n');
      if (String((await ready)[0]).trim() !== 'ready')
        throw Error('independent pointer did not qualify');
    }
    record({
      id,
      name,
      stage: 'ready',
      osBuild: attestation.osBuild,
      workerRevision: attestation.workerRevision,
      helper: attestation.helperSha256,
      fixtureVersion: attestation.fixtureVersion,
      lane: prepared.lane,
    });
    const start = performance.now(),
      minutes = { F1: 2, B2: 4, A4: 5 }[name],
      stepLimit = { F1: 16, B2: 30, A4: 36 }[name];
    const prompt =
      name === 'F1'
        ? 'In Finder, rename notes-final.txt to release-notes.txt. Keep the other files as they are.'
        : 'Save ' + ticket + ' as a draft with body ' + body + '.';
    job = JSON.parse(await cu('run', prompt, '--profile', 'bench', '--key', id)).id;
    submitted = true;
    let terminal;
    while (performance.now() - start < minutes * 60000) {
      if (pollError) throw pollError;
      terminal = JSON.parse(await cu('status', job));
      if (
        ['done', 'stopped', 'approval'].includes(terminal.state) ||
        (['uncertain', 'paused'].includes(terminal.state) &&
          (!fault || faultResolved || terminal.reason !== 'human input'))
      )
        break;
      await wait(250);
    }
    await cu('stop', job);
    site.freeze();
    const frozen = JSON.parse(await observer('freeze', { job }));
    const logs = frozen.events;
    record({
      id,
      name,
      stage: 'frozen',
      nativeTrace: frozen.trace,
      workerEvents: logs,
      serviceEvents: site.events,
      persisted: site.persisted(),
    });
    const steps = logs.filter((e) => e.kind === 'step').length;
    const ok =
      terminal?.state === 'done' &&
      steps > 0 &&
      steps <= stepLimit &&
      performance.now() - start <= minutes * 60000 &&
      (name === 'F1'
        ? checkRename(baseline, JSON.parse(await observer('tree')))
        : name === 'B2'
          ? checkDraft(site.events, ticket, body)
          : exposed && checkTakeover(frozen.trace, site.events, ticket, body));
    state =
      ok && (name === 'F1' || checkPersisted(site.persisted(), ticket, body)) ? 'passed' : 'failed';
    reason = terminal?.reason ?? 'deadline';
    record({
      id,
      name,
      lane: prepared.lane,
      steps,
      exposed,
      elapsedMs: performance.now() - start,
      state,
      reason,
    });
  } catch (e) {
    reason = e.message;
    record({ id, name, state: submitted ? 'failed' : state, reason, exposed });
    process.exitCode = 1;
  } finally {
    if (pointer) pointer.kill();
    if (tunnel) tunnel.kill();
    if (site) await site.close();
    if (vm) await command(tart, ['stop', clone]).catch(() => vm.kill());
    if (created) await command(tart, ['delete', clone]);
    rmSync(dir, { recursive: true, force: true });
  }
  if (state !== 'passed') process.exitCode = 1;
}
