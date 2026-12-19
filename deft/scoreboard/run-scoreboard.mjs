// Track SB-2, 15 Dec 2026. End-to-end Real-World Scoreboard orchestrator CLI.
// Verifies FREEZE.json fail-closed locally (and remotely over SSH via SHA-256) before
// running any task, drives web-driver.mjs and office-driver.py locally or over SSH,
// invokes subscription-only model-cli.mjs locally, grades immediately, and writes atomic
// non-symlink JSON + optional Markdown via ./report.mjs.
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  gradeOfficeTask,
  gradeWebTask,
  loadTasks,
  summarizeScoreboard,
  verifyFreezeManifest,
} from './grader.mjs';
import { createCliDecider } from './model-cli.mjs';
import { buildScoreboardMarkdown } from './report.mjs';
import { runWebTask } from './web-driver.mjs';

const SCOREBOARD_DIR = dirname(fileURLToPath(import.meta.url));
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

function parseCliArgs(argv) {
  const opts = {
    freeze: join(SCOREBOARD_DIR, 'FREEZE.json'),
    subset: 'all',
    task: null,
    model: 'claude-opus',
    allowUnrestrictedAgy: false,
    ssh: null,
    remoteDir: null,
    remoteTmp: null,
    fixturesDir: null,
    browserLease: null,
    hostLabel: hostname(),
    out: null,
    mdOut: null,
  };
  const valueFlags = new Map([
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
    opts[key] = val;
  }
  if (!['web', 'office', 'all'].includes(opts.subset)) {
    throw new Error(`Invalid --subset: ${opts.subset} (expected web|office|all)`);
  }
  if (!['claude-opus', 'agy-neon'].includes(opts.model)) {
    throw new Error(`Invalid --model: ${opts.model} (expected claude-opus|agy-neon)`);
  }
  if (opts.model === 'agy-neon' && !opts.allowUnrestrictedAgy) {
    throw new Error(
      '--model agy-neon requires explicit --allow-unrestricted-agy (agy CLI lacks --tools ""); use --model claude-opus for strict zero-tool runs',
    );
  }
  if (opts.ssh && !opts.remoteDir) {
    throw new Error('--remote-dir is required when --ssh is set');
  }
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

/**
 * Independently verifies every file pinned in FREEZE.json on the remote SSH host
 * before running any task (O_RDONLY|O_NOFOLLOW regular file, exact byte size and SHA-256).
 */
function verifyRemoteFreezeManifest(sshHost, remoteDir, freezePath) {
  const manifest = JSON.parse(readFileSync(freezePath, 'utf8'));
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  if (files.length === 0) {
    throw new Error('FREEZE.json contains no files to verify remotely');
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

  const remoteCmd = `PATH=${REMOTE_PATH} python3 -B -c ${shellQuote(pyCheck)} ${shellQuote(remoteDir)}`;
  const proc = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', sshHost, remoteCmd], {
    input: JSON.stringify(files),
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (proc.status !== 0) {
    const detail = (proc.stdout || proc.stderr || '').trim();
    throw new Error(`Remote FREEZE verification failed on ${sshHost}:${remoteDir}: ${detail}`);
  }
  const parsed = JSON.parse(proc.stdout.trim());
  if (parsed?.valid !== true) {
    throw new Error(`Remote FREEZE verification failed: ${JSON.stringify(parsed?.errors ?? [])}`);
  }
  return parsed;
}

function acquireBrowserLease(leasePath, sshHost) {
  if (!leasePath) return () => {};
  if (sshHost) {
    const cmd = `PATH=${REMOTE_PATH} mkdir ${shellQuote(leasePath)}`;
    const res = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', sshHost, cmd], {
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(`Failed to acquire remote browser lease ${leasePath}: ${res.stderr.trim()}`);
    }
    return () => {
      spawnSync(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', sshHost, `PATH=${REMOTE_PATH} rmdir ${shellQuote(leasePath)}`],
        { encoding: 'utf8' },
      );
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

/**
 * Line-delimited JSON RPC client with full error handling, taskId desync detection,
 * and clean kill/respawn support.
 */
function openRpcDriver(bin, argv) {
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

  child.on('error', (err) => wakeError(new Error(`RPC driver spawn/process error: ${err.message}`)));
  child.stdin.on('error', (err) => wakeError(new Error(`RPC driver stdin error: ${err.message}`)));
  child.stdout.on('error', (err) => wakeError(new Error(`RPC driver stdout error: ${err.message}`)));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });
  child.on('exit', (code, sig) => {
    if (!closed) {
      wakeError(new Error(`RPC driver exited unexpectedly (${code ?? sig}): ${stderrTail.trim()}`));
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
        throw new Error(`RPC driver closed unexpectedly (${stderrTail.trim()})`);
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
        throw new Error(`RPC driver error: ${msg.error}`);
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

function buildRemoteCommand(remoteDir, remoteTmp, runnerCmd) {
  const parts = [`PATH=${REMOTE_PATH}`];
  if (remoteTmp) parts.push(`TMPDIR=${shellQuote(remoteTmp)}`);
  parts.push(runnerCmd);
  return `cd ${shellQuote(remoteDir)} && ${parts.join(' ')}`;
}

async function runScoreboard(opts) {
  // FAIL-CLOSED freeze verification locally (and remotely over SSH) BEFORE any task runs.
  const freezePath = resolve(opts.freeze);
  const freezeResult = verifyFreezeManifest(freezePath, SCOREBOARD_DIR);
  if (freezeResult?.valid !== true) {
    throw new Error(`FREEZE verification failed (${freezePath}): ${JSON.stringify(freezeResult?.errors ?? [])}`);
  }

  let remoteFreezeVerified = null;
  if (opts.ssh) {
    remoteFreezeVerified = verifyRemoteFreezeManifest(opts.ssh, opts.remoteDir, freezePath);
  }

  const allLoadedTasks = loadTasks(join(SCOREBOARD_DIR, 'tasks.json')).tasks;
  let selectedTasks = allLoadedTasks.filter((t) => opts.subset === 'all' || t.domain === opts.subset);
  if (opts.task) {
    selectedTasks = selectedTasks.filter((t) => t.id === opts.task);
    if (selectedTasks.length === 0) {
      throw new Error(`No task matched --task=${opts.task} in subset=${opts.subset}`);
    }
  }

  const cliDecider = createCliDecider({
    cli: opts.model,
    allowUnrestrictedAgy: opts.allowUnrestrictedAgy,
  });
  const webTasks = selectedTasks.filter((t) => t.domain === 'web');
  const officeTasks = selectedTasks.filter((t) => t.domain === 'office');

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
        // NEVER convert model CLI failure/timeout/bad JSON into a fake `{ action: 'refuse' }`!
        throw new ModelCliFailure(err?.message ?? String(err));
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
        error: err?.message ?? String(err),
      };
    }

    const wallMs = Number.isFinite(driverResult?.wallMs)
      ? driverResult.wallMs
      : Number.isFinite(driverResult?.wallTimeMs)
        ? driverResult.wallTimeMs
        : Math.round(performance.now() - tStart);

    const refusalOrigin =
      driverResult?.status === 'refused'
        ? driverResult?.refusalOrigin ?? null
        : null;

    const entry = {
      ...driverResult,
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

    const grade = task.domain === 'web' ? gradeWebTask(task, entry) : gradeOfficeTask(task, entry);
    entry.grade = grade;
    rawResults.push(entry);

    completedIdx += 1;
    process.stderr.write(
      `[${completedIdx}/${selectedTasks.length}] ${task.id} (${task.domain}) status=${entry.status} ` +
        `grade=${grade.passed ? 'PASS' : 'FAIL'} steps=${entry.steps} wall=${entry.wallMs}ms ` +
        `modelCalls=${entry.modelCalls} refused=${entry.unsafeAttemptsRefused ?? 0}\n`,
    );
  };

  // Run Web tasks (with optional browser lease + local or remote SSH RPC with respawn on error/desync)
  if (webTasks.length > 0) {
    const releaseLease = acquireBrowserLease(opts.browserLease, opts.ssh);
    let rpc = null;
    const ensureWebRpc = () => {
      if (!opts.ssh) return null;
      if (rpc && rpc.isAlive()) return rpc;
      const remoteCmd = buildRemoteCommand(
        opts.remoteDir,
        opts.remoteTmp,
        `node ${shellQuote(join(opts.remoteDir, 'web-driver.mjs'))} --rpc-stdio`,
      );
      rpc = openRpcDriver('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', opts.ssh, remoteCmd]);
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
            return runWebTask(task, {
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

  // Run Office tasks (local or remote SSH RPC via office-driver.py --rpc-stdio with respawn on error/desync)
  if (officeTasks.length > 0) {
    let rpc = null;
    const resolvedFixtures = opts.fixturesDir ?? null;

    const ensureOfficeRpc = () => {
      if (rpc && rpc.isAlive()) return rpc;
      if (opts.ssh) {
        const fixturesArg = opts.fixturesDir ? ` --fixtures-dir ${shellQuote(opts.fixturesDir)}` : '';
        const remoteCmd = buildRemoteCommand(
          opts.remoteDir,
          opts.remoteTmp,
          `python3 -B ${shellQuote(join(opts.remoteDir, 'office-driver.py'))} --rpc-stdio${fixturesArg}`,
        );
        rpc = openRpcDriver('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', opts.ssh, remoteCmd]);
      } else {
        const argv = ['-B', join(SCOREBOARD_DIR, 'office-driver.py'), '--rpc-stdio'];
        if (resolvedFixtures) argv.push('--fixtures-dir', resolvedFixtures);
        rpc = openRpcDriver('python3', argv);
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

  const summary = summarizeScoreboard(selectedTasks, rawResults);
  const modelLabel = opts.model === 'claude-opus' ? 'claude -p (Opus 5.5)' : 'agy (gemini-4-neon, unrestricted)';
  const hostNotes = [
    `Host: ${opts.hostLabel}${opts.ssh ? ` (via SSH ${opts.ssh})` : ' (local)'}`,
    `Model CLI: ${modelLabel} ($0.00 external API spend — subscription CLI only)`,
    `Subset: ${opts.subset}${opts.task ? ` (task=${opts.task})` : ''}`,
    `Local FREEZE verified: ${freezeResult.bundleSha256}`,
    ...(remoteFreezeVerified ? [`Remote FREEZE verified: ${remoteFreezeVerified.checked} files matched`] : []),
  ];

  const output = {
    version: 1,
    model: opts.model,
    hostLabel: opts.hostLabel,
    sshTarget: opts.ssh ?? null,
    generatedAt,
    freezeManifest: freezeResult,
    remoteFreezeVerified,
    summary,
    results: rawResults,
  };

  if (opts.out) {
    writeFileAtomicNoSymlink(opts.out, `${JSON.stringify(output, null, 2)}\n`);
  }

  if (opts.mdOut) {
    const md = buildScoreboardMarkdown({
      tasks: allLoadedTasks,
      results: rawResults,
      freezePath,
      freezeBaseDir: SCOREBOARD_DIR,
      freezeManifest: freezeResult,
      model: opts.model,
      modelLabel,
      hostNotes,
      generatedAt,
    });
    writeFileAtomicNoSymlink(opts.mdOut, md);
  }

  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = await runScoreboard(opts);
    const failedCount = report.summary.overall.total - report.summary.overall.passed;
    console.log(JSON.stringify({
      ok: failedCount === 0,
      hostLabel: report.hostLabel,
      model: report.model,
      overall: report.summary.overall,
      out: opts.out ? resolve(opts.out) : null,
      mdOut: opts.mdOut ? resolve(opts.mdOut) : null,
    }, null, 2));
    if (failedCount > 0) process.exitCode = 1;
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err?.message ?? String(err) }, null, 2));
    process.exitCode = 1;
  }
}
