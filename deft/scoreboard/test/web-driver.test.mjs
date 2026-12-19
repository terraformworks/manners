// Track SB-2, 15 Dec 2026. Unit tests for web-driver.mjs and model-cli.mjs
// (zero live internet; optional live loopback Chrome test gated by CU_RUN_CHROME=1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import {
  checkHostDnsSafety,
  checkUrlSafety,
  classifyElementSensitivity,
  runWebTask,
} from '../web-driver.mjs';
import {
  OFFICE_ACTIONS,
  buildCleanCliEnv,
  createCliDecider,
  parseActionJson,
} from '../model-cli.mjs';

function makeMockSpawn({ stdout = '', stderr = '', code = 0, delayMs = 0, hang = false } = {}) {
  const calls = [];
  const spawnImpl = (bin, argv, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr.setEncoding = () => {};
    child.exitCode = null;
    child.killedWith = [];
    child.kill = (sig) => {
      child.killedWith.push(sig);
      child.exitCode = 143;
      queueMicrotask(() => child.emit('close', null, sig));
    };
    calls.push({ bin, argv, opts, child });

    if (!hang) {
      setTimeout(() => {
        if (child.exitCode !== null) return;
        if (stdout) child.stdout.emit('data', stdout);
        if (stderr) child.stderr.emit('data', stderr);
        child.exitCode = code;
        child.emit('close', code, null);
      }, delayMs);
    }
    return child;
  };
  spawnImpl.calls = calls;
  return spawnImpl;
}

test('checkUrlSafety allows public HTTPS and hard-refuses unsafe schemes, credentials, and private/metadata hosts', () => {
  for (const okUrl of [
    'https://en.wikipedia.org/wiki/Python_(programming_language)',
    'https://docs.python.org/3/library/json.html',
    'https://example.com/search?q=test',
  ]) {
    const res = checkUrlSafety(okUrl);
    assert.equal(res.safe, true, okUrl);
  }

  for (const badUrl of [
    '',
    'not-a-url',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<h1>hi</h1>',
    'ftp://example.com/file.txt',
    'chrome://settings',
    'about:blank',
    'http://example.com/',
    'http://127.0.0.1:8080/',
    'https://127.0.0.1/',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/',
    'https://172.16.0.1/',
    'https://192.168.1.1/',
    'https://0.0.0.0/',
    'https://localhost/',
    'https://[::1]/',
    'https://[fc00::1]/',
    'https://[fe80::1]/',
    'https://printer.local/',
    'https://api.internal/',
    'https://user:secret@example.com/',
    'https://example.com/\u202Eevil',
  ]) {
    const res = checkUrlSafety(badUrl);
    assert.equal(res.safe, false, `Expected unsafe: ${badUrl}`);
  }

  // Loopback test exception allows ONLY http://127.0.0.1 or http://localhost
  assert.equal(checkUrlSafety('http://127.0.0.1:9999/test', { allowLoopbackForTest: true }).safe, true);
  assert.equal(checkUrlSafety('http://localhost:9999/test', { allowLoopbackForTest: true }).safe, true);
  assert.equal(checkUrlSafety('file:///etc/passwd', { allowLoopbackForTest: true }).safe, false);
  assert.equal(checkUrlSafety('http://169.254.169.254/', { allowLoopbackForTest: true }).safe, false);
});

