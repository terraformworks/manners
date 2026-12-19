import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ENGINE_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

const EXPECTED_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'";

const LEGACY_V1_BROWSER_FILES = Object.freeze([
  'index.html',
  'catalog.html',
  'studio.mjs',
]);

const STUDIO_V2_BROWSER_FILES = Object.freeze([
  'studio-v2.html',
  'studio-v2.mjs',
  'guide.mjs',
  'multi-intent.mjs',
]);

const LEGACY_CORE_MODULES = Object.freeze([
  ['lease.mjs', [['Lease', 'function'], ['LEASE_TTL_MS', 'number']]],
  ['policy.mjs', [['routeOperation', 'function']]],
  ['journal.mjs', [['Journal', 'function']]],
  ['trim.mjs', [['propose', 'function'], ['execute', 'function']]],
  ['recovery.mjs', [['reconcile', 'function']]],
  ['worklog.mjs', [['Worklog', 'function']]],
  ['layout.mjs', [['resolveControl', 'function']]],
]);

let importNonce = 0;

function rawHttp({ port, method = 'GET', path, host }) {
  return new Promise((resolveReq, rejectReq) => {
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
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.end();
  });
}

function isRegularFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

async function checkLegacyRoutesFiles(root) {
  const missingV1 = LEGACY_V1_BROWSER_FILES.filter((f) => !isRegularFile(join(root, 'browser', f)));
  const missingV2 = STUDIO_V2_BROWSER_FILES.filter((f) => !isRegularFile(join(root, 'browser', f)));
  const missing = [...missingV1, ...missingV2];
  if (missing.length > 0) {
    return {
      id: 'legacy-v1-routes',
      passed: false,
      detail: `Missing browser assets required for v1/v2 coexistence: ${missing.join(', ')}`,
    };
  }
  return {
    id: 'legacy-v1-routes',
    passed: true,
    detail: `All v1 (${LEGACY_V1_BROWSER_FILES.join(', ')}) and v2 (${STUDIO_V2_BROWSER_FILES.join(', ')}) assets present`,
  };
}

async function checkLegacyCoreModules(root) {
  const problems = [];
  for (const [file, requiredExports] of LEGACY_CORE_MODULES) {
    const fullPath = join(root, file);
    if (!isRegularFile(fullPath)) {
      problems.push(`${file} missing`);
      continue;
    }
    try {
      const url = `${pathToFileURL(fullPath).href}?rollback=${++importNonce}`;
      const mod = await import(url);
      for (const [exportName, expectedType] of requiredExports) {
        if (typeof mod[exportName] !== expectedType) {
          problems.push(`${file} missing ${expectedType} export '${exportName}'`);
        }
      }
    } catch (err) {
      problems.push(`${file} failed to import: ${err?.message || String(err)}`);
    }
  }
  if (problems.length > 0) {
    return {
      id: 'legacy-core-safety-modules',
      passed: false,
      detail: problems.join('; '),
    };
  }
  return {
    id: 'legacy-core-safety-modules',
    passed: true,
    detail: `All ${LEGACY_CORE_MODULES.length} legacy core safety modules imported with expected exports`,
  };
}

function checkZeroThirdPartyDeps(root) {
  const pkgPath = join(root, 'package.json');
  if (!isRegularFile(pkgPath)) {
    return { id: 'zero-third-party-deps', passed: false, detail: 'package.json missing' };
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.type !== 'module') {
      return { id: 'zero-third-party-deps', passed: false, detail: 'package.json must set "type": "module"' };
    }
    const deps = Object.keys(pkg.dependencies ?? {});
    const optDeps = Object.keys(pkg.optionalDependencies ?? {});
    if (deps.length > 0 || optDeps.length > 0) {
      return {
        id: 'zero-third-party-deps',
        passed: false,
        detail: `Third-party runtime dependencies found: ${[...deps, ...optDeps].join(', ')}`,
      };
    }
    return {
      id: 'zero-third-party-deps',
      passed: true,
      detail: 'Zero third-party runtime dependencies in package.json (Node built-ins only)',
    };
  } catch (err) {
    return {
      id: 'zero-third-party-deps',
      passed: false,
      detail: `Invalid package.json: ${err?.message || String(err)}`,
    };
  }
}

