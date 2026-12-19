import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Recipe } from './settings.ts';
import type { Native } from './native.ts';
import { Credentials, reportCredentialRef } from './credentials.ts';
import { home } from './settings.ts';
import { importDownload, saveReport } from './files.ts';

export function latestLink(
  raw: unknown,
  index: string,
  prefix: string,
): { url: string; title: string; date: string } {
  if (!Array.isArray(raw)) throw Error('report index unreadable');
  const list = raw
    .flatMap((r) => {
      if (!r || typeof r.url !== 'string' || typeof r.title !== 'string') return [];
      try {
        const u = new URL(r.url),
          date = r.title.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
        if (
          !date ||
          u.protocol !== 'https:' ||
          u.origin !== new URL(index).origin ||
          u.username ||
          u.password ||
          !u.pathname.startsWith(prefix.endsWith('/') ? prefix : prefix + '/') ||
          /%2f|%5c/i.test(u.pathname)
        )
          return [];
        return [{ url: u.href, title: r.title.slice(0, 300), date }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  if (
    !list.length ||
    (list.length > 1 && list[0].date === list[1].date && list[0].url !== list[1].url)
  )
    throw Error('latest report missing or ambiguous');
  return list[0];
}
// The profile fixes both the credential namespace and the HTTPS origin. A link
// in the untrusted index cannot redirect a credential or choose a filesystem path.
export async function apiReport(
  r: Extract<Recipe, { kind: 'report' }>,
  dest: string,
  signal: AbortSignal,
  guard: (primitive?: string) => Promise<void>,
  request: typeof fetch = fetch,
  credential = (ref: string) => new Credentials(home()).required(ref),
) {
  if (!r.api) throw Error('report API unconfigured');
  const endpoint = new URL(r.api.index);
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.origin !== new URL(r.index).origin
  )
    throw Error('report API origin mismatch');
  const headers: Record<string, string> = {};
  let token: string | undefined;
  if (r.api.credential) {
    await guard();
    token = credential(reportCredentialRef(endpoint.origin, r.api.credential));
    if (!/^[!-~]+$/.test(token)) throw Error('invalid report API credential');
    headers.Authorization = 'Bearer ' + token;
  }
  const read = async (url: string, max: number, operation: string) => {
    await guard(operation);
    const reply = await request(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
    if (!reply.ok || !reply.body) {
      await reply.body?.cancel();
      throw Error('report API returned HTTP ' + reply.status);
    }
    const chunks: Uint8Array[] = [];
    const reader = reply.body.getReader();
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
          await reader.cancel();
          throw Error('report API response exceeds limit');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
  };
  const index = await read(endpoint.href, 1024 * 1024, 'api.report-index');
  let rows: unknown;
  try {
    rows = JSON.parse(index.toString('utf8'));
  } catch {
    throw Error('report API index is not JSON');
  }
  const selected = latestLink(rows, r.index, r.pathPrefix);
  const filename = r.filename ?? decodeURIComponent(basename(new URL(selected.url).pathname));
  const bytes = await read(selected.url, 64 * 1024 * 1024, 'api.report-download');
  if (token && (selected.title.includes(token) || bytes.includes(token)))
    throw Error('report response echoed its API credential');
  await guard('files.save-report');
  return {
    title: selected.title,
    date: selected.date,
    ...saveReport(dest, filename, bytes, r.sha256, selected.date),
  };
}

export async function downloadReport(
  r: Extract<Recipe, { kind: 'report' }>,
  dest: string,
  native: Native,
  signal: AbortSignal,
  guard: (primitive?: string) => Promise<void>,
) {
  if (r.api) return apiReport(r, dest, signal, guard);
  if (new URL(r.index).protocol !== 'https:') throw Error('report index requires HTTPS');
  const browser = async (verb: string, url?: string) => {
    await guard();
    signal.throwIfAborted();
    const reply = await native.call<{ value: string }>('act', {
      op: 'browser',
      app: r.app,
      verb,
      url,
      index: r.index,
    });
    return reply.value;
  };
  await browser('navigate', r.index);
  let selected: ReturnType<typeof latestLink> | undefined;
  for (let i = 0; i < 12 && !selected; i++) {
    await sleep(500, undefined, { signal });
    if ((await browser('url')) !== r.index) continue;
    const body = await browser('links');
    try {
      selected = latestLink(JSON.parse(body), r.index, r.pathPrefix);
    } catch {
      /* index may still be loading */
    }
  }
  if (!selected) throw Error('report index unavailable; check login, dates and approved URL');
  const downloads = join(homedir(), 'Downloads');
  const filename = r.filename ?? decodeURIComponent(basename(new URL(selected.url).pathname));
  if (!/^[a-zA-Z0-9_-][\w. -]{0,180}$/.test(filename)) throw Error('unrecognized report filename');
  if (existsSync(join(downloads, filename)))
    throw Error('download filename already present; choose a fresh filename');
  const since = Date.now() - 1000;
  await browser('navigate', selected.url);
  for (let i = 0; i < 60; i++) {
    await sleep(500, undefined, { signal });
    if (existsSync(join(downloads, filename)))
      return {
        ...selected,
        ...importDownload(downloads, filename, dest, r.sha256, since, selected.date),
      };
  }
  throw Error('browser download did not finish');
}
