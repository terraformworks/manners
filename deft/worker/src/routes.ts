import { readFileSync, lstatSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Recipe } from './settings.ts';
import type { View, Native } from './native.ts';
import { digest } from './journal.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { cdpDraft } from './cdp.ts';

export const routeOrder = [
  'files',
  'process',
  'conductor-mcp',
  'api',
  'cdp',
  'applescript',
  'ax',
  'pixels',
] as const;
export type Route = (typeof routeOrder)[number];
export function structuredRoute(route: Route | undefined) {
  return route !== undefined && ['files', 'process', 'conductor-mcp', 'api', 'cdp'].includes(route);
}
export function chooseRoute<T extends { route: Route; available: boolean; surface: string }>(
  candidates: T[],
  surface: string,
) {
  return candidates
    .filter((c) => c.available && c.surface === surface)
    .sort((a, b) => routeOrder.indexOf(a.route) - routeOrder.indexOf(b.route))[0];
}
export async function rename(
  r: Extract<Recipe, { kind: 'rename' }>,
  native: Native,
  view: View,
  guard: (primitive?: string) => Promise<void>,
  signal: AbortSignal,
) {
  const dir = realpathSync(r.directory),
    src = join(dir, r.from),
    dst = join(dir, r.to);
  if (dir !== resolve(r.directory)) throw Error('rename root is no longer canonical');
  const source = lstatSync(src);
  if (!source.isFile() || source.size > 64 * 1024 * 1024 || existsSync(dst) || r.to === r.from)
    throw Error('rename precondition failed');
  const sha256 = digest(readFileSync(src));
  await guard();
  await native.call('act', {
    op: r.surface === 'Finder' ? 'finderRename' : 'fileRename',
    app: 'com.apple.finder',
    snapshot: view.snapshot,
    directory: dir,
    from: r.from,
    to: r.to,
  });
  for (let i = 0; i < 30; i++) {
    await guard();
    if (
      !existsSync(src) &&
      existsSync(dst) &&
      lstatSync(dst).isFile() &&
      digest(readFileSync(dst)) === sha256
    )
      return { from: r.from, to: r.to, directory: dir, sha256 };
    await sleep(100, undefined, { signal });
  }
  throw Error('rename result uncertain');
}
export async function draft(
  r: Extract<Recipe, { kind: 'draft' }>,
  op: 'focus' | 'fill' | 'save',
  native: Native,
  view: View,
  guard: (primitive?: string) => Promise<void>,
  signal: AbortSignal,
) {
  const u = new URL(r.url);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1'))
    throw Error('invalid draft origin');
  const route = chooseRoute(
    [
      { route: 'cdp' as const, available: !!r.cdpProfile, surface: r.cdpProfile ?? '' },
      { route: 'ax' as const, available: r.cdpProfile === undefined, surface: r.app },
    ],
    r.cdpProfile ?? r.app,
  );
  if (!route) throw Error('requested browser profile unavailable');
  if (route.route === 'cdp') return cdpDraft(r, op, guard, signal);
  const call = (verb: string, snapshot: string | undefined) =>
    native.call<{ matches: boolean; focused: boolean; saved: boolean }>('act', {
      ...r,
      op: verb,
      snapshot,
    });
  await guard();
  const result = await call(
    { focus: 'draftFocus', fill: 'draftFill', save: 'draftSave' }[op],
    view.snapshot,
  );
  if (op === 'focus' && result.focused) return { focus: r.ticketID };
  if (op === 'fill' && result.matches) return { ticket: r.ticket, matched: true };
  if (op !== 'save') throw Error('draft edit unverified');
  for (let i = 0; i < 24; i++) {
    await guard();
    const after = await native.call<View>('observe', { pixels: false });
    const current = await call('draftRead', after.snapshot);
    if (current.saved && current.matches) return { ticket: r.ticket, body: r.body, state: 'draft' };
    await sleep(100, undefined, { signal });
  }
  throw Error('draft save uncertain; inspect persisted state');
}
