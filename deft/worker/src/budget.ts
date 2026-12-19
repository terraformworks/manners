import { AsyncLocalStorage } from 'node:async_hooks';
import type { Journal } from './journal.ts';
export interface Limits {
  steps: number;
  hosted: number;
  minutes: number;
}
export const usage = new AsyncLocalStorage<Meter>();
export class Meter {
  store: Journal;
  task: string;
  limits: Limits;
  deadline: number;
  constructor(store: Journal, task: string, limits: Limits) {
    this.store = store;
    this.task = task;
    this.limits = limits;
    this.deadline = store.tx(() => {
      const existing = store.recent(task, 'budget', 1)[0];
      if (existing) {
        const saved = JSON.parse(existing.data);
        this.limits = saved.limits;
        return Number(saved.deadline);
      }
      const deadline = store.clock() + limits.minutes * 60_000;
      store.event(task, 'budget', { limits, deadline });
      return deadline;
    });
  }
  check() {
    if (this.store.clock() >= this.deadline) throw Error('elapsed-time budget exhausted');
  }
  reserve(kind: 'step' | 'hosted', data: object) {
    this.store.tx(() => {
      this.check();
      const used = Number(
        this.store.db
          .prepare('SELECT count(*) AS n FROM events WHERE task=? AND kind=?')
          .get(this.task, kind)!.n,
      );
      if (used >= (kind === 'step' ? this.limits.steps : this.limits.hosted))
        throw Error(kind + ' allowance exhausted');
      this.store.event(this.task, kind, { number: used + 1, ...data });
    });
  }
  metric(data: object) {
    this.store.event(this.task, 'metric', data);
  }
}
export function distribution(values: number[]) {
  const data = [...values].sort((a, b) => a - b);
  return {
    n: data.length,
    median: data.length
      ? (data[Math.floor((data.length - 1) / 2)] + data[Math.floor(data.length / 2)]) / 2
      : null,
    p95: data.length ? data[Math.ceil(data.length * 0.95) - 1] : null,
  };
}
