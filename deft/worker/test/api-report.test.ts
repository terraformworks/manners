import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiReport } from '../src/browser.ts';
import type { Recipe } from '../src/settings.ts';

const report: Extract<Recipe, { kind: 'report' }> = {
  kind: 'report',
  app: 'com.apple.Safari',
  index: 'https://reports.example.test/index',
  pathPrefix: '/reports',
  description: 'Verified report',
  api: { index: 'https://reports.example.test/api/index', credential: 'fixture' },
};
test('bound report API retrieves and independently verifies the file without opening a browser', async () => {
  const area = mkdtempSync(join(tmpdir(), 'cu-api-report-'));
  const calls: string[] = [],
    gates: string[] = [];
  const fetcher: typeof fetch = async (input, opts) => {
    calls.push(String(input));
    assert.equal(opts?.redirect, 'error');
    assert.equal(new Headers(opts?.headers).get('Authorization'), 'Bearer public-fixture');
    assert.equal(new URL(String(input)).origin, new URL(report.index).origin);
    return calls.length === 1
      ? Response.json([
          { url: 'https://reports.example.test/reports/report.txt', title: 'Report 2026-12-09' },
        ])
      : new Response('Report for 2026-12-09');
  };
  try {
    const result = await apiReport(
      report,
      area,
      new AbortController().signal,
      async (op) => {
        if (op) gates.push(op);
      },
      fetcher,
      () => 'public-fixture',
    );
    assert.equal(readFileSync(result.file, 'utf8'), 'Report for 2026-12-09');
    assert.equal(result.date, '2026-12-09');
    assert.equal(calls.length, 2);
    assert.deepEqual(gates, ['api.report-index', 'api.report-download', 'files.save-report']);
    assert.ok(!JSON.stringify(result).includes('public-fixture'));
  } finally {
    rmSync(area, { recursive: true, force: true });
  }
});
test('a refused or cross-origin report never falls back or forwards the credential', async () => {
  const area = mkdtempSync(join(tmpdir(), 'cu-api-refusal-'));
  try {
    for (const reply of [
      new Response('', { status: 403 }),
      Response.json([
        { url: 'https://other.example.test/reports/file.txt', title: 'Report 2026-12-09' },
      ]),
    ]) {
      let calls = 0;
      await assert.rejects(
        apiReport(
          report,
          area,
          new AbortController().signal,
          async () => {},
          async () => {
            calls++;
            return reply;
          },
          () => 'public-fixture',
        ),
      );
      assert.equal(calls, 1);
      assert.deepEqual(readdirSync(area), []);
    }
  } finally {
    rmSync(area, { recursive: true, force: true });
  }
});
