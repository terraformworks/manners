import {
  constants as C,
  realpathSync,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  unlinkSync,
  statfsSync,
} from 'node:fs';
import { basename, join, relative, isAbsolute, sep } from 'node:path';
import { digest } from './journal.ts';

export function within(root: string, path: string) {
  const base = realpathSync(root),
    actual = realpathSync(path),
    rel = relative(base, actual);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw Error('outside work area');
  return actual;
}
export function importDownload(
  root: string,
  name: string,
  dest: string,
  expected: string | undefined,
  since: number,
  reportDate?: string,
) {
  if (name !== basename(name) || name === '.' || name === '..')
    throw Error('invalid download name');
  const from = join(root, name);
  within(root, from);
  const fd = openSync(from, C.O_RDONLY | C.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024 || !stat.size || stat.mtimeMs < since)
      throw Error('incomplete or old download');
    return saveReport(dest, name, readFileSync(fd), expected, reportDate);
  } finally {
    closeSync(fd);
  }
}

export function saveReport(
  dest: string,
  name: string,
  bytes: Buffer,
  expected?: string,
  reportDate?: string,
) {
  if (
    !/^[a-zA-Z0-9_-][\w. -]{0,180}$/.test(name) ||
    !bytes.length ||
    bytes.length > 64 * 1024 * 1024
  )
    throw Error('invalid report file');
  const checksum = digest(bytes);
  if (expected && checksum !== expected) throw Error('download checksum mismatch');
  if (!expected) {
    if (!reportDate || !/\.(csv|tsv|txt|md)$/i.test(name))
      throw Error('binary report requires an expected checksum');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!content.includes(reportDate) || /^\s*<(?:html|!doctype)/i.test(content))
      throw Error('dated report content did not match index');
  }
  return saveVerifiedFile(dest, name, bytes);
}

export function saveVerifiedFile(dest: string, name: string, bytes: Buffer) {
  if (!/^[a-zA-Z0-9_-][\w. -]{0,180}$/.test(name)) throw Error('invalid task filename');
  const checksum = digest(bytes);
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  if (!lstatSync(dest).isDirectory()) throw Error('task destination is not a directory');
  const file = join(dest, name);
  try {
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const out = openSync(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const saved = fstatSync(out);
    if (!saved.isFile() || saved.size !== bytes.length || digest(readFileSync(out)) !== checksum)
      throw Error('saved file checksum mismatch');
  } finally {
    closeSync(out);
  }
  return { file, bytes: bytes.length, sha256: checksum };
}

export function spaceAvailable(dir: string) {
  const info = statfsSync(dir);
  if (info.bavail * info.bsize < 2 * 1024 ** 3)
    throw Error('insufficient free space for recording');
}
export function pruneMedia(root: string, now = Date.now(), maxBytes = 512 * 1024 ** 2) {
  const media: { path: string; time: number; size: number }[] = [];
  let total = 0;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = join(root, d.name, 'media');
    let entries;
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(png|mp4|partial)$/.test(entry.name)) continue;
      const path = join(dir, entry.name);
      const stat = lstatSync(path);
      if (!stat.isFile()) continue;
      if (now - stat.mtimeMs > 7 * 86400_000) unlinkSync(path);
      else {
        total += stat.size;
        media.push({ path, time: stat.mtimeMs, size: stat.size });
      }
    }
  }
  for (const entry of media.sort((a, b) => a.time - b.time)) {
    if (total <= maxBytes) break;
    // A recording segment stays open for up to one minute. Protect current evidence.
    if (now - entry.time < 120_000) continue;
    unlinkSync(entry.path);
    total -= entry.size;
  }
}
