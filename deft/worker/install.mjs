import {
  Credentials,
  ensureWorkerToken,
  generateIdentity,
  workerIdentity,
} from './src/credentials.ts';
import { readiness, readinessText } from './src/readiness.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  cpSync,
  copyFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  symlinkSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

process.umask(0o077);
const source = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    worker: { type: 'string' },
    controller: { type: 'boolean' },
    listen: { type: 'string' },
    stage: { type: 'string' },
    check: { type: 'boolean' },
  },
});
if (
  (!values.controller && !['mini', 'air'].includes(values.worker)) ||
  (values.controller && values.worker)
)
  throw Error(
    'Usage: ./install.sh --worker mini|air [--listen private-IP] or --controller. Add --stage DIR to build without activating.',
  );
if (values.check) {
  if (!values.worker || values.stage) throw Error('use --check --worker mini|air on the worker');
  const report = await readiness(values.worker);
  console.log(readinessText(report));
  process.exit(report.ready ? 0 : 1);
}
if (Number(process.versions.node.split('.')[0]) < 24) throw Error('Node 24.4 or later is required');
const staged = values.stage ? resolve(values.stage) : undefined;
const root = staged
  ? join(staged, 'data')
  : join(homedir(), 'Library', 'Application Support', 'Terraform Works', 'Computer Use');
const apps = staged ? join(staged, 'Applications') : join(homedir(), 'Applications');
const launch = staged ? join(staged, 'LaunchAgents') : join(homedir(), 'Library', 'LaunchAgents');
const bin = staged ? join(staged, 'bin') : join(homedir(), '.local', 'bin');
const app = join(apps, 'Terraform Computer Use.app'),
  exe = join(app, 'Contents', 'MacOS', 'ComputerUse');
const current = join(root, 'current'),
  uid = process.getuid(),
  label = 'works.terraform.computer-use';
const run = (program, args, opts = {}) =>
  execFileSync(program, args, { stdio: 'inherit', ...opts });
const capture = (program, args) => execFileSync(program, args, { encoding: 'utf8' }).trim();
const xml = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function plist(file, dict) {
  writeFileSync(
    file,
    '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>' +
      dict +
      '</dict></plist>',
  );
  run('/usr/bin/plutil', ['-lint', file]);
}
function agent(name, args, entries) {
  const file = join(launch, name + '.plist');
  plist(
    file,
    '<key>Label</key><string>' +
      name +
      '</string><key>ProgramArguments</key><array>' +
      args.map((v) => '<string>' + xml(v) + '</string>').join('') +
      '</array><key>LimitLoadToSessionType</key><string>Aqua</string>' +
      '<key>StandardErrorPath</key><string>' +
      xml(join(root, name + '.log')) +
      '</string>' +
      entries,
  );
  return file;
}
for (const path of [root, bin, join(root, 'releases')])
  mkdirSync(path, { mode: 0o700, recursive: true });
const release = mkdtempSync(join(root, 'releases', 'v0-'));
for (const name of [
  'src',
  'fixtures',
  'conductor-requirements.toml',
  'package.json',
  'package-lock.json',
])
  cpSync(join(source, name), join(release, name), { recursive: true });
run(
  'npm',
  ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--cache', join(root, 'npm-cache')],
  { cwd: release },
);
const q = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const node = realpathSync(process.execPath);
const workerPlist = join(launch, label + '.plist'),
  watch = label + '.watchdog';
