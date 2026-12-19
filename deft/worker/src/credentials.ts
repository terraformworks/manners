import { spawnSync } from 'node:child_process';
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  X509Certificate,
  createPrivateKey,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SecretSource {
  get(name: string): string | undefined;
  // An existing value wins a concurrent create. Never rotate during startup.
  create(name: string, value: string): void;
}

export class KeychainSource implements SecretSource {
  private service: string;
  private helper: string;
  constructor(root: string, helper = join(root, 'bin', 'CUCredentials')) {
    this.service =
      'works.terraform.computer-use.' + createHash('sha256').update(resolve(root)).digest('hex');
    this.helper = helper;
  }
  get(name: string) {
    const r = this.call('get', name);
    if (r.status === 44) return undefined;
    if (r.status === 0 && r.stdout) return r.stdout;
    throw Error('Keychain credential read failed');
  }
  create(name: string, value: string) {
    const r = this.call('create', name, value);
    if (r.status !== 0 && r.status !== 45) throw Error('Keychain credential creation failed');
  }
  private call(op: string, name: string, input?: string) {
    return spawnSync(this.helper, [op, this.service, name], {
      input,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 131072,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  }
}

type ExistingFile = 'worker.token' | 'vision.token' | 'sign.key';
export class Credentials {
  root: string;
  source: SecretSource;
  constructor(root: string, source: SecretSource = new KeychainSource(root)) {
    this.root = root;
    this.source = source;
  }
  get(name: string, legacy?: ExistingFile) {
    if (legacy && existsSync(join(this.root, legacy)))
      return readFileSync(join(this.root, legacy), 'utf8');
    return this.source.get(name);
  }
  required(name: string, legacy?: ExistingFile) {
    const value = this.get(name, legacy);
    if (!value) throw Error('Required computer-use credential unavailable');
    return value;
  }
  ensure(name: string, generate: () => string, legacy?: ExistingFile) {
    const existing = this.get(name, legacy);
    if (existing !== undefined) return existing;
    this.source.create(name, generate());
    return this.required(name, legacy);
  }
}

type Identity = { key: string; cert: string };
export function generateIdentity(): Identity {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const r = spawnSync(
    '/usr/bin/openssl',
    [
      'req',
      '-new',
      '-x509',
      '-key',
      '/dev/stdin',
      '-sha256',
      '-days',
      '825',
      '-config',
      fileURLToPath(new URL('./certificate.cnf', import.meta.url)),
    ],
    {
      input: privateKey,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 15000,
    },
  );
  if (r.status !== 0 || !r.stdout) throw Error('Worker certificate generation failed');
  return { key: privateKey, cert: r.stdout };
}

export function workerIdentity(secrets: Credentials, provision?: () => Identity): Identity {
  const certPath = join(secrets.root, 'server.crt');
  const legacyKey = join(secrets.root, 'server.key');
  let identity: Identity;
  if (existsSync(legacyKey)) {
    identity = { key: readFileSync(legacyKey, 'utf8'), cert: readFileSync(certPath, 'utf8') };
  } else {
    const raw = provision
      ? secrets.ensure('tls.identity', () => {
          if (existsSync(certPath)) throw Error('Incomplete existing worker TLS identity');
          return JSON.stringify(provision());
        })
      : secrets.required('tls.identity');
    try {
      identity = JSON.parse(raw);
    } catch {
      throw Error('Invalid worker TLS identity');
    }
  }
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(identity.cert);
    if (!cert.checkPrivateKey(createPrivateKey(identity.key))) throw Error();
    identity = { key: identity.key, cert: cert.toString() };
  } catch {
    throw Error('Worker certificate and private key do not match');
  }
  if (provision && !existsSync(certPath)) {
    // Only the public certificate is exported. The key and its pin are one Keychain item.
    try {
      writeFileSync(certPath, identity.cert, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (existsSync(certPath) && !new X509Certificate(readFileSync(certPath)).raw.equals(cert.raw))
    throw Error('Worker certificate pin mismatch');
  return identity;
}

export function ensureWorkerToken(secrets: Credentials) {
  return secrets.ensure(
    'worker.token',
    () => randomBytes(32).toString('base64url'),
    'worker.token',
  );
}

export function reportCredentialRef(origin: string, name: string) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw Error('invalid report credential name');
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/')
    throw Error('report credential requires a bare HTTPS origin');
  return 'connector.report.' + createHash('sha256').update(url.origin).digest('hex') + '.' + name;
}
export type Machine = 'mini' | 'air';
export type Peer = {
  machine: string;
  ssh: string;
  via?: string;
  host: string;
  port: number;
  ca: string;
  token: string;
};
type Binding = Omit<Peer, 'token'> & { tokenRef?: string };
function metadata(peer: Peer): Binding {
  const { machine, ssh, via, host, port, ca } = peer;
  let cert: string;
  try {
    cert = new X509Certificate(ca).toString();
  } catch {
    throw Error('Invalid paired worker certificate');
  }
  return { machine, ssh, via, host, port, ca: cert };
}
function readBinding(path: string) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw Error('Invalid or unavailable worker pairing');
  }
}
export function readPeer(secrets: Credentials, machine: Machine): Peer {
  const path = join(secrets.root, machine + '.connection.json');
  const legacy = join(secrets.root, machine + '.json');
  const data = readBinding(existsSync(path) ? path : legacy);
  if (data.machine !== machine) throw Error('Worker identity mismatch');
  if (
    data.tokenRef !== undefined &&
    (typeof data.tokenRef !== 'string' ||
      !new RegExp(`^peer\\.${machine}\\.[a-f0-9]{64}$`).test(data.tokenRef))
  )
    throw Error('Invalid paired credential reference');
  const token = data.tokenRef
    ? secrets.required(data.tokenRef)
    : existsSync(path)
      ? readBinding(legacy).token
      : data.token;
  if (typeof token !== 'string' || !token) throw Error('Paired worker token unavailable');
  return { ...metadata(data), token };
}
export function savePeer(secrets: Credentials, machine: Machine, peer: Peer) {
  if (peer.machine !== machine || !peer.token) throw Error('Invalid worker pairing');
  const path = join(secrets.root, machine + '.connection.json');
  const legacy = join(secrets.root, machine + '.json');
  const data = metadata(peer);
  // Retain an existing embedded token. Route changes only write public metadata.
  if (!existsSync(legacy) || readBinding(legacy).token !== peer.token) {
    data.tokenRef = 'peer.' + machine + '.' + createHash('sha256').update(peer.token).digest('hex');
    if (secrets.ensure(data.tokenRef, () => peer.token) !== peer.token)
      throw Error('Paired credential mismatch');
  }
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}
