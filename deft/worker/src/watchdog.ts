import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { statSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { home } from './settings.ts';
const health = spawnSync(
  process.execPath,
  [fileURLToPath(new URL('cli.ts', import.meta.url)), 'health-local'],
  { timeout: 25_000, stdio: 'ignore' },
);
if (health.status !== 0) {
  spawnSync('/bin/launchctl', [
    'kickstart',
    '-k',
    'gui/' + process.getuid!() + '/works.terraform.computer-use',
  ]);
}
for (const name of ['works.terraform.computer-use', 'works.terraform.computer-use.watchdog']) {
  const file = join(home(), name + '.log');
  if (existsSync(file) && statSync(file).size > 4_000_000) renameSync(file, file + '.previous');
}
