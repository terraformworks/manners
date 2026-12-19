import test from 'node:test';
import assert from 'node:assert/strict';
import { ManagedHelper, type Transport } from '../src/evidence.ts';
import { Helper, HelperExit } from '../src/native.ts';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const outcome of ['twice', 'human', 'privacy']) {
  test('final evidence recovery stops on ' + outcome, async () => {
    let spawns = 0,
      reads = 0;
    const abort = new AbortController(),
      losses: string[] = [];
    const helper = new ManagedHelper(
      (lost) => {
        const attempt = ++spawns;
        const process: Transport = {
          dead: false,
          closed: Promise.resolve(),
          terminate() {
            this.dead = true;
          },
          async call<T>(method: string): Promise<T> {
            if (method === 'health')
              return {
                protocol: 2,
                gui: true,
                accessibility: true,
                screen: true,
                input: true,
              } as T;
            if (method === 'arm' && outcome === 'human')
              throw Error('human input during evidence recovery');
            if (method === 'finalEvidence') {
              reads++;
              if (outcome === 'privacy') throw Error('password handoff');
              this.dead = true;
              lost('native helper lost');
              throw new HelperExit('native helper lost');
            }
            assert.equal(attempt, 2);
            assert.notEqual(method, 'act');
            return {} as T;
          },
        };
        return process;
      },
      (reason) => losses.push(reason),
    );
    await assert.rejects(helper.finish({}, 'fixture', abort.signal, () => {}));
    assert.equal(spawns, outcome === 'privacy' ? 1 : 2);
    assert.equal(reads, outcome === 'twice' ? 2 : 1);
    assert.deepEqual(losses, []);
  });
}

test(
  'an unresponsive evidence helper times out and a fresh process only reads back the result',
  { timeout: 10000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cu-hung-evidence-'));
    const executable = join(dir, 'helper');
    const log = join(dir, 'calls');
    writeFileSync(
      executable,
      '#!' +
        process.execPath +
        '\n' +
        [
          "const fs = require('node:fs');",
          "const log = require('node:path').join(__dirname, 'calls');",
          'const first = !fs.existsSync(log);',
          "require('node:readline').createInterface({input: process.stdin}).on('line', line => {",
          '  const q = JSON.parse(line);',
          "  fs.appendFileSync(log, JSON.stringify({pid:process.pid, method:q.method, evidenceOnly:q.params.evidenceOnly}) + '\\n');",
          "  if (first && q.method === 'finalEvidence') return;",
          '  let result = {};',
          "  if (q.method === 'health') result = {protocol:2, gui:true, input:true, screen:true, accessibility:true};",
          "  if (q.method === 'finalEvidence') result = {app:q.params.app, image:'fixture.png'};",
          "  console.log(JSON.stringify({jsonrpc:'2.0', id:q.id, result}));",
          '});',
        ].join('\n'),
      { mode: 0o700 },
    );
    const helper = new ManagedHelper(
      (lost) => new Helper(executable, lost, 1500),
      () => {},
    );
    const retries: string[] = [];
    try {
      const result = await helper.finish({}, 'fixture', new AbortController().signal, (reason) =>
        retries.push(reason),
      );
      assert.equal(result.view.image, 'fixture.png');
      assert.deepEqual(retries, ['native helper timed out: finalEvidence']);
      const calls = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        calls.map((call) => call.method),
        ['finalEvidence', 'health', 'arm', 'finalEvidence', 'disarm'],
      );
      assert.notEqual(calls[0].pid, calls[1].pid);
      assert.ok(calls.slice(1).every((call) => call.pid === calls[1].pid));
      assert.equal(calls[2].evidenceOnly, true);
    } finally {
      helper.current.terminate();
      await helper.current.closed;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
