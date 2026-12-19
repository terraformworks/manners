#!/usr/bin/env node
// Run from the controller with a private manifest of expected results collected independently.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const path = process.argv[2];
if (!path) throw Error('usage: node pilot.mjs PRIVATE-MANIFEST.json');
const cases = JSON.parse(readFileSync(path, 'utf8'));
if (!Array.isArray(cases) || !cases.length) throw Error('empty pilot manifest');
const dir = join(
  homedir(),
  'Library',
  'Application Support',
  'Terraform Works',
  'Computer Use',
  'pilot',
);
mkdirSync(dir, { mode: 0o700, recursive: true });
const file = join(dir, randomUUID() + '.jsonl');
const record = (v) =>
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...v }) + '\n', {
    mode: 0o600,
  });
const cli = fileURLToPath(new URL('./src/cli.ts', import.meta.url));
let failures = 0;
for (const c of cases) {
  if (!['mini', 'air'].includes(c.on) || typeof c.request !== 'string' || !c.name)
    throw Error('invalid case');
  const cu = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args, '--on', c.on, '--json'], {
      encoding: 'utf8',
      timeout: 25000,
      maxBuffer: 8_000_000,
    });
    if (r.status !== 0) throw Error(r.stderr || 'worker unavailable');
    return args[0] === 'logs'
      ? r.stdout
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : JSON.parse(r.stdout);
  };
  const key = randomUUID();
  record({ case: c.name, on: c.on, key, stage: 'submitted' });
  let id;
  try {
    const submitted = cu(
      'run',
      c.request,
      '--key',
      key,
      ...(c.profile ? ['--profile', c.profile] : []),
    );
    id = submitted.id;
    let state,
      prior = '';
    const deadline = Date.now() + (c.timeoutMinutes ?? 20) * 60_000;
    do {
      state = cu('status', id);
      const progress = [state.state, state.reason, state.lastVerified?.seq].join('/');
      if (progress !== prior) {
        record({ case: c.name, id, stage: 'progress', progress });
        prior = progress;
      }
      const planned =
        ['paused', 'uncertain'].includes(state.state) &&
        c.plannedPauseReasons?.includes(state.reason);
      if (!planned && !['running', 'queued'].includes(state.state)) break;
      if (Date.now() > deadline) throw Error('pilot time budget exceeded');
      await sleep(2500);
    } while (true);
    const expectedState = c.expectedState ?? 'done';
    if (state.state !== expectedState)
      throw Error(
        'expected ' + expectedState + ', observed ' + state.state + ' (' + state.reason + ')',
      );
    const evidence = state.report.map((f) => JSON.parse(f.data));
    if (expectedState === 'done' && !c.expect?.length)
      throw Error('successful pilot requires independent expectations');
    for (const expected of c.expect ?? []) {
      const receipt = evidence.find((r) => r.action === expected.action);
      if (!receipt) throw Error('missing receipt for ' + expected.action);
      const value = expected.field.split('.').reduce((v, k) => v?.[k], receipt.result);
      if (JSON.stringify(value) !== JSON.stringify(expected.value))
        throw Error('evidence mismatch for ' + expected.action + '.' + expected.field);
    }
    const logs = cu('logs', id);
    const samples = logs
      .filter((e) => e.kind === 'input-interrupt' && Number.isFinite(e.data.latencyMs))
      .map((e) => e.data.latencyMs)
      .sort((a, b) => a - b);
    const milestones = new Set(
      logs
        .filter(
          (e) =>
            e.kind === 'verified' &&
            /^(recipe:|conductor\.list|note\.saveNote)/.test(e.data.action),
        )
        .map((e) => e.data.action),
    );
    const metrics = {
      milestones: milestones.size,
      planningSeconds: logs
        .filter((e) => e.kind === 'timing')
        .reduce((sum, e) => sum + e.data.planningMs / 1000, 0),
      samples: samples.length,
      p95Ms: samples[Math.ceil(samples.length * 0.95) - 1] ?? null,
      maxMs: samples.at(-1) ?? null,
    };
    record({ case: c.name, on: c.on, id, stage: 'metrics', metrics });
    if (
      metrics.milestones < (c.minMilestones ?? 0) ||
      metrics.samples < (c.minInputSamples ?? 0) ||
      (c.maxP95Ms !== undefined && (metrics.p95Ms === null || metrics.p95Ms > c.maxP95Ms))
    )
      throw Error('physical pilot metric missed');
    record({ case: c.name, on: c.on, id, stage: 'passed', state });
    console.log(c.on + ' ' + c.name + ' passed');
  } catch (e) {
    failures++;
    record({ case: c.name, on: c.on, id, stage: 'failed', reason: e.message });
    console.error(c.on + ' ' + c.name + ' failed: ' + e.message);
    if (id) {
      try {
        cu('stop', id);
      } catch {
        record({ case: c.name, id, stage: 'stop unconfirmed' });
      }
    }
  }
}
console.log('Private attempt ledger: ' + file);
process.exitCode = failures ? 1 : 0;