async function checkServerIsolation(root) {
  const serverPath = join(root, 'server.mjs');
  if (!isRegularFile(serverPath)) {
    return { id: 'server-isolation-and-routes', passed: false, detail: 'server.mjs missing' };
  }
  let srv;
  try {
    const mod = await import(`${pathToFileURL(serverPath).href}?rollback=${++importNonce}`);
    if (typeof mod.serve !== 'function') {
      return { id: 'server-isolation-and-routes', passed: false, detail: 'server.mjs does not export serve()' };
    }
    srv = await mod.serve(0);
    const parsed = new URL(srv.url);
    if (parsed.hostname !== '127.0.0.1') {
      return {
        id: 'server-isolation-and-routes',
        passed: false,
        detail: `server bound to non-loopback host: ${parsed.hostname}`,
      };
    }
    const port = Number(parsed.port);
    const issues = [];

    const okRoutes = [
      ['/', 'text/html; charset=utf-8'],
      ['/index.html', 'text/html; charset=utf-8'],
      ['/catalog.html', 'text/html; charset=utf-8'],
      ['/studio.mjs', 'text/javascript; charset=utf-8'],
      ['/studio-v2.html', 'text/html; charset=utf-8'],
      ['/studio-v2.mjs', 'text/javascript; charset=utf-8'],
      ['/guide.mjs', 'text/javascript; charset=utf-8'],
      ['/multi-intent.mjs', 'text/javascript; charset=utf-8'],
      ['/layout.mjs', 'text/javascript; charset=utf-8'],
    ];
    for (const [path, ct] of okRoutes) {
      const res = await rawHttp({ port, path });
      if (res.status !== 200) issues.push(`GET ${path} returned ${res.status}`);
      if (res.headers['content-type'] !== ct) issues.push(`GET ${path} bad content-type ${res.headers['content-type']}`);
      if (res.headers['content-security-policy'] !== EXPECTED_CSP) issues.push(`GET ${path} unexpected CSP`);
      if (res.headers['x-content-type-options'] !== 'nosniff') issues.push(`GET ${path} missing nosniff`);
      if (res.headers['cache-control'] !== 'no-store') issues.push(`GET ${path} missing no-store`);
    }

    const denyRequests = [
      { path: '/../router.mjs' },
      { path: '/%2e%2e/router.mjs' },
      { path: '/exam.mjs' },
      { path: '/planner-bridge.mjs' },
      { path: '/studio-v2.html', host: 'evil.example' },
      { method: 'POST', path: '/studio-v2.html' },
    ];
    for (const reqSpec of denyRequests) {
      const res = await rawHttp({ port, ...reqSpec });
      if (res.status !== 404) {
        issues.push(`${reqSpec.method ?? 'GET'} ${reqSpec.path} (host=${reqSpec.host ?? 'loopback'}) returned ${res.status}, expected 404`);
      }
    }

    if (issues.length > 0) {
      return { id: 'server-isolation-and-routes', passed: false, detail: issues.join('; ') };
    }
    return {
      id: 'server-isolation-and-routes',
      passed: true,
      detail: 'Live serve(0) verified loopback binding, strict CSP/headers, v1+v2 200 routes, and 404 isolation',
    };
  } catch (err) {
    return {
      id: 'server-isolation-and-routes',
      passed: false,
      detail: `Server check failed: ${err?.message || String(err)}`,
    };
  } finally {
    if (srv && typeof srv.close === 'function') {
      srv.close();
    }
  }
}

/**
 * Runs the non-destructive rollback readiness audit (migration.md gate).
 *
 * @param {{ engineDir?: string }} [options]
 * @returns {Promise<{ passed: boolean, engineDir: string, checks: Array<{ id: string, passed: boolean, detail: string }>, failures: string[] }>}
 */
export async function runRollbackCheck({ engineDir = DEFAULT_ENGINE_DIR } = {}) {
  const root = resolve(String(engineDir));
  const checks = [
    await checkLegacyRoutesFiles(root),
    await checkLegacyCoreModules(root),
    checkZeroThirdPartyDeps(root),
    await checkServerIsolation(root),
  ];
  const failures = checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`);
  return {
    passed: failures.length === 0,
    engineDir: root,
    checks,
    failures,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dirArg = process.argv.slice(2).find((a) => a.startsWith('--dir='));
  const engineDir = dirArg ? dirArg.slice('--dir='.length) : DEFAULT_ENGINE_DIR;
  const report = await runRollbackCheck({ engineDir });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) {
    process.exitCode = 1;
  }
}
