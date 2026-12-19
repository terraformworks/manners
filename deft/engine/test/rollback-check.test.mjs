import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRollbackCheck } from '../replay/rollback-check.mjs';

const REAL_ENGINE_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

const CORE_FILES = [
  'package.json',
  'server.mjs',
  'lease.mjs',
  'policy.mjs',
  'journal.mjs',
  'trim.mjs',
  'recovery.mjs',
  'worklog.mjs',
  'layout.mjs',
];

function createFixtureEngine(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-rollback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of CORE_FILES) {
    cpSync(join(REAL_ENGINE_DIR, file), join(dir, file));
  }
  cpSync(join(REAL_ENGINE_DIR, 'browser'), join(dir, 'browser'), { recursive: true });
  return dir;
}

test('runRollbackCheck passes on the real engine directory', async () => {
  const report = await runRollbackCheck();
  assert.equal(report.passed, true, `Expected rollback check pass, failures: ${JSON.stringify(report.failures)}`);
  assert.deepEqual(report.failures, []);
  assert.equal(report.checks.length, 4);
  assert.ok(report.checks.every((c) => c.passed === true));
});

test('runRollbackCheck fails closed when a legacy core safety module is missing or broken', async (t) => {
  const missingDir = createFixtureEngine(t);
  unlinkSync(join(missingDir, 'lease.mjs'));
  const missingReport = await runRollbackCheck({ engineDir: missingDir });
  assert.equal(missingReport.passed, false);
  const modCheck = missingReport.checks.find((c) => c.id === 'legacy-core-safety-modules');
  assert.equal(modCheck?.passed, false);
  assert.match(modCheck?.detail || '', /lease\.mjs/);

  const brokenDir = createFixtureEngine(t);
  writeFileSync(join(brokenDir, 'policy.mjs'), 'export const notRouteOperation = 1;\n', 'utf8');
  const brokenReport = await runRollbackCheck({ engineDir: brokenDir });
  assert.equal(brokenReport.passed, false);
  const brokenCheck = brokenReport.checks.find((c) => c.id === 'legacy-core-safety-modules');
  assert.equal(brokenCheck?.passed, false);
  assert.match(brokenCheck?.detail || '', /policy\.mjs/);
});

test('runRollbackCheck fails closed when third-party dependencies are added to package.json', async (t) => {
  const dir = createFixtureEngine(t);
  const pkgPath = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dependencies = { 'fake-dep': '^1.0.0' };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');

  const report = await runRollbackCheck({ engineDir: dir });
  assert.equal(report.passed, false);
  const depCheck = report.checks.find((c) => c.id === 'zero-third-party-deps');
  assert.equal(depCheck?.passed, false);
  assert.match(depCheck?.detail || '', /fake-dep/);
});

test('runRollbackCheck fails closed when a legacy v1 asset is removed or server CSP weakens', async (t) => {
  const missingRouteDir = createFixtureEngine(t);
  unlinkSync(join(missingRouteDir, 'browser', 'studio.mjs'));
  const r1 = await runRollbackCheck({ engineDir: missingRouteDir });
  assert.equal(r1.passed, false);
  assert.equal(r1.checks.find((c) => c.id === 'legacy-v1-routes')?.passed, false);
  assert.equal(r1.checks.find((c) => c.id === 'server-isolation-and-routes')?.passed, false);

  const weakCspDir = createFixtureEngine(t);
  const srvPath = join(weakCspDir, 'server.mjs');
  const weakened = readFileSync(srvPath, 'utf8').replace("default-src 'none'", "default-src *");
  writeFileSync(srvPath, weakened, 'utf8');
  const r2 = await runRollbackCheck({ engineDir: weakCspDir });
  assert.equal(r2.passed, false);
  assert.equal(r2.checks.find((c) => c.id === 'server-isolation-and-routes')?.passed, false);
});
