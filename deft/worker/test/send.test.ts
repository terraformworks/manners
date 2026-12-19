import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Runner } from '../src/runner.ts';
import { Journal } from '../src/journal.ts';
import { configSchema } from '../src/settings.ts';
import type { Native, View } from '../src/native.ts';
import type { Envelope } from '../src/send.ts';

const person = 'fixture-member',
  body = 'First line\nSecond line 🔒  ';
for (const service of ['WhatsApp Desktop', 'Slack', 'Mail', 'Messages', 'webmail']) {
  test('single owner approval across the real broker for ' + service, async () => {
    await scenario(service, 'ok');
  });
}
for (const change of [
  'recipient',
  'text',
  'account',
  'app',
  'window',
  'instance',
  'origin',
  'multiple',
  'uncertain',
]) {
  test('message handoff on ' + change, async () => {
    await scenario('fixture', change);
  });
}
async function scenario(service: string, change: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-send-')),
    store = new Journal(':memory:', 'mini');
  const f = (id: string) => ({
    match: { role: 'AXStaticText', identifier: id },
    attribute: 'value',
  });
  const app = 'test.synthetic.chat',
    recipe = {
      kind: 'send',
      app,
      service,
      description: 'single synthetic recipient',
      account: f('from'),
      ownerAccount: 'fixture-owner',
      recipient: f('to'),
      individual: { role: 'AXStaticText', identifier: 'direct-person' },
      blocked: [{ role: 'AXGroup', identifier: 'group' }],
      editor: f('draft'),
      button: { role: 'AXButton', identifier: 'send' },
      outgoing: f('sent-by-me'),
    };
  const config = configSchema.parse({
    machine: 'mini',
    port: 7400,
    listen: '127.0.0.1',
    helper: 'fixture',
    codex: process.execPath,
    profiles: { client: { actions: { dispatch: recipe }, required: ['recipe:dispatch'] } },
  });
  let snapshot = 0,
    presses = 0,
    changed = false;
  const e: Envelope = {
    app,
    service,
    origin: '',
    account: recipe.ownerAccount,
    recipient: person,
    text: body,
    instance: 'pid-start',
    window: 1,
    count: 0,
  };
  const native: Native = {
    async call<T>(m: string, p: Record<string, unknown> = {}): Promise<T> {
      let out: unknown = {};
      if (m === 'hello') out = { protocol: 2 };
      if (m === 'observe')
        out = {
          app,
          snapshot: String(++snapshot),
          window: 1,
          identity: { generation: 1 },
          elements: [],
          displays: [],
        } satisfies View;
      if (m === 'act' && p.op === 'prepareMessage') out = { prepared: true };
      if (m === 'messagePreview') {
        if (change === 'multiple' && changed) throw Error('multiple recipients');
        out =
          changed && change in e
            ? { ...e, [change]: change === 'window' ? 2 : 'changed' }
            : { ...e };
      }
      if (m === 'act' && p.op === 'sendMessage') {
        assert.deepEqual(p.envelope, e);
        presses++;
        assert.equal(presses, 1);
      }
      if (m === 'messageResult') {
        if (change === 'uncertain') throw Error('no sent receipt');
        out = { sent: true };
      }
      return out as T;
    },
  };
  try {
    const r = new Runner(
      store,
      config,
      native,
      {
        choose: async () => {
          throw Error('send must not require a model turn');
        },
      },
      dir,
    );
    const id = store.enqueue(
      'once',
      JSON.stringify({ operation: 'send-one', app: service, recipient: person, text: body }),
      'client',
    ).id;
    const running = r.tick();
    for (let i = 0; i < 60 && store.get(id).state !== 'approval'; i++) await sleep(5);
    assert.equal(store.get(id).state, 'approval');
    assert.equal(presses, 0);
    const exact = store.get(id).pending!,
      challenge = JSON.parse(exact),
      effect = JSON.parse(challenge.effect);
    assert.equal(effect.service, service);
    assert.equal(effect.text, body);
    assert.equal(effect.recipient, person);
    assert.equal(challenge.machine, 'mini');
    const keys = generateKeyPairSync('ed25519'),
      sig = sign(null, Buffer.from(exact), keys.privateKey).toString('base64'),
      pub = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    changed = true;
    store.approve(id, sig, pub);
    assert.throws(() => store.approve(id, sig, pub));
    await running;
    assert.equal(presses, ['ok', 'uncertain'].includes(change) ? 1 : 0);
    assert.equal(store.get(id).state, change === 'ok' ? 'done' : 'uncertain');
    if (change === 'uncertain') {
      store.recover();
      await r.reconcile(id);
      assert.equal(store.get(id).state, 'uncertain');
      assert.throws(() => store.resume(id));
    }
  } finally {
    store.db.close();
    rmSync(dir, { force: true, recursive: true });
  }
}
