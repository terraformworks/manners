import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { profileSchema, configSchema } from '../src/settings.ts';
import { Journal, digest } from '../src/journal.ts';
import { openPass, type Pass } from '../src/vision.ts';
import { handler } from '../src/api.ts';
import type { Runner } from '../src/runner.ts';
const make = () => {
  const k = generateKeyPairSync('ed25519');
  return {
    public: k.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    sign: (v: string) => sign(null, Buffer.from(v), k.privateKey).toString('base64'),
  };
};
test('signed access, task-local authorization, off-machine proof and spent exit signature', async () => {
  const access = make(),
    exit = make(),
    proof = make(),
    p = profileSchema.parse({});
  const keys = {
    token: 'vision-transport',
    access: access.public,
    exit: exit.public,
    proof: proof.public,
  };
  let now = 10;
  const pass: Pass = {
    v: 1,
    machine: 'mini',
    origin: 'owner-turn',
    turn: 'fixture',
    key: 'k',
    requestHash: digest('inspect'),
    profile: 'default',
    profileHash: digest(JSON.stringify(p)),
    until: 1000,
    allow: ['inspect'],
    apps: ['com.apple.finder'],
    proofRequired: ['inspect'],
  };
  const text = JSON.stringify(pass),
    authorization = {
      ticket: Buffer.from(text).toString('base64url'),
      signature: access.sign(text),
    };
  for (const [request, machine] of [
    ['modified', 'mini'],
    ['inspect', 'air'],
  ]) {
    assert.throws(() =>
      openPass(
        authorization.ticket,
        authorization.signature,
        keys,
        request,
        'default',
        p,
        'k',
        machine,
        now,
      ),
    );
  }
  const store = new Journal(':memory:', 'mini', () => now);
  const config = configSchema.parse({
    machine: 'mini',
    port: 7000,
    listen: '127.0.0.1',
    helper: 'fixture',
    codex: process.execPath,
  });
  const server = createServer(
    handler({
      config,
      store,
      runner: {} as Runner,
      owner: () => '',
      health: async () => ({}),
      token: 'owner-transport',
      vision: keys,
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const post = (path: string, input: unknown, token = keys.token) =>
    fetch(url + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify(input),
    });
  try {
    const own = store.enqueue('owner-only', 'personal', 'default');
    assert.equal(
      (
        await fetch(url + '/v1/tasks/' + own.id, {
          headers: { authorization: 'Bearer ' + keys.token },
        })
      ).status,
      404,
    );
    store.set(own.id, 'stopped', 'fixture');
    assert.equal((await post('/v1/tasks', { key: 'k', request: 'inspect' })).status, 409);
    const r = await post('/v1/tasks', { key: 'k', request: 'inspect', authorization });
    assert.equal(r.status, 202);
    const { id } = (await r.json()) as { id: string };
    store.claim();
    assert.throws(() => store.intent(id, 'arbitrary', 'data', false), /forbids/);
    const challenge = JSON.stringify(store.intent(id, 'inspect', 'fixture', true)),
      path = '/v1/tasks/' + id + '/approve';
    assert.equal((await post(path, { signature: exit.sign(challenge) })).status, 403);
    assert.equal(
      (await post(path, { signature: exit.sign(challenge), ownerProof: proof.sign('other') }))
        .status,
      403,
    );
    const correct = { signature: exit.sign(challenge), ownerProof: proof.sign(challenge) };
    assert.equal((await post(path, correct)).status, 200);
    assert.notEqual((await post(path, correct)).status, 200);
    now = 2000;
    assert.throws(() => store.requireRunning(id), /expired/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
  }
});
