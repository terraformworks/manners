import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixCode } from '../src/coding.ts';
import { CodexEngine } from '../src/engine.ts';

const area = mkdtempSync(join(tmpdir(), 'cu-code-'));
try {
  const result = await fixCode(
    {
      kind: 'code',
      description: 'repair sum',
      seed: fileURLToPath(new URL('../fixtures/repair/', import.meta.url)),
      files: ['verify.mjs', 'total.mjs'],
      editable: ['total.mjs'],
      test: ['node', 'verify.mjs'],
    },
    area,
    'Fix the failing total calculation without modifying tests.',
    new CodexEngine(execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()),
    new AbortController().signal,
    async () => {},
  );
  assert.notEqual(result.before.exit, 0);
  assert.equal(result.after.exit, 0);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].file, 'total.mjs');
  console.log(
    'Codex repaired the isolated fixture. Independent test exit ' +
      result.before.exit +
      ' → ' +
      result.after.exit +
      '.',
  );
} finally {
  rmSync(area, { recursive: true, force: true });
}