const build = ['build', '--package-path', join(source, 'native'), '-c', 'release'];
run('swift', values.worker ? build : [...build, '--product', 'CUCredentials']);
const swiftBin = capture('swift', [...build, '--show-bin-path']);
const toolDir = join(root, 'bin');
mkdirSync(toolDir, { recursive: true, mode: 0o700 });
const credentialTool = join(toolDir, 'CUCredentials');
const builtTool = join(swiftBin, 'CUCredentials');
if (!existsSync(credentialTool) || !readFileSync(credentialTool).equals(readFileSync(builtTool))) {
  const nextTool = join(toolDir, 'new-' + randomBytes(6).toString('hex'));
  copyFileSync(builtTool, nextTool);
  chmodSync(nextTool, 0o700);
  if (process.env.CU_SIGN_IDENTITY)
    run('/usr/bin/codesign', ['--force', '--sign', process.env.CU_SIGN_IDENTITY, nextTool]);
  renameSync(nextTool, credentialTool);
}
if (values.worker) {
  const available = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i?.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  const privateIP = (ip) =>
    /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^127\./.test(
      ip,
    );
  const saved = existsSync(join(root, 'worker.json'))
    ? JSON.parse(readFileSync(join(root, 'worker.json'), 'utf8'))
    : {};
  if (saved.machine && saved.machine !== values.worker)
    throw Error('existing worker has a different identity');
  const ip =
    values.listen ??
    saved.listen ??
    available.find(privateIP) ??
    (staged ? '127.0.0.1' : undefined);
  if (!ip || !privateIP(ip) || (!staged && !ip.startsWith('127.') && !available.includes(ip)))
    throw Error('select an address assigned to this Mac on the LAN or tailnet');
  const codexEntry = realpathSync(capture('/usr/bin/which', ['codex']));
  const npmBinary = join(
    dirname(dirname(codexEntry)),
    'node_modules',
    '@openai',
    'codex-darwin-' + process.arch,
    'vendor',
    (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-apple-darwin',
    'bin',
    'codex',
  );
  let codex = codexEntry.endsWith('.js') && existsSync(npmBinary) ? npmBinary : codexEntry;
  const userCodex = join(homedir(), '.codex');
  if (
    !staged &&
    lstatSync(userCodex, { throwIfNoEntry: false })?.isSymbolicLink() &&
    !existsSync(userCodex)
  ) {
    const authDir = join(root, 'codex-profile');
    mkdirSync(authDir, { mode: 0o700, recursive: true });
    const launchCodex = join(release, 'codex-worker');
    writeFileSync(
      launchCodex,
      '#!/bin/sh\nexport CODEX_HOME=' + q(authDir) + '\nexec ' + q(codex) + ' "$@"\n',
      { mode: 0o700 },
    );
    codex = launchCodex;
  }
  if (!staged) {
    const login = join(bin, 'cu-codex-login');
    writeFileSync(login, '#!/bin/sh\nexec ' + q(codex) + ' login\n', { mode: 0o700 });
    chmodSync(login, 0o700);
  }
  for (const path of [apps, launch]) mkdirSync(path, { recursive: true });
  if (!staged && existsSync(join(root, 'owner.sock'))) {
    const state = spawnSync(node, [join(current, 'src', 'cli.ts'), 'health-local'], {
      encoding: 'utf8',
    });
    if (state.status === 0 && JSON.parse(state.stdout).active)
      throw Error('stop the active task before reinstalling');
  }
  if (!staged) {
    const secrets = new Credentials(root);
    workerIdentity(secrets, generateIdentity);
    ensureWorkerToken(secrets);
  }
  if (!staged)
    for (const name of [watch, label])
      spawnSync('/bin/launchctl', ['bootout', 'gui/' + uid + '/' + name]);
  const bundle = join(release, 'Terraform Computer Use.app');
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true });
  copyFileSync(join(swiftBin, 'ComputerUse'), join(bundle, 'Contents', 'MacOS', 'ComputerUse'));
  plist(
    join(bundle, 'Contents', 'Info.plist'),
    '<key>CFBundleIdentifier</key><string>' +
      label +
      '</string>' +
      '<key>CFBundleExecutable</key><string>ComputerUse</string><key>CFBundleName</key><string>Terraform Computer Use</string>' +
      '<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string>' +
      '<key>LSUIElement</key><true/><key>NSAppleEventsUsageDescription</key><string>Read the owner-approved browser report.</string>',
  );
  run('/usr/bin/codesign', ['--force', '--sign', process.env.CU_SIGN_IDENTITY ?? '-', bundle]);
  if (existsSync(app)) renameSync(app, join(release, 'previous-helper.app'));
  cpSync(bundle, app, { recursive: true });
  const repair = {
    aliases: ['Fix the failing total test and verify the result'],
    required: ['recipe:repair'],
    actions: {
      repair: {
        kind: 'code',
        description: 'Repair the total fixture and independently run its tests',
        seed: join(current, 'fixtures', 'repair'),
        files: ['total.mjs', 'verify.mjs'],
        editable: ['total.mjs'],
        test: ['node', 'verify.mjs'],
      },
    },
  };
  writeFileSync(
    join(root, 'worker.json'),
    JSON.stringify(
      {
        ...saved,
        machine: values.worker,
        listen: ip,
        port: saved.port ?? 7412,
        localInventory: saved.localInventory ?? true,
        helper: exe,
        codex,
        profiles: saved.profiles ?? { repair },
      },
      null,
      2,
    ),
  );
  agent(
    label,
    [node, join(current, 'src', 'worker.ts')],
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>',
  );
  agent(
    watch,
    [node, join(current, 'src', 'watchdog.ts')],
    '<key>StartInterval</key><integer>60</integer>',
  );
}
const link = join(root, 'next-' + randomBytes(6).toString('hex'));
symlinkSync(release, link);
renameSync(link, current);
const launcher = join(bin, 'cu');
writeFileSync(
  launcher,
  '#!/bin/sh\nexec ' + q(node) + ' ' + q(join(current, 'src', 'cli.ts')) + ' "$@"\n',
);
chmodSync(launcher, 0o700);
if (values.worker && !staged) {
  for (const file of [workerPlist, join(launch, watch + '.plist')])
    run('/bin/launchctl', ['bootstrap', 'gui/' + uid, file]);
}
console.log(staged ? 'Staged binaries and validated plists in ' + staged : 'Installed ' + launcher);
if (values.worker && !staged) console.log(readinessText(await readiness(values.worker)));
