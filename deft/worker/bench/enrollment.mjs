// Disposable VM controller credentials. Keep existing test identities in place.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, createPublicKey, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, fstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { Credentials, KeychainSource } from '../src/credentials.ts';

function fixtureCredentials(dir) {
  const installed = join(
    homedir(),
    'Library/Application Support/Terraform Works/Computer Use/bin/CUCredentials',
  );
  return new Credentials(dir, new KeychainSource(dir, installed));
}

export function loadFixtureSSH(dir, provision = false) {
  if (existsSync(join(dir, 'fixture-id'))) return; // Existing private test identity.
  const store = fixtureCredentials(dir);
  const pub = join(dir, 'fixture-id.pub');
  const key =
    provision && !existsSync(pub)
      ? store.ensure(
          'fixture.ssh',
          () =>
            generateKeyPairSync('rsa', {
              modulusLength: 3072,
              privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
              publicKeyEncoding: { type: 'spki', format: 'pem' },
            }).privateKey,
        )
      : store.source.get('fixture.ssh');
  if (!key) return; // An owner-supplied public identity can already reside in ssh-agent.
  const added = spawnSync('/usr/bin/ssh-add', ['-'], {
    input: key,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (added.status !== 0) throw Error('Could not load the fixture identity into ssh-agent');
  if (!existsSync(pub)) {
    const result = spawnSync('/usr/bin/ssh-keygen', ['-i', '-m', 'PKCS8', '-f', '/dev/stdin'], {
      input: createPublicKey(key).export({ type: 'spki', format: 'pem' }),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    if (result.status !== 0 || !result.stdout.startsWith('ssh-rsa '))
      throw Error('Could not export public fixture identity');
    writeFileSync(pub, result.stdout, { mode: 0o600, flag: 'wx' });
  }
}

if (import.meta.main) {
  const [op, path] = process.argv.slice(2);
  const dir = resolve(path);
  if (op === 'ssh') loadFixtureSSH(dir, true);
  else if (op === 'password' && !process.stdout.isTTY && !fstatSync(1).isFile()) {
    const legacy = join(dir, 'guest-admin-password');
    const password = existsSync(legacy)
      ? readFileSync(legacy, 'utf8').trim()
      : fixtureCredentials(dir).ensure('fixture.admin', () => randomBytes(24).toString('hex'));
    process.stdout.write(password + '\n');
  } else throw Error('Unsupported fixture credential operation');
}
