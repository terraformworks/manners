// Provision in a disposable macOS VM only. Invoked by the SSH controller as
// root, outside the worker account. This file and the collector are root-owned.
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import {
  existsSync,
  fstatSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  chownSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { seedFiles, tree } from './oracle.ts';
const command = (p, a) => execFileSync(p, a, { encoding: 'utf8' }).trim();
const who = command('/usr/bin/stat', ['-f', '%Su', '/dev/console']);
const virtualized = command('/usr/sbin/sysctl', ['-n', 'hw.model']).startsWith('VirtualMac');
if (!virtualized || !existsSync('/etc/cu-arnavbench-image') || process.getuid() !== 0)
  throw Error('requires the disposable fixture controller');
const user = readFileSync('/etc/cu-arnavbench-image', 'utf8').trim();
if (!/^[a-z][a-z0-9]{1,20}$/.test(user) || who !== user)
  throw Error('qualified synthetic graphical login required');
const uid = Number(command('/usr/bin/id', ['-u', user])),
  gid = Number(command('/usr/bin/id', ['-g', user]));
const consoleAdmin = command('/usr/bin/id', ['-Gn', user]).split(' ').includes('admin');
const sharedFolders =
  existsSync('/Volumes/My Shared Files') || command('/sbin/mount', []).includes('(virtiofs');
if (
  readFileSync('/etc/cu-arnavbench-provision-boot', 'utf8').trim() ===
  command('/usr/sbin/sysctl', ['-n', 'kern.boottime'])
)
  throw Error('reboot into the standard GUI account before qualification');
if (lstatSync('/opt/cu-bench').uid !== 0 || lstatSync(import.meta.filename).uid !== 0)
  throw Error('fixture controller ownership invalid');
const firewall =
  command('/sbin/pfctl', ['-sr']).includes('cu-bench-egress') &&
  command('/sbin/pfctl', ['-s', 'info']).includes('Status: Enabled');
if (!firewall) throw Error('guest network isolation unavailable');
const sudoList = spawnSync('/usr/bin/sudo', ['-n', '-l', '-U', user], {
  encoding: 'utf8',
  env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
});
const noSudo = (sudoList.stdout + sudoList.stderr).includes('is not allowed to run sudo');
if (!noSudo)
  throw Error('synthetic GUI account retains sudo access or policy could not be verified');
if (consoleAdmin || sharedFolders) throw Error('guest isolation invalid');
process.setgroups([]);
const [verb] = process.argv.slice(2);
const home = '/Users/' + user,
  base = '/opt/cu-bench',
  data = '/var/db/cu-arnavbench',
  worker = join(home, 'Library/Application Support/Terraform Works/Computer Use');
if (verb === 'attest') {
  console.log(
    JSON.stringify({
      fixtureVersion: 1,
      workerRevision: readFileSync('/opt/cu-bench/REVISION', 'utf8').trim(),
      helperSha256: createHash('sha256')
        .update(readFileSync('/opt/cu-bench/Terraform Computer Use.app/Contents/MacOS/ComputerUse'))
        .digest('hex'),
      virtualized,
      consoleAdmin,
      noSudo,
      sharedFolders,
      firewall,
      osBuild: command('/usr/bin/sw_vers', ['-buildVersion']),
    }),
  );
  process.exit();
}
const p = JSON.parse(readFileSync(0, 'utf8'));
if (!/^[a-f0-9-]{36}$/.test(p.id)) throw Error('invalid run ID');
const record = join(data, p.id),
  surface = join('/Users/Shared/cu-arnavbench', p.id);
const audit = join(record, 'native.jsonl'),
  socket = '/var/run/cu-arnavbench.sock';
function login(bin, args) {
  return command('/bin/launchctl', [
    'asuser',
    String(uid),
    '/usr/bin/sudo',
    '-u',
    user,
    '--',
    bin,
    ...args,
  ]);
}
function asWorker(source, args = [], input = '') {
  return execFileSync(process.execPath, ['-e', source, ...args], {
    uid,
    gid,
    cwd: '/tmp',
    input,
    encoding: 'utf8',
    env: { HOME: home, USER: user, PATH: '/usr/bin:/bin' },
  });
}
function provisionIdentity() {
  // Enter the logged-in worker's security session before using its Keychain.
  const code = [
    "import {Credentials,ensureWorkerToken,generateIdentity,workerIdentity} from '/opt/cu-bench/src/credentials.ts';",
    'const secrets = new Credentials(process.argv[1]);',
    'const {cert} = workerIdentity(secrets,generateIdentity);',
    'process.stdout.write(JSON.stringify({port:7412,ca:cert,token:ensureWorkerToken(secrets)}));',
  ].join('\n');
  try {
    return JSON.parse(login(process.execPath, ['--input-type=module', '-e', code, worker]));
  } catch {
    throw Error('Fixture credential provisioning failed');
  }
}
function owned(path, text) {
  asWorker(
    "const f=require('node:fs');const out=f.openSync(process.argv[1],f.constants.O_NOFOLLOW|f.constants.O_CREAT|f.constants.O_TRUNC|f.constants.O_WRONLY,0o600);f.writeFileSync(out,f.readFileSync(0));f.closeSync(out)",
    [path],
    text,
  );
}
if (verb === 'prepare') {
  if (process.stdout.isTTY || fstatSync(1).isFile())
    throw Error('Use the fixture controller enrollment pipe');
  if (
    !['F1', 'B2', 'A4'].includes(p.name) ||
    !/^http:\/\/127\.0\.0\.1:17413\/[a-f0-9-]{36}$/.test(p.url)
  )
    throw Error('invalid fixture');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(record, { mode: 0o700 });
  mkdirSync('/Users/Shared/cu-arnavbench', { recursive: true, mode: 0o755 });
  if (
    lstatSync('/Users/Shared/cu-arnavbench').uid !== 0 ||
    realpathSync('/Users/Shared/cu-arnavbench') !== '/Users/Shared/cu-arnavbench'
  )
    throw Error('invalid fixture volume');
  mkdirSync(surface, { mode: 0o755 });
  chownSync(surface, uid, gid);
  let actions, required;
  if (p.name === 'F1') {
    seedFiles(surface, p.seed);
    command('/usr/sbin/chown', ['-R', user, surface]);
    actions = {
      rename: {
        kind: 'rename',
        surface: 'Finder',
        directory: join(surface, 'Release'),
        from: 'notes-final.txt',
        to: 'release-notes.txt',
        description: 'Rename the specified regular file in Finder',
      },
    };
    required = ['recipe:rename'];
    login('/usr/bin/open', ['-a', 'Finder', join(surface, 'Release')]);
  } else {
    actions = {
      draft: {
        kind: 'draft',
        description: 'Save the ticket as a draft',
        app: 'com.apple.Safari',
        url: p.url,
        ticket: p.ticket,
        body: p.body,
        ticketID: 'ticket',
        bodyID: 'body',
        saveID: 'save',
        saveLabel: 'Save draft',
        statusID: 'status',
        savedText: 'Draft saved',
      },
    };
    required = ['focus:draft', 'fill:draft', 'recipe:draft'];
    login('/usr/bin/open', ['-a', 'Safari', p.url]);
  }
  const config = {
    machine: 'mini',
    listen: '127.0.0.1',
    port: 7412,
    helper: join(base, 'bench/bridge'),
    codex: '/usr/bin/false',
    profiles: {
      bench: {
        actions,
        required,
        deterministic: true,
        budgets: {
          hosted: 0,
          steps: p.name === 'F1' ? 16 : p.name === 'B2' ? 30 : 36,
          minutes: p.name === 'F1' ? 2 : p.name === 'B2' ? 4 : 5,
        },
      },
    },
  };
  owned(join(worker, 'worker.json'), JSON.stringify(config));
  const peer = provisionIdentity();
  const log = await import('node:fs').then((f) =>
    f.openSync(join(record, 'collector.log'), 'a', 0o600),
  );
  const collector = spawn(
    '/bin/launchctl',
    ['asuser', String(uid), process.execPath, import.meta.filename, 'collect'],
    { stdio: ['pipe', log, log], detached: true },
  );
  collector.stdin.end(JSON.stringify(p));
  collector.unref();
  for (let i = 0; i < 80 && !existsSync(socket); i++) await new Promise((r) => setTimeout(r, 100));
  if (!existsSync(socket)) throw Error('collector unavailable');
  const plist = join(base, 'worker.plist');
  command('/bin/launchctl', ['bootstrap', 'gui/' + uid, plist]);
  console.log(JSON.stringify({ peer, lane: 'guest-gui-only-deterministic' }));
  process.exit();
}
if (verb === 'collect') {
  const server = createServer((stream) => {
    server.close();
    process.setgroups([]);
    const proc = spawn(join(base, 'Terraform Computer Use.app/Contents/MacOS/ComputerUse'), [], {
      uid,
      gid,
      env: { HOME: home, USER: user, PATH: '/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    stream.pipe(proc.stdin);
    proc.stdout.pipe(stream, { end: false });
    let pending = '';
    proc.stdout.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        if (m.method === 'audit')
          writeFileSync(audit, JSON.stringify(m.params) + '\n', { flag: 'a', mode: 0o600 });
      }
    });
    stream.once('close', () => proc.stdin.end());
    proc.once('close', () => {
      writeFileSync(join(record, 'closed'), 'closed');
      stream.end();
    });
  });
  server.listen(socket, () => {
    chownSync(socket, uid, gid);
    chmodSync(socket, 0o600);
  });
} else if (verb === 'tree') {
  const value = asWorker(
    "import('/opt/cu-bench/bench/oracle.ts').then(({tree})=>console.log(JSON.stringify(tree(process.argv[1]))))",
    [surface],
  );
  process.stdout.write(value);
} else if (verb === 'freeze') {
  command('/bin/launchctl', ['bootout', 'gui/' + uid + '/works.terraform.cu-bench']);
  for (let i = 0; i < 50 && !existsSync(join(record, 'closed')); i++)
    await new Promise((r) => setTimeout(r, 100));
  if (!existsSync(join(record, 'closed'))) throw Error('native input freeze unconfirmed');
  console.log(
    JSON.stringify({
      events: JSON.parse(
        asWorker(
          "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(JSON.stringify(db.prepare(\"SELECT seq,kind,at,json_extract(data,'$.action') AS action,json_extract(data,'$.reason') AS reason FROM events WHERE task=? ORDER BY seq\").all(process.argv[2])))",
          [join(worker, 'journal.sqlite'), p.job],
        ),
      ),
      trace: existsSync(audit)
        ? readFileSync(audit, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
        : [],
    }),
  );
} else throw Error('unknown controller operation');
