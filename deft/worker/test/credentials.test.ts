import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  Credentials,
  ensureWorkerToken,
  generateIdentity,
  workerIdentity,
  readPeer,
  savePeer,
  type SecretSource,
} from '../src/credentials.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cu-secret-source-'));
  const values = new Map<string, string>();
  const provider: SecretSource = {
    get: (name) => values.get(name),
    create: (name, value) => {
      if (!values.has(name)) values.set(name, value);
    },
  };
  return {
    root,
    values,
    provider,
    store: new Credentials(root, provider),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('worker and controller can swap providers without exporting private credentials', () => {
  const f = fixture();
  try {
    const token = ensureWorkerToken(f.store);
    assert.ok(ensureWorkerToken(f.store) === token);
    const tls = workerIdentity(f.store, generateIdentity);
    assert.ok(
      workerIdentity(f.store, () => {
        throw Error('unexpected rotation');
      }).key === tls.key,
    );
    const peer = {
      machine: 'air',
      host: '127.0.0.1',
      port: 1234,
      via: 'relay',
      ssh: 'worker',
      ca: tls.cert,
      token,
    };
    savePeer(f.store, 'air', peer);
    savePeer(f.store, 'air', { ...readPeer(f.store, 'air'), via: undefined });
    assert.ok(readPeer(f.store, 'air').token === token);
    assert.deepEqual(
      Object.keys(JSON.parse(readFileSync(join(f.root, 'air.connection.json'), 'utf8'))).sort(),
      ['ca', 'host', 'machine', 'port', 'ssh', 'tokenRef'],
    );
    for (const name of readdirSync(f.root)) {
      const contents = readFileSync(join(f.root, name), 'utf8');
      assert.ok(!contents.includes(token) && !contents.includes('PRIVATE KEY'));
    }
    const foreign = JSON.parse(readFileSync(join(f.root, 'air.connection.json'), 'utf8'));
    writeFileSync(
      join(f.root, 'air.connection.json'),
      JSON.stringify({ ...foreign, tokenRef: 'sign.key' }),
    );
    assert.throws(() => readPeer(f.store, 'air'), /Invalid paired/);
  } finally {
    f.close();
  }
});

test('route updates leave the legacy enrollment untouched and never copy its bearer', () => {
  const f = fixture();
  try {
    const marker = 'public compatibility fixture';
    const legacy = {
      machine: 'mini',
      host: 'localhost',
      port: 7412,
      ca: generateIdentity().cert,
      ssh: 'mini',
      token: marker,
    };
    const original = JSON.stringify(legacy);
    writeFileSync(join(f.root, 'mini.json'), original);
    const before = readPeer(f.store, 'mini');
    savePeer(f.store, 'mini', { ...before, via: 'relay' });
    assert.ok(readFileSync(join(f.root, 'mini.json'), 'utf8') === original);
    assert.ok(!readFileSync(join(f.root, 'mini.connection.json'), 'utf8').includes(marker));
    assert.equal(f.values.size, 0);
    assert.equal(readPeer(f.store, 'mini').via, 'relay');
  } finally {
    f.close();
  }
});

test('provider failure cannot create a file fallback or replace a credential', () => {
  const f = fixture();
  try {
    const locked = new Credentials(f.root, {
      get: () => {
        throw Error('locked');
      },
      create: () => assert.fail(),
    });
    assert.throws(() => ensureWorkerToken(locked), /locked/);
    assert.deepEqual(readdirSync(f.root), []);
    const winner = randomBytes(32).toString('hex');
    const concurrent = new Credentials(f.root, {
      get: (n) => f.values.get(n),
      create: (n) => {
        f.values.set(n, winner);
      },
    });
    assert.ok(ensureWorkerToken(concurrent) === winner);
  } finally {
    f.close();
  }
});
