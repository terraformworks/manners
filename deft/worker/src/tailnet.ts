import { connect } from 'node:net';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { checkedText, checkedJSON, checkedProfileList, RecipeCLIError } from './cli-result.ts';
import { cleanEnv, run } from './process.ts';
import type { Recipe } from './settings.ts';
import type { Native } from './native.ts';
import type { Action } from './actions.ts';
import { digest } from './journal.ts';

type RecipeT = Extract<Recipe, { kind: 'tailnet' }>;
const bundleCLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
async function command(args: string[], signal?: AbortSignal) {
  const binary = existsSync('/usr/local/bin/tailscale') ? '/usr/local/bin/tailscale' : bundleCLI;
  return run(binary, args, {
    signal,
    timeout: 10000,
    env: { ...cleanEnv(), TAILSCALE_BE_CLI: '1' },
  });
}
export type TailnetCommand = typeof command;
async function cli(args: string[], signal?: AbortSignal, invoke = command) {
  return checkedText('tailscale ' + args[0], await invoke(args, signal));
}
async function cliJSON(args: string[], signal?: AbortSignal, invoke = command) {
  return checkedJSON('tailscale ' + args.join(' '), await invoke(args, signal));
}
const loginKey = 'TailscaleStartOnLogin';
const prefsFile = () => join(homedir(), 'Library/Preferences/io.tailscale.ipn.macsys.plist');
async function loginPreference(signal?: AbortSignal) {
  const result = await run('/usr/bin/defaults', ['read', prefsFile(), loginKey], { signal });
  if (
    result.code === 1 &&
    result.stderr.includes(loginKey) &&
    result.stderr.includes('does not exist')
  )
    return { offered: true, enabled: false, value: 'unset' };
  const value = checkedText('defaults read ' + loginKey, result).trim();
  if (!['0', '1'].includes(value)) throw Error('unexpected value for ' + loginKey);
  return { offered: true, enabled: value === '1', value };
}
async function unattendedPreference(signal?: AbortSignal, invoke = command) {
  const result = await invoke(['set', '--help'], signal);
  // Go's help output can use stderr on a successful invocation.
  checkedText('tailscale set --help', result);
  const help = result.stdout + '\n' + result.stderr;
  if (!/tailscale set \[flags\]/i.test(help))
    throw Error('could not verify Tailscale set capabilities');
  if (!/^\s*--unattended\b/m.test(help)) return { offered: false, enabled: false };
  const prefs = await cliJSON(['debug', 'prefs'], signal, invoke);
  if (typeof prefs?.ForceDaemon !== 'boolean') throw Error('could not verify unattended setting');
  return { offered: true, enabled: prefs.ForceDaemon as boolean };
}
async function localState(invoke = command, signal?: AbortSignal) {
  const status = await cliJSON(['status', '--json'], signal, invoke);
  if (!status || typeof status.BackendState !== 'string')
    throw Error('tailscale status --json: missing backend state');
  const profiles = checkedProfileList(
    'tailscale switch --list',
    await invoke(['switch', '--list'], signal),
  );
  const dns = String(status.Self?.DNSName ?? '').replace(/\.$/, '');
  return {
    tailnet: String(status.CurrentTailnet?.Name ?? ''),
    running: status.BackendState === 'Running',
    dns,
    profiles,
    status,
  };
}
async function listener(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');
    const finish = (r: boolean) => {
      socket.destroy();
      resolve(r);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(800, () => finish(false));
  });
}
export function mappingState(cfg: any, key: string, backend: string, publicRoute: boolean) {
  const web = cfg.Web?.[key]?.Handlers ?? {},
    root = web['/'],
    funnel = cfg.AllowFunnel?.[key] === true;
  const port = key.split(':').at(-1)!;
  if (publicRoute && Object.keys(web).some((path) => path !== '/'))
    throw Error('public listener has additional paths');
  if (
    (root && root.Proxy !== backend) ||
    (!publicRoute && funnel) ||
    (cfg.TCP?.[port] && !cfg.TCP[port].HTTPS)
  )
    throw Error('existing route conflicts with approved mapping');
  return root?.Proxy === backend && funnel === publicRoute;
}
async function verifyProcess(r: RecipeT) {
  if (!r.script || !r.backend) throw Error('public route requires an identified local process');
  const listener = await run('/usr/sbin/lsof', [
    '-nP',
    '-a',
    '-iTCP@127.0.0.1:' + r.backend,
    '-sTCP:LISTEN',
    '-Fp',
  ]);
  const ids = checkedText('lsof public backend', listener)
    .split('\n')
    .filter((l) => /^p\d+$/.test(l));
  if (ids.length !== 1) throw Error('public backend listener identity unverified');
  const command = await run('/bin/ps', ['-p', ids[0].slice(1), '-o', 'command=']);
  const parts = checkedText('ps public backend', command).trim().split(/\s+/);
  if (!parts[0]?.endsWith('/node') || parts[1] !== r.script)
    throw Error('public backend is not the approved script');
}

