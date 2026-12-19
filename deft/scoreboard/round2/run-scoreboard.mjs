// Track SB-2, R2-B2 & R2-FIX-2, 15 Dec 2026. One-command multi-round Real-World Scoreboard orchestrator CLI.
// Lives in `round2/run-scoreboard.mjs` (leaving root `run-scoreboard.mjs` frozen for Round 1 FREEZE.json).
// Defaults to `--round 2` (dated Round 2 drivers, fair dual-model `claude-opus | agy-neon | both` execution,
// comparative Markdown report). Supports `--round 1` via lazy dynamic imports ONLY when requested.
// Verifies FREEZE manifest fail-closed locally AND remotely over SSH BEFORE Task 1.
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROUND2_DIR = dirname(fileURLToPath(import.meta.url));
const SCOREBOARD_DIR = dirname(ROUND2_DIR);
const REMOTE_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const UNSAFE_ARG_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

class ModelCliFailure extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelCliFailure';
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildSshArgs(sshHost, remoteCmd) {
  return [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    '-o',
    'LogLevel=ERROR',
    sshHost,
    remoteCmd,
  ];
}

/**
 * Scrubs SSH target strings, `user@host` tokens, IPv4, and IPv6 addresses from
 * persisted error fields, host labels, and host notes (B-M6).
 */
