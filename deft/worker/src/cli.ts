import { readinessText } from './readiness.ts';
import { request as https } from 'node:https';
import { request as http } from 'node:http';
import { generateKeyPairSync, randomUUID, sign, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, fstatSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { home, privateRead, settings } from './settings.ts';
import { Credentials, readPeer, reportCredentialRef, savePeer, type Peer } from './credentials.ts';
import { pinnedAgent, sshTarget } from './transport.ts';
import { cleanEnv, run } from './process.ts';

process.umask(0o077);
const options = parseArgs({
  allowPositionals: true,
  options: {
    on: { type: 'string' },
    via: { type: 'string' },
    host: { type: 'string' },
    origin: { type: 'string' },
    direct: { type: 'boolean' },
    app: { type: 'string' },
    recipient: { type: 'string' },
    'text-file': { type: 'string' },
    ssh: { type: 'string' },
    key: { type: 'string' },
    profile: { type: 'string' },
    after: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const [cmd, arg] = options.positionals,
  values = options.values;
const dir = home(),
  socketPath = join(dir, 'owner.sock');
const secrets = new Credentials(dir);
async function send(
  peer: Peer | undefined,
  method: string,
  path: string,
  data?: unknown,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const options = peer
      ? {
          agent: pinnedAgent(peer),
          hostname: peer.host,
          port: peer.port,
          servername: 'localhost',
          ca: peer.ca,
          headers: { Authorization: 'Bearer ' + peer.token, 'Content-Type': 'application/json' },
        }
      : { socketPath };
    const req = (peer ? https : http)({ ...options, method, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (b) => (body += b));
      res.on('end', () => {
        try {
          const result = JSON.parse(body);
          if ((res.statusCode ?? 500) >= 300) reject(Error(result.error ?? 'request failed'));
          else resolve(result);
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(20000, () => req.destroy(Error('worker timeout')));
    req.on('error', reject);
    req.end(data === undefined ? undefined : JSON.stringify(data));
  });
}
async function stdin() {
  let value = '';
  for await (const b of process.stdin) {
    value += b;
    if (value.length > 8192) throw Error('input too large');
  }
  return value;
}
async function ssh(host: string, verb: string, input: string, via?: string) {
  sshTarget(host);
  const route = via ? ['-J', sshTarget(via)] : [];
  const out = await run(
    '/usr/bin/ssh',
    [
      '-a',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'BatchMode=yes',
      ...route,
      host,
      '~/.local/bin/cu ' + verb,
    ],
    {
      input,
      env: { ...cleanEnv(), SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
    },
  );
  if (out.code) throw Error('SSH ' + verb + ' failed (exit ' + out.code + ')');
  // Enrollment responses contain a bearer. Never include parser excerpts in diagnostics.
  try {
    return JSON.parse(out.stdout);
  } catch {
    throw Error('Invalid SSH ' + verb + ' response');
  }
}
function save(name: string, v: string) {
  writeFileSync(join(dir, name), v, { mode: 0o600, flag: 'wx' });
}
function display(v: unknown) {
  console.log(JSON.stringify(v, null, 2));
}
const safeText = (v: unknown) =>
  String(v ?? '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
function status(v: any) {
  if (values.json) return display(v);
  console.log(safeText([v.machine, v.id, v.state, v.reason].filter(Boolean).join(' · ')));
  if (v.budget)
    console.log(
      'Allowance · ' +
        v.budget.used.step +
        '/' +
        v.budget.limits.steps +
        ' steps · ' +
        v.budget.used.hosted +
        '/' +
        v.budget.limits.hosted +
        ' hosted reservations · until ' +
        new Date(v.budget.deadline).toISOString(),
    );
  if (v.lastVerified)
    console.log(
      'Last verified ' +
        new Date(v.lastVerified.at).toISOString() +
        ' · ' +
        safeText(JSON.parse(v.lastVerified.data).action),
    );
  for (const row of v.report ?? []) {
    const { action, result } = JSON.parse(row.data);
    console.log('✓ ' + safeText(action));
    if (result.workspaces)
      for (const w of result.workspaces)
        console.log(
          '  ' + safeText(typeof w === 'string' ? w : [w.repo, w.name].filter(Boolean).join(' / ')),
        );
    else if (result.after)
      console.log(
        '  test exit ' +
          safeText(result.before.exit) +
          ' → ' +
          safeText(result.after.exit) +
          ' · ' +
          safeText(result.directory),
      );
    else console.log('  ' + safeText(JSON.stringify(result)).slice(0, 700));
  }
  if (v.pending) console.log('Pending · ' + safeText(JSON.parse(v.pending).action));
  if (v.summary?.captureMode) console.log('Capture · ' + safeText(v.summary.captureMode));
  if (v.summary?.image) console.log('Final screenshot · ' + safeText(v.summary.image));
  if (v.summary?.media) console.log('Local recording directory · ' + safeText(v.summary.media));
}
async function main() {
  if (values.help || !cmd) {
    console.log(
      'cu pair --on mini|air --ssh USER@HOST\ncu run "task" --on mini|air [--profile NAME] [--key ID]\ncu route --on mini|air [--via USER@JUMP | --direct] [--host WORKER] [--ssh USER@WORKER]\ncu console --on mini|air [--after SEQ]\ncu map --app BUNDLE-ID --on mini|air\ncu send --app SERVICE --recipient ID --text-file FILE --profile NAME --on mini|air\ncu status|metrics|logs|pause|resume|approve TASK --on mini|air\ncu stop [TASK] --on mini|air\ncu health|readiness --on mini|air\ncu enroll-vision-token | enroll-report-token NAME --origin HTTPS-ORIGIN (worker, piped input)\nUse --json for machine-readable output.',
    );
    return;
  }
  if (cmd === 'health-local') {
    display(await send(undefined, 'GET', '/v1/health'));
    return;
  }
  if (cmd === 'enroll-report-token') {
    if (
      !arg ||
      !values.origin ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(arg) ||
      process.stdin.isTTY ||
      !existsSync(join(dir, 'worker.json'))
    )
      throw Error('pipe the report API token to enroll-report-token NAME on the worker');
    const ref = reportCredentialRef(values.origin, arg);
    const value = (await stdin()).trim();
    if (!value || /[\x00-\x20\x7f]/.test(value)) throw Error('invalid report bearer');
    if (secrets.ensure(ref, () => value) !== value) throw Error('report credential already exists');
    display({ enrolled: true });
    return;
  }
  if (cmd === 'enroll-vision-token') {
    if (process.stdin.isTTY || !existsSync(join(dir, 'worker.json')))
      throw Error('pipe the token to the worker');
    const value = (await stdin()).trim();
    if (value.length < 32 || value === secrets.required('worker.token', 'worker.token').trim())
      throw Error('Vision requires a distinct token');
    if (secrets.ensure('vision.token', () => value, 'vision.token').trim() !== value)
      throw Error('Vision credential already exists');
    display({ enrolled: true });
    return;
  }
  if (cmd === 'enroll') {
    if (process.stdout.isTTY || fstatSync(1).isFile() || !process.env.SSH_CONNECTION)
      throw Error('pair through SSH');
    const pub = await stdin();
    if (!/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\n?$/.test(pub))
      throw Error('invalid public key');
    if (existsSync(join(dir, 'owner.pub')) && privateRead('owner.pub') !== pub)
      throw Error('owner key already enrolled');
    if (!existsSync(join(dir, 'owner.pub'))) save('owner.pub', pub);
    const c = settings();
    display({
      host: c.listen,
      port: c.port,
      token: secrets.required('worker.token', 'worker.token').trim(),
      ca: new X509Certificate(privateRead('server.crt')).toString(),
      machine: c.machine,
    });
    return;
  }
  if (cmd === 'redeem') {
    if (!process.env.SSH_CONNECTION) throw Error('redeem through SSH');
    const { id, signature } = JSON.parse(await stdin());
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('invalid task');
    display(await send(undefined, 'POST', '/v1/tasks/' + id + '/approve', { signature }));
    return;
  }
  const on = values.on;
  if (on !== 'mini' && on !== 'air') throw Error('use --on mini or --on air');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (cmd === 'pair') {
    if (existsSync(join(dir, 'worker.json'))) throw Error('enroll workers from the controller Mac');
    const signingKey = secrets.ensure(
      'sign.key',
      () =>
        generateKeyPairSync('ed25519')
          .privateKey.export({ format: 'pem', type: 'pkcs8' })
          .toString(),
      'sign.key',
    );
    const { createPublicKey } = await import('node:crypto');
    const pub = createPublicKey(signingKey).export({ format: 'pem', type: 'spki' }).toString();
    const alias = values.ssh ?? on,
      info = await ssh(alias, 'enroll', pub, values.via);
    if (info.machine !== on) throw Error('worker identity mismatch');
    const peer = { ...info, ssh: alias, via: values.via };
    const health = await send(peer, 'GET', '/v1/health');
    if (health.machine !== on) throw Error('worker identity mismatch');
    savePeer(secrets, on, peer);
    display({ paired: on, health });
    return;
  }
  const peer = readPeer(secrets, on),
    base = '/v1/tasks';
  if (peer.machine !== on) throw Error('worker identity mismatch');
  if (values.direct && values.via) throw Error('choose one route');
  if (values.direct || values.via) peer.via = values.via && sshTarget(values.via);
  if (cmd === 'route') {
    if (values.host) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(values.host)) throw Error('invalid worker host');
      peer.host = values.host;
    }
    if (values.ssh) peer.ssh = sshTarget(values.ssh);
    const health = await send(peer, 'GET', '/v1/health');
    if (health.machine !== on) throw Error('worker identity mismatch');
    savePeer(secrets, on, peer);
    display({ machine: on, host: peer.host, ssh: peer.ssh, via: peer.via ?? 'direct' });
    return;
  }
  if (cmd === 'console') {
    let after = Number(values.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw Error('invalid console cursor');
    for (;;) {
      const { events } = await send(peer, 'GET', '/v1/console?after=' + after);
      for (const event of events)
        console.log(
          values.json
            ? JSON.stringify(event)
            : new Date(event.observed_at).toISOString() +
                ' ' +
                event.state +
                ' (' +
                event.source +
                ')' +
                (event.loginwindow_reason
                  ? ' · loginwindow ' + safeText(event.loginwindow_reason)
                  : ''),
        );
      if (events.length < 100) return;
      after = events.at(-1).seq;
    }
  }
  if (cmd === 'readiness') {
    const report = await send(peer, 'GET', '/v1/readiness');
    if (report.machine !== on) throw Error('worker identity mismatch');
    if (values.json) display(report);
    else console.log(readinessText(report));
    if (!report.ready) process.exitCode = 1;
    return;
  }
  if (cmd === 'health') {
    display(await send(peer, 'GET', '/v1/health'));
    return;
  }
  if (cmd === 'map') {
    if (!values.app || !/^[A-Za-z0-9.-]+$/.test(values.app))
      throw Error('map needs --app BUNDLE-ID');
    status(
      await send(peer, 'POST', base, {
        key: values.key ?? randomUUID(),
        request: 'Inspect accessible bindings for ' + values.app,
        profile: 'default',
      }),
    );
    return;
  }
  if (cmd === 'send') {
    if (!values.profile || !values.app || !values.recipient || !values['text-file'])
      throw Error(
        'use send --profile NAME --app SERVICE --recipient ID --text-file FILE --on mini|air',
      );
    const { messageOrder } = await import('./send.ts');
    const order = messageOrder.parse({
      operation: 'send-one',
      app: values.app,
      recipient: values.recipient,
      text: readFileSync(values['text-file'], 'utf8'),
    });
    const key = values.key ?? randomUUID();
    console.error('submission key ' + key);
    status(
      await send(peer, 'POST', base, {
        key,
        request: JSON.stringify(order),
        profile: values.profile,
      }),
    );
    return;
  }
  if (cmd === 'run') {
    if (!arg) throw Error('task text required');
    const key = values.key ?? randomUUID();
    console.error('submission key ' + key);
    status(
      await send(peer, 'POST', base, { key, request: arg, profile: values.profile ?? 'default' }),
    );
    return;
  }
  if (cmd === 'stop' && !arg) {
    display(await send(peer, 'POST', '/v1/stop'));
    return;
  }
  if (!arg || !/^[a-f0-9-]{36}$/.test(arg)) throw Error('task id required');
  const path = base + '/' + arg;
  if (cmd === 'approve') {
    const job = await send(peer, 'GET', path);
    if (job.state !== 'approval' || !job.pending) throw Error('no outstanding approval');
    const challenge = JSON.parse(job.pending);
    if (challenge.machine !== on || challenge.task !== arg || challenge.expires <= Date.now())
      throw Error('wrong or expired challenge');
    // Render control and bidi characters visibly before asking for the single-use signature.
    const effect = (() => {
      try {
        return JSON.parse(challenge.effect);
      } catch {
        return null;
      }
    })();
    if (effect?.kind === 'message')
      console.log(
        'One message from ' +
          safeText(effect.account) +
          ' via ' +
          safeText(effect.service) +
          ' (' +
          safeText(effect.app) +
          ').',
      );
    console.log(
      JSON.stringify(
        effect?.kind === 'message'
          ? {
              ...challenge,
              effect: {
                app: effect.app,
                service: effect.service,
                account: effect.account,
                origin: effect.origin,
                recipient: effect.recipient,
                subject: effect.subject,
                exactText: effect.text,
              },
            }
          : challenge,
        null,
        2,
      ).replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => '\\u' + c.charCodeAt(0).toString(16)),
    );
    if (!process.stdin.isTTY) throw Error('approval requires an interactive owner terminal');
    const { createInterface } = await import('node:readline/promises');
    const tty = createInterface({ input: process.stdin, output: process.stdout });
    let ok;
    try {
      ok = await tty.question(
        'Type the final eight characters of the displayed nonce to approve: ',
      );
    } finally {
      tty.close();
    }
    if (ok !== challenge.nonce.slice(-8)) throw Error('approval cancelled');
    const signature = sign(
      null,
      Buffer.from(job.pending),
      secrets.required('sign.key', 'sign.key'),
    ).toString('base64');
    display(await ssh(peer.ssh, 'redeem', JSON.stringify({ id: arg, signature }), peer.via));
    return;
  }
  if (cmd === 'metrics') {
    const { distribution } = await import('./budget.ts');
    let cursor = 0;
    const samples = new Map<string, number[]>();
    const models: any[] = [];
    let outcomes: Record<string, number> = {};
    for (;;) {
      const page = await send(peer, 'GET', path + '/logs?after=' + cursor);
      for (const event of page.events) {
        const data = JSON.parse(event.data);
        if (event.kind === 'outcome') {
          outcomes[data.verdict] = (outcomes[data.verdict] ?? 0) + 1;
          const key = 'action/' + (data.route ?? 'unknown') + '/elapsedMs';
          if (typeof data.elapsedMs === 'number') {
            if (!samples.has(key)) samples.set(key, []);
            samples.get(key)!.push(data.elapsedMs);
          }
        }
        if (event.kind === 'metric') {
          for (const [key, val] of Object.entries(data))
            if (key.endsWith('Ms') && typeof val === 'number') {
              const name = [data.stage, data.route ?? data.model ?? 'local', key].join('/');
              if (!samples.has(name)) samples.set(name, []);
              samples.get(name)!.push(val);
            }
          if (data.stage === 'model')
            models.push({
              model: data.model,
              usage: data.usage,
              images: data.images,
              apiSpendUsd: 0,
            });
        }
      }
      if (page.events.length < 100) break;
      cursor = page.next;
    }
    display({
      outcomes,
      distributions: Object.fromEntries([...samples].map(([k, v]) => [k, distribution(v)])),
      hosted: models,
    });
    return;
  }
  if (cmd === 'logs') {
    let after = Number(values.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw Error('invalid cursor');
    for (;;) {
      const page = await send(peer, 'GET', path + '/logs?after=' + after);
      for (const event of page.events) {
        if (values.json) console.log(JSON.stringify({ ...event, data: JSON.parse(event.data) }));
        else
          console.log(
            new Date(event.at).toISOString() +
              ' ' +
              safeText(event.kind) +
              ' ' +
              safeText(event.data),
          );
      }
      if (page.events.length < 100) break;
      after = page.next;
    }
    return;
  }
  if (cmd === 'status') {
    status(await send(peer, 'GET', path));
    return;
  }
  if (cmd === 'stop' || cmd === 'pause' || cmd === 'resume') {
    display(await send(peer, 'POST', path + '/' + cmd));
    return;
  }
  throw Error('commands: pair, run, status, logs, pause, stop, resume, health, approve');
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