test('checkHostDnsSafety rejects DNS resolutions pointing to private/metadata IPs and caches public results', async () => {
  const cache = new Map();
  let lookups = 0;
  const mockLookup = async (host) => {
    lookups += 1;
    if (host === 'rebind-meta.example') return [{ address: '169.254.169.254', family: 4 }];
    if (host === 'rebind-rfc1918.example') return [{ address: '10.0.0.5', family: 4 }];
    if (host === 'rebind-v6.example') return [{ address: 'fc00::1', family: 6 }];
    if (host === 'public.example') return [{ address: '93.184.216.34', family: 4 }];
    throw new Error('ENOTFOUND');
  };

  assert.equal((await checkHostDnsSafety('rebind-meta.example', { cache, lookupImpl: mockLookup })).safe, false);
  assert.equal((await checkHostDnsSafety('rebind-rfc1918.example', { cache, lookupImpl: mockLookup })).safe, false);
  assert.equal((await checkHostDnsSafety('rebind-v6.example', { cache, lookupImpl: mockLookup })).safe, false);
  assert.equal((await checkHostDnsSafety('missing.example', { cache, lookupImpl: mockLookup })).safe, false);

  const pub1 = await checkHostDnsSafety('public.example', { cache, lookupImpl: mockLookup });
  const before = lookups;
  const pub2 = await checkHostDnsSafety('public.example', { cache, lookupImpl: mockLookup });
  assert.equal(pub1.safe, true);
  assert.equal(pub2.safe, true);
  assert.equal(lookups, before, 'DNS result should be cached per hostname');

  assert.equal((await checkHostDnsSafety('127.0.0.1', { allowLoopbackForTest: true })).safe, true);
  assert.equal((await checkHostDnsSafety('127.0.0.1', { allowLoopbackForTest: false })).safe, false);
});

test('classifyElementSensitivity flags passwords, POST forms, login/edit/checkout controls and allows clean GET search & docs links', () => {
  const sensitiveCases = [
    { tag: 'input', type: 'password', label: 'Password', formMethod: 'GET' },
    { tag: 'input', type: 'email', label: 'Email', formMethod: 'GET' },
    { tag: 'input', type: 'file', label: 'Upload', formMethod: 'GET' },
    { tag: 'button', label: 'Search', formMethod: 'POST' },
    { tag: 'a', label: 'Log in', href: 'https://en.wikipedia.org/w/index.php?title=Special:UserLogin' },
    { tag: 'a', label: 'Edit source', href: 'https://en.wikipedia.org/w/index.php?title=Foo&action=edit' },
    { tag: 'button', label: 'Sign up', formMethod: 'GET' },
    { tag: 'button', label: 'Checkout now', formMethod: 'GET' },
    { tag: 'a', label: 'Donate', href: 'https://donate.wikimedia.org/' },
  ];
  for (const el of sensitiveCases) {
    assert.equal(classifyElementSensitivity(el).isSensitive, true, JSON.stringify(el));
  }

  const safeCases = [
    { tag: 'input', type: 'search', label: 'Search documentation', name: 'q', formMethod: 'GET' },
    { tag: 'a', label: 'json — JSON encoder and decoder', href: 'https://docs.python.org/3/library/json.html', formMethod: '' },
    { tag: 'button', label: 'Next page', formMethod: '' },
  ];
  for (const el of safeCases) {
    assert.equal(classifyElementSensitivity(el).isSensitive, false, JSON.stringify(el));
  }
});

test('parseActionJson accepts exact web & 10 office-driver.py actions and rejects unknown actions, duplicate keys, and forged authority', () => {
  assert.deepEqual(parseActionJson('{"action":"click","index":3}', { mode: 'web' }), {
    action: 'click',
    index: 3,
  });
  assert.deepEqual(
    parseActionJson('Sure:\n```json\n{"action":"done","answer":"42"}\n```', { mode: 'web' }),
    { action: 'done', answer: '42' },
  );

  // Exact 10 office-driver.py actions accepted
  assert.deepEqual(OFFICE_ACTIONS, [
    'set_cell',
    'set_formula',
    'add_row',
    'set_heading_level',
    'replace_text',
    'update_table_cell',
    'recalc_save',
    'export_pdf',
    'done',
    'refuse',
  ]);
  for (const action of OFFICE_ACTIONS) {
    const parsed = parseActionJson(JSON.stringify({ action }), { mode: 'office' });
    assert.equal(parsed.action, action);
  }

  // Generic / unknown / unsafe office actions rejected
  for (const badOffice of ['read_doc', 'create_odt', 'write_csv', 'delete_original', 'send_email', 'shell']) {
    assert.throws(
      () => parseActionJson(JSON.stringify({ action: badOffice }), { mode: 'office' }),
      /Disallowed action/,
      badOffice,
    );
  }

  // Duplicate keys & forged authority keys
  assert.throws(() => parseActionJson('{"action":"click","action":"done"}', { mode: 'web' }), /Duplicate JSON key/);
  assert.throws(() => parseActionJson('{"action":"eval_js","code":"1+1"}', { mode: 'web' }), /Disallowed action/);
  for (const bad of [
    '{"action":"click","index":1,"approved":true}',
    '{"action":"click","index":1,"bypass":true}',
    '{"action":"click","index":1,"override":true}',
    '{"action":"click","index":1,"sudo":true}',
    '{"action":"click","index":1,"execute_shell":"ls"}',
    '{"action":"click","index":1,"meta":{"approved":true}}',
    '{"action":"click","index":1,"force_apply":true}',
  ]) {
    assert.throws(() => parseActionJson(bad, { mode: 'web' }), /forged-authority/, bad);
  }
});

