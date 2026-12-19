import test from 'node:test';
import assert from 'node:assert/strict';
import { Journal } from '../src/journal.ts';
import { Meter, distribution } from '../src/budget.ts';
import { chooseRoute } from '../src/routes.ts';
test('L3 reservations survive resume and reject a 41st hosted turn or a 321st step', () => {
  let now = 0;
  const store = new Journal(':memory:', 'mini', () => now),
    id = store.enqueue('L3', 'rehearsal', 'default').id;
  const limits = { minutes: 130, steps: 320, hosted: 40 };
  const first = new Meter(store, id, limits);
  for (let i = 0; i < 40; i++) first.reserve('hosted', { model: 'fixture' });
  const resumed = new Meter(store, id, { minutes: 300, steps: 1000, hosted: 500 });
  assert.throws(() => resumed.reserve('hosted', {}), /allowance/);
  for (let i = 0; i < 320; i++) resumed.reserve('step', {});
  assert.throws(() => resumed.reserve('step', {}), /allowance/);
  now = 130 * 60_000;
  assert.throws(() => resumed.check(), /elapsed/);
  store.db.close();
});
test('route order respects the requested profile and percentile counts include failed samples', () => {
  assert.equal(
    chooseRoute(
      [
        { route: 'cdp', available: true, surface: 'test-profile' },
        { route: 'applescript', available: true, surface: 'signed-safari' },
      ],
      'signed-safari',
    )?.route,
    'applescript',
  );
  assert.equal(
    chooseRoute(
      [
        { route: 'pixels', available: true, surface: 'finder' },
        { route: 'ax', available: true, surface: 'finder' },
      ],
      'finder',
    )?.route,
    'ax',
  );
  assert.deepEqual(distribution([8, 1, 40, 3]), { median: 5.5, p95: 40, n: 4 });
});

test('a running state without a redeemed signature admits no protected effect', async () => {
  const { EffectBroker } = await import('../src/broker.ts');
  const store = new Journal(':memory:', 'mini');
  const id = store.enqueue('test', 'fixture', 'default').id;
  store.claim();
  const intent = store.intent(id, 'send', 'exact', true, 1);
  store.set(id, 'running', 'simulated bad transition', JSON.stringify(intent));
  let calls = 0;
  const broker = new EffectBroker(
    store,
    {
      call: async <T>() => {
        calls++;
        return {} as T;
      },
    },
    id,
    new AbortController().signal,
  );
  broker.lease = { intent, route: 'ax', approval: true };
  await assert.rejects(broker.call('act', { op: 'press' }), /no redeemed approval/);
  assert.equal(calls, 0);
  store.db.close();
});

test('an authorized structured operation cannot silently switch to a GUI action or screen read', async () => {
  const { EffectBroker } = await import('../src/broker.ts');
  const store = new Journal(':memory:', 'mini');
  try {
    const id = store.enqueue('route', 'fixture', 'default').id;
    store.claim();
    const intent = store.intent(id, 'inventory', 'read', false, 1);
    const called: string[] = [];
    const broker = new EffectBroker(
      store,
      {
        call: async <T>(m: string) => {
          called.push(m);
          return {} as T;
        },
      },
      id,
      new AbortController().signal,
    );
    broker.lease = { intent, route: 'process', approval: false };
    await assert.rejects(broker.call('act', { op: 'open' }), /undocumented GUI/);
    await assert.rejects(broker.call('observe'), /cannot inspect/);
    assert.deepEqual(called, ['gate']);
    assert.deepEqual(store.recent(id, 'dispatch'), []);
  } finally {
    store.db.close();
  }
});
