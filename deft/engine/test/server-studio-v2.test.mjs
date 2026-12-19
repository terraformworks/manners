import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { serve } from '../server.mjs';

const EXPECTED_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'";

function rawRequest({ port, method = 'GET', path, host }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: { host: host ?? `127.0.0.1:${port}`, connection: 'close' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('server serves Studio v2 and legacy allowlisted routes with strict security headers', async (t) => {
  const srv = await serve(0);
  t.after(() => srv.close());

  const parsed = new URL(srv.url);
  assert.equal(parsed.hostname, '127.0.0.1');
  const port = Number(parsed.port);

  const expected = [
    ['/studio-v2.html', 'text/html; charset=utf-8'],
    ['/studio-v2.mjs', 'text/javascript; charset=utf-8'],
    ['/guide.mjs', 'text/javascript; charset=utf-8'],
    ['/multi-intent.mjs', 'text/javascript; charset=utf-8'],
    ['/index.html', 'text/html; charset=utf-8'],
    ['/catalog.html', 'text/html; charset=utf-8'],
    ['/catalog.html?seed=42', 'text/html; charset=utf-8'],
    ['/layout.mjs', 'text/javascript; charset=utf-8'],
  ];

  for (const [path, contentType] of expected) {
    const res = await rawRequest({ port, path });
    assert.equal(res.status, 200, `Expected 200 for ${path}`);
    assert.equal(res.headers['content-type'], contentType, `Bad Content-Type for ${path}`);
    assert.equal(res.headers['content-security-policy'], EXPECTED_CSP, `Bad CSP for ${path}`);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', `Missing nosniff for ${path}`);
    assert.equal(res.headers['cache-control'], 'no-store', `Missing no-store for ${path}`);
    assert.ok(res.body.length > 0, `Empty body for ${path}`);
  }
});

test('server rejects path traversal, non-allowlisted files, spoofed Host, and non-GET methods with 404', async (t) => {
  const srv = await serve(0);
  t.after(() => srv.close());
  const port = Number(new URL(srv.url).port);

  for (const badPath of [
    '/../router.mjs',
    '/%2e%2e/router.mjs',
    '/browser/studio-v2.html',
    '/exam.mjs',
    '/planner-bridge.mjs',
    '/server.mjs',
    '/package.json',
  ]) {
    const res = await rawRequest({ port, path: badPath });
    assert.equal(res.status, 404, `Expected 404 for ${badPath}`);
  }

  // Wrong Host header
  for (const badHost of ['evil.example', `localhost:${port}`, '127.0.0.1:1']) {
    const res = await rawRequest({ port, path: '/studio-v2.html', host: badHost });
    assert.equal(res.status, 404, `Expected 404 for Host: ${badHost}`);
  }

  // POST and PUT rejected
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await rawRequest({ port, method, path: '/studio-v2.html' });
    assert.equal(res.status, 404, `Expected 404 for ${method} /studio-v2.html`);
  }
});
