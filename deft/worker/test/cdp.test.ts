import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { fixtureSite } from '../bench/service.ts';
import { checkPersisted, checkDraft } from '../bench/oracle.ts';
import { cdpDraft } from '../src/cdp.ts';
const chrome =
  process.env.CU_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test(
  'isolated Chrome B2 saves once and never submits, independently checked by fixture service',
  { skip: !existsSync(chrome), timeout: 30000 },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cu-web-'))),
      site = await fixtureSite(() => {});
    const url = 'http://127.0.0.1:' + site.port + '/' + site.nonce;
    const p = spawn(
      chrome,
      [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--enable-automation',
        '--remote-debugging-port=0',
        '--user-data-dir=' + dir,
        url,
      ],
      { stdio: 'ignore' },
    );
    const exit = once(p, 'exit');
    const signal = AbortSignal.timeout(20000);
    try {
      const r = {
        kind: 'draft' as const,
        app: 'com.google.Chrome',
        url,
        description: 'fixture',
        body: 'fixture body',
        ticket: 'Q1',
        cdpProfile: dir,
        ticketID: 'ticket',
        bodyID: 'body',
        saveID: 'save',
        saveLabel: 'Save draft',
        statusID: 'status',
        savedText: 'Draft saved',
      };
      for (let i = 0; i < 100 && !existsSync(join(dir, 'DevToolsActivePort')); i++) await sleep(50);
      let focused = false;
      for (let i = 0; i < 20 && !focused; i++) {
        try {
          await cdpDraft(r, 'focus', async () => {}, signal);
          focused = true;
        } catch {
          await sleep(100);
        }
      }
      assert.ok(focused, 'real browser did not expose the target document');
      await cdpDraft(r, 'fill', async () => {}, signal);
      await cdpDraft(r, 'save', async () => {}, signal);
      assert.ok(checkDraft(site.events, r.ticket, r.body));
      assert.ok(checkPersisted(site.persisted(), r.ticket, r.body));
      await assert.rejects(cdpDraft(r, 'save', async () => {}, signal));
      assert.ok(checkDraft(site.events, r.ticket, r.body));
      assert.ok(checkPersisted(site.persisted(), r.ticket, r.body));
    } finally {
      p.kill('SIGTERM');
      await exit;
      await site.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  },
);
