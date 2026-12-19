import {
  copyFileSync,
  constants,
  renameSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { CodexEngine } from './engine.ts';
import { digest } from './journal.ts';
import type { Recipe } from './settings.ts';
import { run } from './process.ts';
import { within } from './files.ts';

export async function runTest(
  root: string,
  argv: string[],
  signal: AbortSignal,
  readOnlyRoots: string[] = [],
) {
  const command = argv[0] === 'node' ? process.execPath : argv[0];
  if (!isAbsolute(command)) throw Error('test executable must be absolute or node');
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cu-test-')));
  const literal = (p: string) => JSON.stringify(p);
  const folder = realpathSync(root),
    executable = realpathSync(command);
  // No network, Apple events, GUI services, keychain or login files. Only the scratch directory is writable.
  const profile = [
    '(version 1)(deny default)(import "dyld-support.sb")(allow process-exec process-fork)(allow signal (target self))(allow sysctl-read)',
    '(allow file-read-metadata)(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/bin")',
    '(subpath "/Library/Apple") (subpath "/private/var/db/timezone") (literal "/dev/null") (literal "/dev/urandom")',
    '(literal "/dev/random") (subpath ' +
      literal(folder) +
      ') (literal ' +
      literal(executable) +
      '))',
    '(allow file-read* file-write* (subpath ' + literal(scratch) + ') (literal "/dev/null"))',
    '(allow mach-lookup (global-name "com.apple.system.logger"))',
    ...readOnlyRoots.map((p) => '(allow file-read* (subpath ' + literal(realpathSync(p)) + '))'),
  ].join(' ');
  try {
    const out = await run('/usr/bin/sandbox-exec', ['-p', profile, executable, ...argv.slice(1)], {
      cwd: folder,
      signal,
      env: { PATH: '/usr/bin:/bin', TMPDIR: scratch, LANG: 'en_US.UTF-8' },
      timeout: 120_000,
    });
    return { exit: out.code, output: (out.stdout + '\n' + out.stderr).slice(-8000), command: argv };
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

export async function fixCode(
  r: Extract<Recipe, { kind: 'code' }>,
  dest: string,
  task: string,
  engine: CodexEngine,
  signal: AbortSignal,
  guard: (primitive?: string) => Promise<void>,
) {
  const files = new Map<string, string>();
  await guard('files.stage');
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  if (realpathSync(dest) !== resolve(realpathSync(dirname(dest)), dest.split('/').at(-1)!))
    throw Error('work directory symlink');
  for (const name of r.files) {
    const src = within(r.seed, join(r.seed, name));
    if (
      isAbsolute(name) ||
      relative(realpathSync(r.seed), src) !== name ||
      name.split('/').some((s) => s.startsWith('.')) ||
      !lstatSync(src).isFile() ||
      lstatSync(src).size > 128_000
    )
      throw Error('unsafe or oversized source file');
    const dst = join(dest, name);
    let parent = realpathSync(dest);
    for (const part of name.split('/').slice(0, -1)) {
      parent = join(parent, part);
      if (!existsSync(parent)) mkdirSync(parent, { mode: 0o700 });
      if (lstatSync(parent).isSymbolicLink() || realpathSync(parent) !== parent)
        throw Error('work directory changed');
    }
    if (!existsSync(dst)) {
      await guard('files.copy');
      copyFileSync(src, dst, constants.COPYFILE_EXCL);
    }
    if (within(dest, dst) !== resolve(realpathSync(dest), name))
      throw Error('unexpected file in work area');
    const stat = lstatSync(dst);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128000)
      throw Error('untrusted staged file');
    files.set(name, readFileSync(dst, 'utf8'));
  }
  if (r.editable.some((f) => !files.has(f))) throw Error('editable file missing from fixture');
  await guard('process.test');
  const before = await runTest(dest, r.test, signal);
  if (before.exit === 0) return { before, after: before, changes: [], directory: dest };
  const edits = z.strictObject({
    changes: z
      .array(z.strictObject({ file: z.string(), contents: z.string().max(128_000) }))
      .max(16),
  });
  const result = await engine.structured(
    edits,
    JSON.stringify({
      task,
      files: Object.fromEntries(files),
      editable: r.editable,
      failure: before,
      request:
        'Repair this bug. Return full replacement contents only for editable files. Preserve the tests.',
    }),
    undefined,
    signal,
  );
  await guard();
  if (!result.changes.length || result.changes.some((c) => !r.editable.includes(c.file)))
    throw Error('invalid proposed edits');
  for (const c of result.changes) {
    await guard('files.edit');
    const path = within(dest, join(dest, c.file));
    if (relative(realpathSync(dest), path) !== c.file) throw Error('editable target changed');
    const temporary = join(dirname(path), '.cu-' + randomUUID());
    try {
      writeFileSync(temporary, c.contents, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  await guard('process.test');
  const after = await runTest(dest, r.test, signal);
  const changes = result.changes.map((c) => ({
    file: c.file,
    before: digest(files.get(c.file)!),
    after: digest(c.contents),
  }));
  if (after.exit !== 0)
    throw Error('independent test failed, exit ' + after.exit + ': ' + after.output);
  return { before, after, changes, directory: dest };
}
