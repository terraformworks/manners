import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cleanEnv } from './process.ts';
export type Element = {
  id: number;
  role: string;
  title: string;
  description: string;
  identifier: string;
  value?: string;
  clipped?: boolean;
  enabled?: boolean;
  supportsPress?: boolean;
  bounds?: number[];
  focused?: boolean;
};
export interface View {
  captureMode?: string;
  windowCaptureError?: string;
  displayID?: number;
  window?: number;
  frame?: { x: number; y: number; width: number; height: number };
  nativeSize?: [number, number];
  identity?: Record<string, unknown>;
  timings?: Record<string, number>;
  ocr?: unknown[];
  changedElements?: number[];
  windows?: string[];
  taskNote?: boolean;
  snapshot?: string;
  app?: string;
  title?: string;
  image?: string;
  screens?: { id: number; image: string; width: number; height: number }[];
  elements?: Element[];
  displays: unknown[];
}
export class HelperExit extends Error {}
export class NotDispatched extends Error {}
export class InputArmingPause extends NotDispatched {
  inputSource: string;
  constructor(message: string, source: string) {
    super(message);
    this.inputSource = source;
  }
}
export interface Native {
  finish?(
    arm: Record<string, unknown>,
    app: string,
    signal: AbortSignal,
    notify: (reason: string) => void,
  ): Promise<{ view: View; recording: unknown }>;
  call<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}
export class Helper implements Native {
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  terminate() {
    this.child.kill('SIGKILL');
  }
  seq = 0;
  dead = false;
  calls = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  constructor(
    path: string,
    onInterrupt: (reason: string, details?: Record<string, unknown>) => void,
    deadline = 15_000,
    audit?: (data: Record<string, unknown>) => void,
    consoleEvent?: (data: Record<string, unknown>) => void,
  ) {
    this.deadline = deadline;
    this.child = spawn(path, [], { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    this.closed = new Promise((resolve) => this.child.once('close', () => resolve()));
    this.child.stderr.resume();
    this.child.stdin.on('error', () => {});
    const fail = () => {
      if (this.dead) return;
      this.dead = true;
      for (const c of this.calls.values()) {
        clearTimeout(c.timer);
        c.reject(new HelperExit('native helper lost'));
      }
      this.calls.clear();
      onInterrupt('native helper lost');
    };
    this.child.once('exit', fail);
    this.child.once('error', fail);
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.jsonrpc !== '2.0') throw Error();
        if (msg.method === 'console') {
          consoleEvent?.(msg.params);
          return;
        }
        if (msg.method === 'audit') {
          audit?.(msg.params);
          return;
        }
        if (msg.method === 'interrupt') {
          onInterrupt(String(msg.params.reason), msg.params);
          return;
        }
        const c = this.calls.get(msg.id);
        if (!c) return;
        clearTimeout(c.timer);
        this.calls.delete(msg.id);
        if (
          msg.error &&
          msg.error.data?.nativeDispatches === 0 &&
          typeof msg.error.data.inputSource === 'string'
        )
          c.reject(new InputArmingPause(String(msg.error.message), msg.error.data.inputSource));
        else if (msg.error)
          c.reject(
            msg.error.data?.nativeDispatches === 0
              ? new NotDispatched(String(msg.error.message))
              : Error(String(msg.error.message)),
          );
        else c.resolve(msg.result);
      } catch {
        this.child.kill('SIGKILL');
        fail();
      }
    });
  }
  deadline: number;
  call<T>(method: string, params = {}): Promise<T> {
    if (this.dead) return Promise.reject(new HelperExit('native helper unavailable'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        reject(new HelperExit('native helper timed out: ' + method));
      }, this.deadline);
      this.calls.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
}
