import { setTimeout as wait } from 'node:timers/promises';
import { HelperExit, type Native, type View } from './native.ts';

export interface Transport extends Native {
  dead: boolean;
  closed: Promise<void>;
  terminate(): void;
}
// The only operation replayed after transport loss is the terminal read-back.
// Child loss during a desktop action retains the ordinary uncertainty path.
export class ManagedHelper implements Native {
  current: Transport;
  private collecting = false;
  constructor(
    privateFactory: (
      lost: (reason: string, details?: Record<string, unknown>) => void,
    ) => Transport,
    onInterrupt: (reason: string, details?: Record<string, unknown>) => void,
  ) {
    this.factory = privateFactory;
    this.interrupt = onInterrupt;
    this.current = this.start();
  }
  private factory: (lost: (reason: string, details?: Record<string, unknown>) => void) => Transport;
  private interrupt: (reason: string, details?: Record<string, unknown>) => void;
  private start(): Transport {
    const next = this.factory((reason, details) => {
      if (next !== this.current) return;
      if (reason === 'native helper lost' && this.collecting) return;
      this.interrupt(reason, details);
    });
    return next;
  }
  call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.collecting && ['act', 'admit', 'arm'].includes(method))
      return Promise.reject(Error('terminal evidence is read-only'));
    return this.current.call<T>(method, params);
  }
  async finish(
    arm: Record<string, unknown>,
    app: string,
    signal: AbortSignal,
    notify: (reason: string) => void,
  ) {
    if (this.collecting) throw Error('terminal capture already in progress');
    this.collecting = true;
    const start = performance.now();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          signal.throwIfAborted();
          const view = await this.current.call<View>('finalEvidence', { app });
          if (!view.image || view.app !== app) throw Error('missing bound final screenshot');
          signal.throwIfAborted();
          const recording = await this.current.call('disarm');
          signal.throwIfAborted();
          return { view, recording };
        } catch (e) {
          signal.throwIfAborted();
          if (attempt !== 0 || !(e instanceof HelperExit)) throw e;
          notify(e.message);
          this.current.terminate();
          await this.current.closed;
          signal.throwIfAborted();
          this.current = this.start();
          const end = performance.now() + 2500;
          for (;;) {
            signal.throwIfAborted();
            const health = await this.current.call<Record<string, unknown>>('health');
            if (typeof health.desktopBlocker === 'string') throw Error(health.desktopBlocker);
            if (
              health.protocol !== 2 ||
              !health.gui ||
              !health.accessibility ||
              !health.screen ||
              health.secureInput
            )
              throw Error('GUI unavailable for evidence recovery');
            if (health.input) break;
            if (performance.now() >= end)
              throw Error('input monitoring unavailable for evidence recovery');
            await wait(50, undefined, { signal });
          }
          signal.throwIfAborted();
          await this.current.call('arm', {
            ...arm,
            evidenceOnly: true,
            quietForMs: Math.ceil(performance.now() - start),
          });
        }
      }
    } finally {
      this.collecting = false;
    }
  }
}