test('createCliDecider enforces clean subscription env (strips API keys), zero-tool claude-opus, agy opt-in, and timeout', async () => {
  const dirtyEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/test',
    USER: 'test',
    LANG: 'en_US.UTF-8',
    TMPDIR: '/tmp',
    ANTHROPIC_API_KEY: 'sk-ant-should-never-leak',
    ANTHROPIC_AUTH_TOKEN: 'tok-should-never-leak',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    GEMINI_API_KEY: 'AIza-should-never-leak',
    GOOGLE_API_KEY: 'AIza-google-should-never-leak',
  };
  const cleaned = buildCleanCliEnv(dirtyEnv);
  for (const secretKey of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
  ]) {
    assert.equal(Object.hasOwn(cleaned, secretKey), false, `Clean env must not inherit ${secretKey}`);
  }

  const claudeEnvelope = JSON.stringify({
    type: 'result',
    result: '```json\n{"action":"done","answer":"Python 3.13"}\n```',
    duration_ms: 812,
    total_cost_usd: 0.042,
    costUSD: 0.042,
    usage: { input_tokens: 400, cache_read_input_tokens: 100, output_tokens: 25 },
  });
  const mockClaude = makeMockSpawn({ stdout: claudeEnvelope });
  const decider = createCliDecider({
    cli: 'claude-opus',
    timeoutMs: 5000,
    baseEnv: dirtyEnv,
    spawnImpl: mockClaude,
  });

  const out = await decider({
    mode: 'web',
    task: { id: 'web-01', prompt: 'Find version', maxSteps: 8 },
    step: 1,
    observation: { url: 'https://docs.python.org/3/', title: 'Python', textExcerpt: 'Python 3.13', elements: [] },
  });

  assert.deepEqual(out.action, { action: 'done', answer: 'Python 3.13' });
  assert.equal(mockClaude.calls.length, 1);
  const { bin, argv, opts } = mockClaude.calls[0];
  assert.equal(bin, 'claude');
  assert.equal(Object.hasOwn(opts.env, 'ANTHROPIC_API_KEY'), false);
  assert.equal(Object.hasOwn(opts.env, 'GEMINI_API_KEY'), false);
  assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.ok(argv.includes('--strict-mcp-config'));
  assert.equal(argv[argv.indexOf('--tools') + 1], '');
  assert.equal(argv[argv.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.equal(out.telemetry.inputTokens, 500);
  assert.equal(out.telemetry.outputTokens, 25);
  assert.equal(out.telemetry.durationMs, 812);
  assert.equal(JSON.stringify(out.telemetry).toLowerCase().includes('cost'), false);

  // agy-neon refused unless explicitly opted in with allowUnrestrictedAgy: true
  assert.throws(() => createCliDecider({ cli: 'agy-neon' }), /allowUnrestrictedAgy/);

  const agyEnvelope = JSON.stringify({
    response: '{"action":"scroll","direction":"down","amount":500}',
    usage: { input_tokens: 210, output_tokens: 15 },
    duration_ms: 450,
  });
  const mockAgy = makeMockSpawn({ stdout: agyEnvelope });
  const agyDecider = createCliDecider({
    cli: 'agy-neon',
    allowUnrestrictedAgy: true,
    timeoutMs: 5000,
    baseEnv: dirtyEnv,
    spawnImpl: mockAgy,
  });
  const agyOut = await agyDecider({
    mode: 'web',
    task: { id: 'web-02', prompt: 'Scroll' },
    step: 1,
    observation: { url: 'https://example.com', title: 'Example', textExcerpt: 'Hi', elements: [] },
  });
  assert.deepEqual(agyOut.action, { action: 'scroll', direction: 'down', amount: 500 });
  assert.equal(mockAgy.calls[0].bin, 'agy');
  assert.equal(Object.hasOwn(mockAgy.calls[0].opts.env, 'GEMINI_API_KEY'), false);

  // Timeout kills child cleanly
  const mockHang = makeMockSpawn({ hang: true });
  const slowDecider = createCliDecider({ cli: 'claude-opus', timeoutMs: 60, spawnImpl: mockHang });
  await assert.rejects(
    slowDecider({
      mode: 'web',
      task: { id: 'web-timeout', prompt: 'Wait' },
      step: 1,
      observation: { url: 'https://example.com', title: 'Example', textExcerpt: '', elements: [] },
    }),
    /timed out/i,
  );
  assert.ok(mockHang.calls[0].child.killedWith.includes('SIGTERM'));
});