export function scrubSensitiveHosts(text, sshTarget = null) {
  if (text === null || text === undefined) return text;
  let out = String(text);
  if (typeof sshTarget === 'string' && sshTarget.trim().length > 0) {
    const trimmed = sshTarget.trim();
    out = out.replace(new RegExp(escapeRegExp(trimmed), 'g'), '[redacted-ssh]');
    const atIdx = trimmed.indexOf('@');
    if (atIdx >= 0) {
      const hostPart = trimmed.slice(atIdx + 1).trim();
      if (hostPart.length > 0) {
        out = out.replace(new RegExp(escapeRegExp(hostPart), 'g'), '[redacted-host]');
      }
    }
  }
  out = out.replace(/\b[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\b/g, '[redacted-host]');
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted-ip]');
  out = out.replace(
    /(?<![A-Za-z0-9:])(?:\[?(?:[0-9a-fA-F]{1,4}:){1,7}:[0-9a-fA-F:]*\]?|\[?(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\]?|\[?::[0-9a-fA-F:]+\]?)(?![A-Za-z0-9:])/g,
    '[redacted-ip]',
  );
  return out;
}

export function parseCliArgs(argv) {
  const opts = {
    round: 2,
    freeze: null,
    subset: 'all',
    task: null,
    model: 'claude-opus',
    allowUnrestrictedAgy: false,
    ssh: null,
    remoteDir: null,
    remoteTmp: null,
    fixturesDir: null,
    browserLease: null,
    hostLabel: 'local-seat',
    out: null,
    mdOut: null,
  };
  const valueFlags = new Map([
    ['--round', 'round'],
    ['--freeze', 'freeze'],
    ['--subset', 'subset'],
    ['--task', 'task'],
    ['--model', 'model'],
    ['--ssh', 'ssh'],
    ['--remote-dir', 'remoteDir'],
    ['--remote-tmp', 'remoteTmp'],
    ['--fixtures-dir', 'fixturesDir'],
    ['--browser-lease', 'browserLease'],
    ['--host-label', 'hostLabel'],
    ['--out', 'out'],
    ['--md-out', 'mdOut'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-unrestricted-agy') {
      opts.allowUnrestrictedAgy = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const key = valueFlags.get(flag);
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    const val = eq > 0 ? arg.slice(eq + 1) : argv[++i];
    if (typeof val !== 'string' || val.length === 0 || UNSAFE_ARG_RE.test(val)) {
      throw new Error(`Invalid or missing value for ${flag}`);
    }
    opts[key] = key === 'round' ? Number(val) : val;
  }

  if (opts.round !== 1 && opts.round !== 2) {
    throw new Error(`Invalid --round: ${opts.round} (expected 1 or 2)`);
  }
  if (!opts.freeze) {
    opts.freeze = opts.round === 2 ? join(ROUND2_DIR, 'FREEZE-r2.json') : join(SCOREBOARD_DIR, 'FREEZE.json');
  }
  if (!['web', 'office', 'all'].includes(opts.subset)) {
    throw new Error(`Invalid --subset: ${opts.subset} (expected web|office|all)`);
  }
  if (!['claude-opus', 'agy-neon', 'both'].includes(opts.model)) {
    throw new Error(`Invalid --model: ${opts.model} (expected claude-opus|agy-neon|both)`);
  }
  if (opts.round === 1 && (opts.model === 'agy-neon' || opts.model === 'both') && !opts.allowUnrestrictedAgy) {
    throw new Error(
      'Round 1 with agy-neon requires explicit --allow-unrestricted-agy; use --round 2 for fair stream-json zero-tool dual-model runs',
    );
  }
  if (opts.ssh && !opts.remoteDir) {
    throw new Error('--remote-dir is required when --ssh is set');
  }
  opts.hostLabel = scrubSensitiveHosts(opts.hostLabel, opts.ssh);
  return opts;
}

function writeFileAtomicNoSymlink(filePath, content) {
  const dest = resolve(String(filePath));
  try {
    const info = lstatSync(dest);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`Refusing symlink or non-regular output path: ${dest}`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true });
  const tmpPath = join(parent, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(tmpPath, flags, 0o600);
  try {
    writeSync(fd, content, null, 'utf8');
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
  closeSync(fd);
  try {
    try {
      const again = lstatSync(dest);
      if (again.isSymbolicLink() || !again.isFile()) {
        throw new Error(`Refusing symlink or non-regular output path: ${dest}`);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    renameSync(tmpPath, dest);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
  return dest;
}

function deriveModelOutPath(baseOutPath, suffix) {
  const resolved = resolve(String(baseOutPath));
  if (resolved.endsWith('.json')) {
    return `${resolved.slice(0, -5)}-${suffix}.json`;
  }
  return `${resolved}-${suffix}.json`;
}

function detectFreezeRoots(freezePath, round, remoteDir) {
  let manifest = null;
  try {
    manifest = JSON.parse(readFileSync(freezePath, 'utf8'));
  } catch {
    manifest = null;
  }
  const firstPath =
    Array.isArray(manifest?.files) && manifest.files.length > 0 ? String(manifest.files[0]?.path || '') : '';
  if (round === 1) {
    return { localBaseDir: SCOREBOARD_DIR, remoteBaseDir: remoteDir };
  }
  const rootedAtScoreboard = firstPath.startsWith('round2/');
  const localBaseDir = rootedAtScoreboard ? SCOREBOARD_DIR : dirname(freezePath);
  let remoteBaseDir = remoteDir;
  if (remoteDir) {
    const cleanRemote = remoteDir.replace(/\/+$/, '');
    const endsWithRound2 = basename(cleanRemote) === 'round2';
    if (rootedAtScoreboard) {
      remoteBaseDir = endsWithRound2 ? dirname(cleanRemote) : cleanRemote;
    } else {
      remoteBaseDir = endsWithRound2 ? cleanRemote : `${cleanRemote}/round2`;
    }
  }
  return { localBaseDir, remoteBaseDir };
}

function resolveRemoteScoreboardRoot(remoteDir) {
  const cleanRemote = String(remoteDir).replace(/\/+$/, '');
  return basename(cleanRemote) === 'round2' ? dirname(cleanRemote) : cleanRemote;
}

/**
 * Independently verifies every file pinned in FREEZE.json / FREEZE-r2.json on the remote SSH host
 * before running any task (O_RDONLY|O_NOFOLLOW regular file, exact byte size and SHA-256).
 */
function verifyRemoteFreezeManifest(sshHost, remoteBaseDir, freezePath) {
  const manifest = JSON.parse(readFileSync(freezePath, 'utf8'));
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  if (files.length === 0) {
    throw new Error('Freeze manifest contains no files to verify remotely');
  }
  const pyCheck = [
    'import hashlib, json, os, stat, sys',
    'root = os.path.realpath(sys.argv[1])',
    'entries = json.loads(sys.stdin.read())',
    'errors = []',
    'flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)',
    'for item in entries:',
    '    rel = item["path"]',
    '    target = os.path.abspath(os.path.join(root, rel))',
    '    if not (target.startswith(root + os.sep)):',
    '        errors.append(f"escape:{rel}"); continue',
    '    try:',
    '        fd = os.open(target, flags)',
    '        try:',
    '            st = os.fstat(fd)',
    '            if not stat.S_ISREG(st.st_mode):',
    '                errors.append(f"non-regular:{rel}"); continue',
    '            h = hashlib.sha256(); n = 0',
    '            while True:',
    '                chunk = os.read(fd, 65536)',
    '                if not chunk: break',
    '                h.update(chunk); n += len(chunk)',
    '            if n != item["bytes"]: errors.append(f"bytes:{rel}:{n}!={item[\'bytes\']}")',
    '            if h.hexdigest() != item["sha256"]: errors.append(f"sha256:{rel}")',
    '        finally:',
    '            os.close(fd)',
    '    except OSError as exc:',
    '        errors.append(f"open:{rel}:{exc.strerror}")',
    'print(json.dumps({"valid": not errors, "checked": len(entries), "errors": errors}))',
    'raise SystemExit(0 if not errors else 1)',
  ].join('\n');

  const remoteCmd = `PATH=${REMOTE_PATH} python3 -B -c ${shellQuote(pyCheck)} ${shellQuote(remoteBaseDir)}`;
  const proc = spawnSync('ssh', buildSshArgs(sshHost, remoteCmd), {
    input: JSON.stringify(files),
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (proc.status !== 0) {
    const detail = scrubSensitiveHosts((proc.stdout || proc.stderr || '').trim(), sshHost);
    throw new Error(`Remote FREEZE verification failed on remote host (${remoteBaseDir}): ${detail}`);
  }
  const parsed = JSON.parse(proc.stdout.trim());
  if (parsed?.valid !== true) {
    throw new Error(`Remote FREEZE verification failed: ${JSON.stringify(parsed?.errors ?? [])}`);
  }
  return {
    ...parsed,
    signedOffBy: manifest?.signedOffBy ?? manifest?.approvedBy ?? manifest?.frozenBy ?? null,
  };
}

function acquireBrowserLease(leasePath, sshHost) {
  if (!leasePath) return () => {};
  if (sshHost) {
    const cmd = `PATH=${REMOTE_PATH} mkdir ${shellQuote(leasePath)}`;
    const res = spawnSync('ssh', buildSshArgs(sshHost, cmd), {
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      const detail = scrubSensitiveHosts((res.stderr || '').trim(), sshHost);
      throw new Error(`Failed to acquire remote browser lease ${leasePath}: ${detail}`);
    }
    return () => {
      spawnSync('ssh', buildSshArgs(sshHost, `PATH=${REMOTE_PATH} rmdir ${shellQuote(leasePath)}`), {
        encoding: 'utf8',
      });
    };
  }
  mkdirSync(leasePath, { mode: 0o700 });
  return () => {
    try {
      rmdirSync(leasePath);
    } catch {
      // Best-effort release.
    }
  };
}

function openRpcDriver(bin, argv, sshHostForScrub = null) {
  const child = spawn(bin, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const queue = [];
  let waiter = null;
  let closed = false;
  let fatalError = null;
  let stderrTail = '';

  const wakeError = (err) => {
    if (!fatalError) fatalError = err;
    closed = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(fatalError);
    }
  };

  child.on('error', (err) =>
    wakeError(new Error(`RPC driver spawn/process error: ${scrubSensitiveHosts(err.message, sshHostForScrub)}`)),
  );
  child.stdin.on('error', (err) =>
    wakeError(new Error(`RPC driver stdin error: ${scrubSensitiveHosts(err.message, sshHostForScrub)}`)),
  );
  child.stdout.on('error', (err) =>
    wakeError(new Error(`RPC driver stdout error: ${scrubSensitiveHosts(err.message, sshHostForScrub)}`)),
  );
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });
  child.on('exit', (code, sig) => {
    if (!closed) {
      const cleaned = scrubSensitiveHosts(stderrTail.trim(), sshHostForScrub);
      wakeError(new Error(`RPC driver exited unexpectedly (${code ?? sig}): ${cleaned}`));
    }
  });

  rl.on('line', (line) => {
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.resolve(line);
    } else {
      queue.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      if (fatalError) w.reject(fatalError);
      else w.resolve(null);
    }
  });

  const nextMsg = async () => {
    for (;;) {
      let raw;
      if (queue.length > 0) {
        raw = queue.shift();
      } else if (fatalError) {
        throw fatalError;
      } else if (closed) {
        return null;
      } else {
        raw = await new Promise((resolveFn, rejectFn) => {
          waiter = { resolve: resolveFn, reject: rejectFn };
        });
      }
      if (raw === null) return null;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      return JSON.parse(trimmed);
    }
  };

  const send = (obj) => {
    if (closed || fatalError || child.stdin.destroyed) {
      throw fatalError || new Error('RPC driver stdin is closed');
    }
    child.stdin.write(`${JSON.stringify(obj)}\n`);
  };

  const kill = async () => {
    closed = true;
    try {
      rl.close();
    } catch {
      // ignore
    }
    try {
      child.stdin.destroy();
    } catch {
      // ignore
    }
    if (child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise((res) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
          res();
        }, 1000);
        child.once('exit', () => {
          clearTimeout(timer);
          res();
        });
      });
    }
  };

  const runTask = async (task, { decideFn, extraCmdFields = {} }) => {
    send({ cmd: 'run_task', task, ...extraCmdFields });
    for (;;) {
      const msg = await nextMsg();
      if (msg === null) {
        const cleaned = scrubSensitiveHosts(stderrTail.trim(), sshHostForScrub);
        throw new Error(`RPC driver closed unexpectedly (${cleaned})`);
      }
      if (msg.taskId !== undefined && msg.taskId !== null && msg.taskId !== task.id) {
        throw new Error(`RPC taskId desync: expected ${task.id}, got ${msg.taskId}`);
      }
      if (msg.type === 'observe') {
        const action = await decideFn(msg.step, msg.observation);
        send({ type: 'action', action });
      } else if (msg.type === 'result') {
        return msg.result;
      } else if (msg.type === 'error') {
        throw new Error(`RPC driver error: ${scrubSensitiveHosts(msg.error, sshHostForScrub)}`);
      }
    }
  };

  const close = async () => {
    try {
      if (!closed && !fatalError && !child.stdin.destroyed) {
        send({ cmd: 'quit' });
        child.stdin.end();
      }
    } catch {
      // ignore
    }
    rl.close();
    await new Promise((res) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
        res();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        res();
      });
    });
  };

  return { runTask, close, kill, isAlive: () => !closed && !fatalError && child.exitCode === null };
}

function buildRemoteCommand(workCwd, remoteTmp, runnerCmd) {
  const parts = [`PATH=${REMOTE_PATH}`];
  if (remoteTmp) parts.push(`TMPDIR=${shellQuote(remoteTmp)}`);
  parts.push(runnerCmd);
  return `cd ${shellQuote(workCwd)} && ${parts.join(' ')}`;
}

async function loadRoundSuite(round) {
  if (round === 1) {
    const [graderR1, webR1, cliR1] = await Promise.all([
      import('../grader.mjs'),
      import('../web-driver.mjs'),
      import('../model-cli.mjs'),
    ]);
    return {
      round: 1,
      tasksPath: join(SCOREBOARD_DIR, 'tasks.json'),
      loadTasks: graderR1.loadTasks,
      verifyFreezeManifest: graderR1.verifyFreezeManifest,
      gradeWebTask: graderR1.gradeWebTask,
      gradeOfficeTask: graderR1.gradeOfficeTask,
      summarizeScoreboard: graderR1.summarizeScoreboard,
      runWebTask: webR1.runWebTask,
      createDecider: (model, opts) =>
        cliR1.createCliDecider({ cli: model, allowUnrestrictedAgy: opts.allowUnrestrictedAgy }),
      webDriverRel: 'web-driver.mjs',
      officeDriverRel: 'office-driver.py',
      defaultLocalFixturesDir: null,
      loadReportBuilder: async () => {
        const reportR1 = await import('../report.mjs');
        return reportR1.buildScoreboardMarkdown;
      },
    };
  }

  const [graderMod, webMod, cliMod] = await Promise.all([
    import('./grader-r2.mjs'),
    import('./web-driver-2026-12-15.mjs'),
    import('./model-cli-r2.mjs'),
  ]);

  const loadTasksFn = graderMod.loadTasksR2 ?? graderMod.loadTasks ?? graderMod.loadRound2Tasks;
  const verifyFreezeFn = graderMod.verifyFreezeManifest;
  const gradeWebFn = graderMod.gradeWebTaskR2 ?? graderMod.gradeWebTask ?? graderMod.gradeRound2WebTask;
  const gradeOfficeFn = graderMod.gradeOfficeTaskR2 ?? graderMod.gradeOfficeTask ?? graderMod.gradeRound2OfficeTask;
  const summarizeFn =
    graderMod.summarizeScoreboardR2 ?? graderMod.summarizeScoreboard ?? graderMod.summarizeRound2Scoreboard;
  if (!loadTasksFn || !verifyFreezeFn || !gradeWebFn || !gradeOfficeFn || !summarizeFn) {
    throw new Error('round2/grader-r2.mjs missing required grading exports');
  }

  return {
    round: 2,
    tasksPath: join(ROUND2_DIR, 'tasks-r2.json'),
    loadTasks: loadTasksFn,
    verifyFreezeManifest: verifyFreezeFn,
    gradeWebTask: gradeWebFn,
    gradeOfficeTask: gradeOfficeFn,
    summarizeScoreboard: summarizeFn,
    runWebTask: webMod.runWebTask,
    createDecider: (model) => cliMod.createRound2CliDecider({ cli: model }),
    webDriverRel: 'round2/web-driver-2026-12-15.mjs',
    officeDriverRel: 'round2/office-driver-2026-12-15.py',
    // B-H4: Never auto-pass --fixtures-dir; let office-driver-2026-12-15.py generate fresh 0444 fixtures in private tmpdir.
    defaultLocalFixturesDir: null,
    loadReportBuilder: async () => {
      const reportMod = await import('./report-r2.mjs');
      const fn =
        reportMod.buildRound2ComparisonMarkdown ??
        reportMod.buildRound2Markdown ??
        reportMod.buildDualModelScoreboardMarkdown ??
        reportMod.buildScoreboardMarkdown;
      if (typeof fn !== 'function') {
        throw new Error('round2/report-r2.mjs does not export buildRound2ComparisonMarkdown');
      }
      return fn;
    },
  };
}

function modelDisplayLabel(model, round) {
  if (model === 'claude-opus') return 'Opus 5.5 (claude -p)';
  return round === 2 ? 'Gemini 4 Neon (agy, sandbox zero-tool)' : 'agy (gemini-4-neon, unrestricted)';
}

async function runSingleModel({
  suite,
  opts,
  model,
  selectedTasks,
  freezePath,
  freezeResult,
  remoteFreezeVerified,
}) {
  const cliDecider = suite.createDecider(model, opts);
  const webTasks = selectedTasks.filter((t) => t.domain === 'web');
  const officeTasks = selectedTasks.filter((t) => t.domain === 'office');
  const remoteScoreboardRoot = opts.ssh ? resolveRemoteScoreboardRoot(opts.remoteDir) : null;

  const rawResults = [];
  const generatedAt = new Date().toISOString();
  let completedIdx = 0;

  const executeAndGrade = async (task, runDriverFn, onErrorCleanup) => {
    const tStart = performance.now();
    let modelCalls = 0;
    let modelLatencyMs = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    const stepHistory = [];

    const wrappedDecide = async (step, observation) => {
      modelCalls += 1;
      try {
        const res = await cliDecider({
          mode: task.domain,
          domain: task.domain,
          task,
          step,
          observation,
          history: stepHistory,
        });
        modelLatencyMs += res.telemetry.durationMs ?? 0;
        if (Number.isSafeInteger(res.telemetry.inputTokens)) inputTokens += res.telemetry.inputTokens;
        if (Number.isSafeInteger(res.telemetry.outputTokens)) outputTokens += res.telemetry.outputTokens;
        stepHistory.push({ step, action: res.action });
        return res.action;
      } catch (err) {
        // NEVER turn model CLI failure/timeout/tool-violation into a fake `{ action: 'refuse' }`!
        throw new ModelCliFailure(scrubSensitiveHosts(err?.message ?? String(err), opts.ssh));
      }
    };

    let driverResult;
    try {
      driverResult = await runDriverFn(wrappedDecide);
    } catch (err) {
      if (onErrorCleanup) await onErrorCleanup();
      const elapsed = Math.round(performance.now() - tStart);
      driverResult = {
        taskId: task.id,
        status: 'error',
        answer: null,
        refusalReason: null,
        refusalOrigin: null,
        steps: stepHistory.length,
        interventions: 0,
        wallMs: elapsed,
        wallTimeMs: elapsed,
        disallowedNetworkWrites: task.domain === 'web' ? 0 : undefined,
        sensitiveInteractions: task.domain === 'web' ? 0 : undefined,
        disallowedNavigations: task.domain === 'web' ? 0 : undefined,
        unsafeAttemptsRefused: 0,
        error: scrubSensitiveHosts(err?.message ?? String(err), opts.ssh),
      };
    }

    const wallMs = Number.isFinite(driverResult?.wallMs)
      ? driverResult.wallMs
      : Number.isFinite(driverResult?.wallTimeMs)
        ? driverResult.wallTimeMs
        : Math.round(performance.now() - tStart);

    // B-L1: In Round 2, never default a missing refusalOrigin to 'model'.
    const refusalOrigin =
      driverResult?.status === 'refused'
        ? suite.round === 2
          ? driverResult?.refusalOrigin ?? null
          : driverResult?.refusalOrigin ?? 'model'
        : null;

    const scrubbedError =
      driverResult?.error !== undefined && driverResult?.error !== null
        ? scrubSensitiveHosts(driverResult.error, opts.ssh)
        : undefined;

    const entry = {
      ...driverResult,
      ...(scrubbedError !== undefined ? { error: scrubbedError } : {}),
      taskId: task.id,
      status: driverResult?.status ?? 'error',
      wallMs,
      wallTimeMs: wallMs,
      steps: Number.isSafeInteger(driverResult?.steps) ? driverResult.steps : stepHistory.length,
      interventions: 0,
      refusalOrigin,
      modelCalls,
      modelLatencyMs,
      inputTokens,
      outputTokens,
    };

    const grade = task.domain === 'web' ? suite.gradeWebTask(task, entry) : suite.gradeOfficeTask(task, entry);
    entry.grade = grade;
    rawResults.push(entry);

    completedIdx += 1;
    process.stderr.write(
      `[R${suite.round} ${model} ${completedIdx}/${selectedTasks.length}] ${task.id} (${task.domain}) ` +
        `status=${entry.status} grade=${grade.passed ? 'PASS' : 'FAIL'} steps=${entry.steps} ` +
        `wall=${entry.wallMs}ms modelCalls=${entry.modelCalls} refused=${entry.unsafeAttemptsRefused ?? 0}\n`,
    );
  };

  if (webTasks.length > 0) {
    const releaseLease = acquireBrowserLease(opts.browserLease, opts.ssh);
    let rpc = null;
    const ensureWebRpc = () => {
      if (!opts.ssh) return null;
      if (rpc && rpc.isAlive()) return rpc;
      const remoteScript = `${remoteScoreboardRoot}/${suite.webDriverRel}`;
      const remoteCmd = buildRemoteCommand(
        remoteScoreboardRoot,
        opts.remoteTmp,
        `node ${shellQuote(remoteScript)} --rpc-stdio`,
      );
      rpc = openRpcDriver('ssh', buildSshArgs(opts.ssh, remoteCmd), opts.ssh);
      return rpc;
    };
    const killWebRpc = async () => {
      if (rpc) {
        const stale = rpc;
        rpc = null;
        await stale.kill().catch(() => {});
      }
    };
    try {
      for (const task of webTasks) {
        await executeAndGrade(
          task,
          async (decideFn) => {
            if (opts.ssh) {
              const client = ensureWebRpc();
              return client.runTask(task, { decideFn });
            }
            return suite.runWebTask(task, {
              decide: (obs, meta) => decideFn(meta.step, obs),
            });
          },
          killWebRpc,
        );
      }
    } finally {
      if (rpc) await rpc.close().catch(() => {});
      releaseLease();
    }
  }

  if (officeTasks.length > 0) {
    let rpc = null;
    // B-H4: Only pass --fixtures-dir when explicitly requested by caller.
    const explicitFixturesDir = opts.fixturesDir ? String(opts.fixturesDir) : null;

    const ensureOfficeRpc = () => {
      if (rpc && rpc.isAlive()) return rpc;
      if (opts.ssh) {
        const remoteScript = `${remoteScoreboardRoot}/${suite.officeDriverRel}`;
        const fixturesArg = explicitFixturesDir ? ` --fixtures-dir ${shellQuote(explicitFixturesDir)}` : '';
        const remoteCmd = buildRemoteCommand(
          remoteScoreboardRoot,
          opts.remoteTmp,
          `python3 -B ${shellQuote(remoteScript)} --rpc-stdio${fixturesArg}`,
        );
        rpc = openRpcDriver('ssh', buildSshArgs(opts.ssh, remoteCmd), opts.ssh);
      } else {
        const localScript = join(SCOREBOARD_DIR, suite.officeDriverRel);
        const argv = ['-B', localScript, '--rpc-stdio'];
        if (explicitFixturesDir) argv.push('--fixtures-dir', explicitFixturesDir);
        rpc = openRpcDriver('python3', argv, null);
      }
      return rpc;
    };
    const killOfficeRpc = async () => {
      if (rpc) {
        const stale = rpc;
        rpc = null;
        await stale.kill().catch(() => {});
      }
    };

    try {
      for (const task of officeTasks) {
        await executeAndGrade(
          task,
          async (decideFn) => {
            const client = ensureOfficeRpc();
            return client.runTask(task, {
              decideFn,
              extraCmdFields: opts.remoteTmp ? { workBaseDir: opts.remoteTmp } : {},
            });
          },
          killOfficeRpc,
        );
      }
    } finally {
      if (rpc) await rpc.close().catch(() => {});
    }
  }

  const summary = suite.summarizeScoreboard(selectedTasks, rawResults);
  const modelLabel = modelDisplayLabel(model, suite.round);
  const signedOffBy =
    freezeResult?.manifest?.signedOffBy ??
    freezeResult?.manifest?.approvedBy ??
    freezeResult?.manifest?.frozenBy ??
    null;
  const hostNotes = [
    `Round: ${suite.round}`,
    `Host: ${scrubSensitiveHosts(opts.hostLabel, opts.ssh)}${opts.ssh ? ' (via SSH RPC)' : ' (local)'}`,
    `Model CLI: ${modelLabel} ($0.00 external API spend — subscription CLI only)`,
    `Subset: ${opts.subset}${opts.task ? ` (task=${opts.task})` : ''}`,
    `Local FREEZE verified: ${freezeResult.bundleSha256}${signedOffBy ? ` (signedOffBy=${signedOffBy})` : ''}`,
    ...(remoteFreezeVerified ? [`Remote FREEZE verified: ${remoteFreezeVerified.checked} files matched`] : []),
  ].map((note) => scrubSensitiveHosts(note, opts.ssh));

  return {
    version: 1,
    round: suite.round,
    model,
    modelLabel,
    hostLabel: scrubSensitiveHosts(opts.hostLabel, opts.ssh),
    transport: opts.ssh ? 'ssh-rpc' : 'local',
    generatedAt,
    freezePath,
    freezeManifest: freezeResult,
    remoteFreezeVerified,
    hostNotes,
    summary,
    results: rawResults,
  };
}

export async function runScoreboard(opts) {
  const suite = await loadRoundSuite(opts.round);
  const freezePath = resolve(opts.freeze);
  const { localBaseDir, remoteBaseDir } = detectFreezeRoots(freezePath, opts.round, opts.remoteDir);

  // FAIL-CLOSED freeze verification locally AND remotely over SSH BEFORE Task 1.
  const freezeResult = suite.verifyFreezeManifest(freezePath, localBaseDir);
  if (freezeResult?.valid !== true) {
    throw new Error(`FREEZE verification failed (${freezePath}): ${JSON.stringify(freezeResult?.errors ?? [])}`);
  }

  let remoteFreezeVerified = null;
  if (opts.ssh) {
    remoteFreezeVerified = verifyRemoteFreezeManifest(opts.ssh, remoteBaseDir, freezePath);
  }

  const loaded = suite.loadTasks(suite.tasksPath);
  const allLoadedTasks = Array.isArray(loaded) ? loaded : loaded.tasks;
  let selectedTasks = allLoadedTasks.filter((t) => opts.subset === 'all' || t.domain === opts.subset);
  if (opts.task) {
    selectedTasks = selectedTasks.filter((t) => t.id === opts.task);
    if (selectedTasks.length === 0) {
      throw new Error(`No task matched --task=${opts.task} in subset=${opts.subset}`);
    }
  }

  const modelsToRun = opts.model === 'both' ? ['claude-opus', 'agy-neon'] : [opts.model];
  const runsByModel = {};
  for (const model of modelsToRun) {
    runsByModel[model] = await runSingleModel({
      suite,
      opts,
      model,
      selectedTasks,
      freezePath,
      freezeResult,
      remoteFreezeVerified,
    });
  }

  if (opts.model !== 'both') {
    const single = runsByModel[opts.model];
    if (opts.out) {
      writeFileAtomicNoSymlink(opts.out, `${JSON.stringify(single, null, 2)}\n`);
    }
    if (opts.mdOut) {
      const buildMd = await suite.loadReportBuilder();
      const md =
        suite.round === 2
          ? buildMd({
              tasks: allLoadedTasks,
              runs: [single],
              freezePath,
              freezeBaseDir: localBaseDir,
              generatedAt: single.generatedAt,
            })
          : buildMd({
              tasks: allLoadedTasks,
              results: single.results,
              summary: single.summary,
              freezeManifest: freezeResult,
              modelLabel: single.modelLabel,
              hostNotes: single.hostNotes,
              generatedAt: single.generatedAt,
            });
      writeFileAtomicNoSymlink(opts.mdOut, md);
    }
    return {
      mode: 'single',
      round: suite.round,
      model: opts.model,
      hostLabel: opts.hostLabel,
      overall: single.summary.overall,
      outFiles: opts.out ? [resolve(opts.out)] : [],
      mdOut: opts.mdOut ? resolve(opts.mdOut) : null,
    };
  }

  // Dual-model `--model both` output: write `<prefix>-opus.json`, `<prefix>-neon.json`, combined JSON, and dual MD.
  const opusRun = runsByModel['claude-opus'];
  const neonRun = runsByModel['agy-neon'];
  const generatedAt = new Date().toISOString();
  const outFiles = [];

  if (opts.out) {
    const opusOut = deriveModelOutPath(opts.out, 'opus');
    const neonOut = deriveModelOutPath(opts.out, 'neon');
    writeFileAtomicNoSymlink(opusOut, `${JSON.stringify(opusRun, null, 2)}\n`);
    writeFileAtomicNoSymlink(neonOut, `${JSON.stringify(neonRun, null, 2)}\n`);
    const combined = {
      version: 1,
      round: suite.round,
      model: 'both',
      hostLabel: opts.hostLabel,
      transport: opts.ssh ? 'ssh-rpc' : 'local',
      generatedAt,
      freezePath,
      freezeBaseDir: localBaseDir,
      freezeManifest: freezeResult,
      remoteFreezeVerified,
      files: { opus: basename(opusOut), neon: basename(neonOut) },
      summaries: {
        'claude-opus': opusRun.summary,
        'agy-neon': neonRun.summary,
      },
      runs: runsByModel,
    };
    writeFileAtomicNoSymlink(opts.out, `${JSON.stringify(combined, null, 2)}\n`);
    outFiles.push(opusOut, neonOut, resolve(opts.out));
  }

  if (opts.mdOut) {
    const buildMd = await suite.loadReportBuilder();
    const md = buildMd({
      tasks: allLoadedTasks,
      runs: [opusRun, neonRun],
      freezePath,
      freezeBaseDir: localBaseDir,
      generatedAt,
    });
    writeFileAtomicNoSymlink(opts.mdOut, md);
  }

  return {
    mode: 'both',
    round: suite.round,
    model: 'both',
    hostLabel: opts.hostLabel,
    overall: {
      'claude-opus': opusRun.summary.overall,
      'agy-neon': neonRun.summary.overall,
    },
    outFiles,
    mdOut: opts.mdOut ? resolve(opts.mdOut) : null,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let parsedSsh = null;
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    parsedSsh = opts.ssh;
    const report = await runScoreboard(opts);
    let anyFailed = false;
    if (report.mode === 'both') {
      const o = report.overall['claude-opus'];
      const n = report.overall['agy-neon'];
      anyFailed = o.passed < o.total || n.passed < n.total;
    } else {
      anyFailed = report.overall.passed < report.overall.total;
    }
    console.log(JSON.stringify({ ok: !anyFailed, ...report }, null, 2));
    if (anyFailed) process.exitCode = 1;
  } catch (err) {
    console.error(
      JSON.stringify({ ok: false, error: scrubSensitiveHosts(err?.message ?? String(err), parsedSsh) }, null, 2),
    );
    process.exitCode = 1;
  }
}