export async function accountVerified(r: RecipeT, invoke = command, signal?: AbortSignal) {
  const s = await localState(invoke, signal);
  return (
    s.running &&
    s.tailnet === r.target &&
    (!r.source || s.profiles.some((p) => p.tailnet === r.source))
  );
}
export function accountRoute(plan: { write: boolean; profile?: string | null }) {
  if (plan.write && plan.profile === null)
    return {
      route: 'ax' as const,
      guiReason:
        'The target has no saved Tailscale profile to switch to. New-account CLI login failed in the remote session; the approved menu-bar sign-in is required.',
    };
  return { route: 'process' as const, guiReason: undefined };
}
export function networkAction(
  r: RecipeT,
  native: Native,
  area: string,
  backend = command,
  trace?: (command: string) => void,
): Action {
  const invoke: TailnetCommand = (args, signal) => {
    // Preserve command names, never profile IDs, backend URLs or authentication arguments.
    const safe = args
      .slice(1)
      .filter((a) => ['--json', '--list', '--help', 'status', 'prefs'].includes(a));
    trace?.(['tailscale', args[0], ...safe].join(' '));
    return backend(args, signal);
  };
  let bound = '';
  const read = async (signal?: AbortSignal) => {
    const s = await localState(invoke, signal);
    const info = { app: r.app, operation: r.operation, current: s.tailnet, target: r.target };
    if (!s.running) throw Error('Tailscale requires owner authentication');
    if (r.operation === 'inventory') return { ...info, write: false };
    if (r.operation === 'account') {
      if (s.tailnet !== r.target && (!r.source || s.tailnet !== r.source))
        throw Error('current tailnet differs from the requested source');
      if (r.source && !s.profiles.some((p) => p.tailnet === r.source))
        throw Error('original profile not available for rollback');
      const found = s.profiles.filter((p) => p.tailnet === r.target);
      if (found.length > 1) throw Error('ambiguous target profile');
      return {
        ...info,
        write: s.tailnet !== r.target,
        preserve: r.source,
        profile: found[0]?.id ?? null,
        operationDetail: found.length
          ? 'switch to saved account'
          : 'open Add account in Tailscale and authenticate the target account; retain the old profile',
      };
    }
    if (s.tailnet !== r.target) throw Error('wrong tailnet; no dependent step can run');
    if (r.operation === 'settings' || r.operation === 'proof') return { ...info, write: false };
    if (r.operation === 'loginItem' || r.operation === 'unattended') {
      const setting =
        r.operation === 'loginItem'
          ? await loginPreference(signal)
          : await unattendedPreference(signal, invoke);
      return { ...info, ...setting, write: setting.offered && !setting.enabled, newValue: true };
    }
    if (!r.port || !r.backend || !s.dns.endsWith('.ts.net'))
      throw Error('missing verified hostname or approved ports');
    const pub = r.operation === 'funnel',
      key = s.dns + ':' + r.port,
      to = 'http://127.0.0.1:' + r.backend;
    const up = await listener(r.backend);
    if (!up && pub) throw Error('public backend is offline');
    if (!up)
      return {
        ...info,
        backend: to,
        online: false,
        url: 'https://' + key,
        public: pub,
        script: r.script,
        write: false,
      };
    if (pub) await verifyProcess(r);
    const cfg = (await cliJSON(['serve', 'status', '--json'], signal, invoke)) ?? {};
    const present = mappingState(cfg, key, to, pub);
    return {
      ...info,
      backend: to,
      online: up,
      url: 'https://' + key,
      public: pub,
      script: r.script,
      write: up && !present,
    };
  };
  const action: Action = {
    description:
      r.operation === 'settings' ? 'Read Tailscale login and unattended settings' : r.description,
    route: 'process',
    writes: true,
    approval: false,
    effect: '',
    binding: async () => {
      const plan = await read();
      action.approval = plan.write;
      if (r.operation === 'account' && 'profile' in plan) Object.assign(action, accountRoute(plan));
      bound = JSON.stringify(plan);
      return bound;
    },
    execute: async (guard, signal) => {
      await guard();
      const plan = await read(signal);
      if (JSON.stringify(plan) !== bound)
        throw Error('network state changed; obtain a new exact authorization');
      if (r.operation === 'inventory') {
        const current = await localState(invoke, signal);
        const config = (await cliJSON(['serve', 'status', '--json'], signal, invoke)) ?? {};
        const backup = join(area, 'original-serve.json'),
          data = JSON.stringify(config, null, 2);
        await guard('files.snapshot-routes');
        try {
          writeFileSync(backup, data, { mode: 0o600, flag: 'wx' });
        } catch (e) {
          if (
            (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
            readFileSync(backup, 'utf8') !== data
          )
            throw e;
        }
        return {
          tailnet: current.tailnet,
          device: current.dns,
          profiles: current.profiles.map((p) => p.tailnet),
          routesHash: digest(data),
          backup,
        };
      }
      if (r.operation === 'account' && 'profile' in plan) {
        if (plan.write) {
          if (plan.profile) {
            await guard('tailscale.switch');
            await cli(['switch', plan.profile], signal, invoke);
          } else {
            await native.call('act', { op: 'tailnetAdd', app: r.app, from: r.source });
          }
          for (let i = 0; i < 5; i++) {
            if (await accountVerified(r, invoke, signal)) break;
            await wait(300, undefined, { signal });
          }
        }
        if (!(await accountVerified(r, invoke, signal)))
          throw Error(
            'Owner sign-in required in the worker browser for ' +
              r.target +
              '. Enter any password or 2FA yourself, then resume; the previous profile is retained.',
          );
        return { tailnet: r.target, previousProfileRetained: true };
      }
      if (r.operation === 'settings') {
        return {
          loginItem: await loginPreference(signal),
          unattended: await unattendedPreference(signal, invoke),
        };
      }
      if ((r.operation === 'loginItem' || r.operation === 'unattended') && 'offered' in plan) {
        if (!plan.offered) return { setting: r.operation, offered: false };
        if (plan.write) {
          if (r.operation === 'loginItem') {
            await guard('tailscale.start-on-login');
            checkedText(
              'defaults write ' + loginKey,
              await run('/usr/bin/defaults', ['write', prefsFile(), loginKey, '-bool', 'true'], {
                signal,
              }),
            );
          } else {
            await guard('tailscale.unattended');
            await cli(['set', '--unattended=true'], signal, invoke);
          }
        }
        const value =
          r.operation === 'loginItem'
            ? await loginPreference(signal)
            : await unattendedPreference(signal, invoke);
        if (!value.enabled) throw Error('setting change not verified');
        return { setting: r.operation, enabled: true };
      }
      if ((r.operation === 'serve' || r.operation === 'funnel') && 'online' in plan) {
        if (!plan.online)
          return { skipped: true, reason: 'backend offline', backend: plan.backend };
        if (plan.write) {
          await guard('tailscale.' + r.operation);
          try {
            await cli([r.operation, '--bg', '--https=' + r.port, plan.backend], signal, invoke);
          } catch (error) {
            if (error instanceof RecipeCLIError) throw error;
            if (r.operation === 'funnel')
              throw Error(
                'Funnel not confirmed; check whether the target tailnet requires admin enablement before resuming',
              );
            throw Error('Serve mapping not confirmed');
          }
        }
        const s = await localState(invoke, signal),
          cfg = (await cliJSON(['serve', 'status', '--json'], signal, invoke)) ?? {};
        if (
          s.tailnet !== r.target ||
          !mappingState(cfg, s.dns + ':' + r.port, plan.backend, plan.public)
        )
          throw Error('route verification failed');
        return { url: plan.url, backend: plan.backend, public: plan.public };
      }
      if (r.operation === 'proof') {
        const s = await localState(invoke, signal);
        const peers = Object.values(s.status.Peer ?? {}).filter(
          (p: any) => p.Online === true && String(p.DNSName).split('.')[0] === r.peer,
        ) as { DNSName: string }[];
        if (peers.length !== 1 || !r.peerUser)
          throw Error('other worker not online in the target tailnet');
        const dns = peers[0].DNSName.replace(/\.$/, '');
        if (!/^[a-z0-9.-]+\.ts\.net$/i.test(dns)) throw Error('invalid peer DNS name');
        await guard('tailscale.peer-proof');
        const result = await run(
          '/usr/bin/ssh',
          [
            '-o',
            'BatchMode=yes',
            '-o',
            'StrictHostKeyChecking=yes',
            '-o',
            'ConnectTimeout=5',
            r.peerUser + '@' + dns,
            '/bin/hostname -s',
          ],
          { signal },
        );
        if (result.code)
          throw Error('peer is visible; SSH by tailnet name requires trusted host and worker key');
        return { tailnet: s.tailnet, peer: dns, sshHostname: result.stdout.trim() };
      }
      throw Error('unsupported network operation');
    },
  };
  return action;
}
