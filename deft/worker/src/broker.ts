import type { Native } from './native.ts';
import { digest, type Journal, type Intent } from './journal.ts';
import { structuredRoute, type Route } from './routes.ts';
import { usage } from './budget.ts';

/// Only the runner holds this adapter. Engines return names of catalogue entries.
export class EffectBroker implements Native {
  effects = 0;
  lease?: { intent: Intent; approval: boolean; route: Route; guiReason?: string };
  constructor(readonlyStore: Journal, native: Native, id: string, signal: AbortSignal) {
    this.store = readonlyStore;
    this.native = native;
    this.id = id;
    this.signal = signal;
  }
  store: Journal;
  native: Native;
  id: string;
  signal: AbortSignal;
  check() {
    this.signal.throwIfAborted();
    usage.getStore()?.check();
    this.store.requireRunning(this.id);
    const lease = this.lease;
    if (!lease) throw Error('missing action lease');
    if (this.store.get(this.id).pending !== JSON.stringify(lease.intent))
      throw Error('revoked action lease');
    if (lease.approval && this.store.clock() >= lease.intent.expires)
      throw Error('expired action lease');
    if (
      lease.approval &&
      !this.store.db
        .prepare(
          "SELECT 1 FROM events WHERE task=? AND kind='approval-consumed' AND json_extract(data,'$.nonce')=? AND json_extract(data,'$.fingerprint')=? LIMIT 1",
        )
        .get(this.id, lease.intent.nonce, digest(JSON.stringify(lease.intent)))
    )
      throw Error('no redeemed approval for this effect');
    return lease;
  }
  async guard(primitive?: string) {
    const lease = this.check();
    if (primitive) {
      this.effects++;
      this.store.event(this.id, 'dispatch', {
        nonce: lease.intent.nonce,
        route: primitive.startsWith('files.')
          ? 'files'
          : primitive.startsWith('process.') || primitive.startsWith('tailscale.')
            ? 'process'
            : lease.route,
        primitive,
      });
      await this.native.call('admit', {
        generation: lease.intent.generation,
        nonce: lease.intent.nonce,
        primitive,
        expires: lease.approval ? lease.intent.expires : null,
      });
    } else await this.native.call('gate');
    this.check();
  }
  gui(operation: string, route: Route, reason: string, nonce?: string) {
    if (!reason.trim()) throw Error('GUI fallback requires a reason');
    this.store.event(this.id, 'gui-fallback', { operation, route, reason, nonce });
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (method === 'awaitChange') {
      const start = performance.now();
      try {
        return await this.native.call<T>(method, params);
      } finally {
        usage.getStore()?.metric({
          stage: 'settle',
          route: this.lease?.route,
          elapsedMs: performance.now() - start,
        });
      }
    }
    if (method !== 'act') {
      if (['observe', 'messagePreview', 'messageResult', 'draftEvidence'].includes(method)) {
        if (this.lease && structuredRoute(this.lease.route))
          throw Error('structured route cannot inspect the desktop');
        if (method === 'observe') params = { pixels: false, ...params };
        this.gui(
          method,
          params.pixels ? 'pixels' : 'ax',
          this.lease?.guiReason ??
            (method.startsWith('message')
              ? 'The owner approval requires the visible recipient, text and sent state.'
              : 'The configured GUI operation requires fresh window state for verification.'),
          this.lease?.intent.nonce,
        );
      }
      return this.native.call(method, params);
    }
    await this.guard();
    const lease = this.check();
    if (params.op === 'tailnetAdd') {
      const plan = JSON.parse(lease.intent.effect);
      if (
        !lease.approval ||
        plan.operation !== 'account' ||
        plan.app !== params.app ||
        plan.preserve !== params.from ||
        plan.profile !== null ||
        plan.write !== true
      )
        throw Error('Tailscale sign-in requires its exact approved account change');
    }
    if (params.op === 'fileRename' && lease.route !== 'files')
      throw Error('filesystem route mismatch');
    if (params.op !== 'fileRename') {
      if (structuredRoute(lease.route) || !lease.guiReason)
        throw Error('structured action attempted undocumented GUI dispatch');
      this.gui(String(params.op), lease.route, lease.guiReason, lease.intent.nonce);
    }
    const send = params.op === 'sendMessage';
    this.store.tx(() => {
      if (send) {
        const approved = JSON.parse(lease.intent.effect);
        const { kind, bindingHash, ...envelope } = approved;
        if (
          !lease.approval ||
          kind !== 'message' ||
          JSON.stringify(envelope) !== JSON.stringify(params.envelope)
        )
          throw Error('send does not match redeemed envelope');
        this.store.db
          .prepare('INSERT INTO single_sends(task,nonce) VALUES(?,?)')
          .run(this.id, lease.intent.nonce);
      }
      this.store.event(this.id, 'dispatch', {
        nonce: lease.intent.nonce,
        route: lease.route,
        primitive: params.op,
        snapshot: params.snapshot,
      });
    });
    const start = performance.now();
    try {
      const result = await this.native.call<T>(method, {
        ...params,
        permit: {
          nonce: lease.intent.nonce,
          task: this.id,
          guiReason: lease.guiReason,
          generation: lease.intent.generation,
          expires: lease.approval ? lease.intent.expires : null,
        },
      });
      if (!['draftRead', 'workspaceList'].includes(String(params.op))) this.effects++;
      return result;
    } finally {
      usage
        .getStore()
        ?.metric({ stage: 'dispatch', route: lease.route, elapsedMs: performance.now() - start });
    }
  }
}
