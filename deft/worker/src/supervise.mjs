import { spawn } from 'node:child_process';

// IPC closes in the kernel even if the worker is killed without running its
// shutdown handler. Keep this process outside the command's process group.
const [file, ...args] = process.argv.slice(2);
const child = spawn(file, args, { detached: true, stdio: 'inherit' });
const terminate = () => {
  if (child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
};
process.on('disconnect', terminate);
process.on('message', (message) => {
  if (message === 'cancel') terminate();
});
process.on('SIGTERM', terminate);
process.on('SIGHUP', terminate);
child.on('error', () => {
  process.exitCode = 127;
});
child.once('close', (code) => {
  terminate();
  if (process.connected) process.disconnect();
  process.exitCode = code ?? 1;
});
