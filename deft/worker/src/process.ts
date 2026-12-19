import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const plannerSandbox =
  '(version 1)(allow default)(deny process-fork)(deny appleevent-send)(deny mach-lookup (global-name "com.apple.windowserver.active"))';

export const cleanEnv = (): NodeJS.ProcessEnv => ({
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  USER: process.env.USER,
  TMPDIR: process.env.TMPDIR,
  LANG: 'en_US.UTF-8',
});

export async function run(
  file: string,
  args: string[],
  options: {
    cwd?: string;
    input?: string;
    onLine?: (line: string) => void;
    signal?: AbortSignal;
    timeout?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const signals = [AbortSignal.timeout(options.timeout ?? 60_000)];
  if (options.signal) signals.push(options.signal);
  const signal = AbortSignal.any(signals);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const supervisor = fileURLToPath(new URL('./supervise.mjs', import.meta.url));
    const child = spawn(process.execPath, [supervisor, file, ...args], {
      cwd: options.cwd,
      env: options.env ?? cleanEnv(),
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    });
    let stdout = '',
      stderr = '',
      overflow = false;
    const kill = () => {
      if (child.connected) child.send('cancel', () => {});
    };
    const append = (chunk: Buffer, out: boolean) => {
      if (overflow) return;
      if (out) stdout += chunk;
      else stderr += chunk;
      if (stdout.length + stderr.length > 4_000_000) {
        overflow = true;
        kill();
      }
    };
    let partial = '';
    child.stdout!.on('data', (b) => {
      append(b, true);
      if (options.onLine && !overflow) {
        partial += b;
        const lines = partial.split('\n');
        partial = lines.pop()!;
        for (const line of lines) options.onLine(line);
      }
    });
    child.stderr!.on('data', (b) => append(b, false));
    child.stdin!.on('error', () => {});
    child.stdin!.end(options.input);
    signal.addEventListener('abort', kill, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (signal.aborted || overflow)
        reject(new Error(overflow ? 'child output limit' : 'child interrupted or timed out'));
      else resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