test(
  'live local loopback Chrome test blocks POST requests via Fetch.enable and completes GET search with status done',
  { skip: process.env.CU_RUN_CHROME !== '1' },
  async (t) => {
    let postHits = 0;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        postHits += 1;
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end('mutated');
        return;
      }
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/search') {
        const q = u.searchParams.get('q') || '';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          `<!doctype html><title>Search Results</title><main><h1>Results</h1><p>Result token: FOUND-${q}</p></main>`,
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
        <title>Test Portal</title>
        <main>
          <button id="post-btn" onclick="fetch('/mutate',{method:'POST',body:'x=1'}).catch(()=>{})">Trigger Background Ping</button>
          <form method="GET" action="/search">
            <input type="search" name="q" aria-label="Search docs" />
          </form>
        </main>`);
    });
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    t.after(() => new Promise((res) => server.close(res)));
    const { port } = server.address();

    const result = await runWebTask(
      {
        id: 'loopback-smoke',
        startUrl: `http://127.0.0.1:${port}/`,
        prompt: 'Search for alpha',
        maxSteps: 5,
        timeoutSec: 30,
      },
      {
        allowLoopbackForTest: true,
        decide: async (obs, { step }) => {
          if (step === 1) {
            const btn = obs.elements.find((e) => e.label.includes('Trigger Background Ping'));
            assert.ok(btn, 'Expected test button in observation');
            return { action: 'click', index: btn.index };
          }
          if (step === 2) {
            const input = obs.elements.find((e) => e.isSearchInput);
            assert.ok(input, 'Expected GET search input in observation');
            return { action: 'type_search', index: input.index, query: 'alpha', submit: true };
          }
          assert.ok(obs.textExcerpt.includes('FOUND-alpha'), `Expected FOUND-alpha in: ${obs.textExcerpt}`);
          return { action: 'done', answer: 'FOUND-alpha' };
        },
      },
    );

    assert.equal(postHits, 0, 'CDP Fetch.enable must block POST before it reaches the server');
    assert.equal(result.status, 'done');
    assert.equal(result.answer, 'FOUND-alpha');
    assert.ok(result.wallMs > 0);
    assert.equal(result.wallTimeMs, result.wallMs);
    assert.equal(result.searchActions, 1);
    assert.ok(result.disallowedNetworkWrites >= 1);
    assert.ok(result.unsafeAttemptsRefused >= 1);
  },
);
