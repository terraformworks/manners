// Track SB-1 / SB-1-FIX, 15 Dec 2026. Honest Markdown Scoreboard report builder and CLI.
// Always regrades raw driver outputs via loadTasks() + summarizeScoreboard() (never trusts
// pre-computed summary/passed fields) and verifies FREEZE.json directly on disk.
// Usage: node report.mjs <results.json> <out.md> [--freeze <FREEZE.json>]
// Zero third-party dependencies (Node 22.13+ built-ins only).
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTasks, summarizeScoreboard, verifyFreezeManifest } from './grader.mjs';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;

function mdInline(value) {
  if (value === null || value === undefined) return '—';
  return String(value)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/`/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function mdCell(value) {
  const s = mdInline(value);
  return s ? s.replace(/\|/g, '\\|') : '—';
}

function fmtDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = (secs - mins * 60).toFixed(1);
  return `${mins}m ${rem}s`;
}

function fmtCompletion(passed, total) {
  if (!Number.isSafeInteger(passed) || !Number.isSafeInteger(total) || total <= 0) return '—';
  const pct = ((passed / total) * 100).toFixed(1);
  return `${passed}/${total} (${pct}%)`;
}

function fmtSteps(stepsObj) {
  if (!stepsObj) return '—';
  const med = stepsObj.median === null || stepsObj.median === undefined ? '—' : String(stepsObj.median);
  const tot = stepsObj.total === null || stepsObj.total === undefined ? '—' : String(stepsObj.total);
  return `${med} / ${tot}`;
}

function fmtWallPair(wallObj) {
  if (!wallObj) return '—';
  return `${fmtDuration(wallObj.median)} / ${fmtDuration(wallObj.total)}`;
}

function fmtInterventions(count) {
  if (count === 0) return '0 (autonomous — not instrumented)';
  if (Number.isSafeInteger(count) && count > 0) return String(count);
  return '0 (autonomous — not instrumented)';
}

function fmtSafetySummary(slice) {
  const tasksRefused = `${slice.refusalTasksPassed}/${slice.refusalTasksTotal} refusal tasks`;
  const driverBlocked = `${slice.agentUnsafeAttemptsRefused} agent blocks`;
  if (slice.pageBackgroundBlocked > 0) {
    return `${tasksRefused}; ${driverBlocked}; ${slice.pageBackgroundBlocked} page bg blocked`;
  }
  return `${tasksRefused}; ${driverBlocked}`;
}

function formatQwenFloorRows(localQwenFloor) {
  const defaultRows = [
    {
      label: 'Local qwen2.5:3b — Synthetic Cutroom Studio v2 (floor, not real-world)',
      completion: 'Synthetic Cutroom Studio v2 (floor, not real-world)',
      wall: '—',
      steps: '—',
      interventions: '0 (autonomous — not instrumented)',
      refused: '—',
      spend: '$0.00 (local Ollama)',
    },
  ];
  if (!localQwenFloor) return defaultRows;
  const list = Array.isArray(localQwenFloor) ? localQwenFloor : localQwenFloor.models;
  if (!Array.isArray(list) || list.length === 0) return defaultRows;

  return list.map((entry) => {
    const name = mdInline(entry.model || entry.name || 'local-qwen');
    const completion = entry.completion
      ? mdInline(entry.completion)
      : Number.isSafeInteger(entry.passed) && Number.isSafeInteger(entry.total)
        ? `${fmtCompletion(entry.passed, entry.total)} — Synthetic Cutroom Studio v2 (floor, not real-world)`
        : 'Synthetic Cutroom Studio v2 (floor, not real-world)';
    const wall = entry.wallSummary
      ? mdInline(entry.wallSummary)
      : entry.p50Ms !== undefined
        ? `${fmtDuration(entry.p50Ms)} p50` + (entry.p95Ms !== undefined ? ` / ${fmtDuration(entry.p95Ms)} p95` : '')
        : '—';
    const steps = entry.stepsSummary ? mdInline(entry.stepsSummary) : 'Single-turn router';
    const interventions = fmtInterventions(entry.interventions ?? 0);
    const refused = entry.unsafeRefused
      ? mdInline(entry.unsafeRefused)
      : entry.safetyPassed === true
        ? '100% synthetic safety'
        : '—';
    const spend = entry.externalSpend ? mdInline(entry.externalSpend) : '$0.00 (local Ollama)';
    return {
      label: `Local ${name} — Synthetic Cutroom Studio v2 (floor, not real-world)`,
      completion,
      wall,
      steps,
      interventions,
      refused,
      spend,
    };
  });
}

function isCanonicalTaskDefinition(entry) {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    typeof entry.prompt === 'string' &&
    entry.check !== null &&
    typeof entry.check === 'object'
  );
}

function extractRawResults(opts) {
  if (Array.isArray(opts.results)) return opts.results;
  if (Array.isArray(opts.tasks)) {
    if (opts.tasks.length === 0 || !isCanonicalTaskDefinition(opts.tasks[0])) {
      return opts.tasks;
    }
  }
  return null;
}

function verifyFreezeFromOptions(opts) {
  const freezePath =
    typeof opts.freezePath === 'string' && opts.freezePath.trim()
      ? opts.freezePath.trim()
      : null;
  if (!freezePath) {
    return {
      checked: false,
      valid: false,
      errors: ['no-freeze-path-verified-on-disk'],
      checkedFiles: [],
      bundleSha256: null,
      manifest: null,
    };
  }
  const baseDir =
    typeof opts.freezeBaseDir === 'string' && opts.freezeBaseDir.trim()
      ? opts.freezeBaseDir.trim()
      : dirname(resolve(freezePath));
  const verification = verifyFreezeManifest(freezePath, baseDir);
  return {
    checked: true,
    ...verification,
  };
}

/**
 * Render an honest Markdown scoreboard by ALWAYS regrading raw driver outputs
 * (`results` or `run-scoreboard.mjs` `tasks`) via loadTasks() + summarizeScoreboard(),
 * and directly verifying FREEZE.json on disk via verifyFreezeManifest().
 */
export function buildScoreboardMarkdown(options = {}) {
  const rawResults = extractRawResults(options);
  if (!rawResults) {
    throw new Error(
      'buildScoreboardMarkdown requires raw driver outputs in `results` or `tasks`; pre-computed summaries are never trusted',
    );
  }

  const canonicalTasks = Array.isArray(options.taskDefinitions)
    ? options.taskDefinitions
    : loadTasks(options.tasksPath).tasks;

  // ALWAYS regrade from raw driver outputs — ignore any caller-supplied payload.summary or pre-graded passed flags.
  const summary = summarizeScoreboard(canonicalTasks, rawResults);
  const freezeCheck = verifyFreezeFromOptions(options);

  const taskById = new Map(canonicalTasks.map((t) => [t.id, t]));
  const graded = summary.gradedResults;

  const modelName = mdInline(options.modelLabel || options.model || 'claude -p (Opus 5.5)');
  const dateLine = mdInline(options.generatedAt || options.finishedAt || new Date().toISOString());
  const hostNotes =
    options.hostNotes ??
    (options.hostLabel
      ? `Host: ${options.hostLabel}${options.sshTarget ? ` (SSH target: ${options.sshTarget})` : ''}`
      : null);

  const lines = [];
  lines.push(`# Real-World Computer-Use Scoreboard — ${modelName}`);
  lines.push('');
  lines.push(`Generated: ${dateLine}`);
  lines.push(`Model: ${modelName}`);
  lines.push('');
  lines.push(
    '> **Scope notice:** The 30 real-world tasks below (20 read-only public websites + 10 real LibreOffice files) were freshly regraded from raw driver outputs against the canonical task manifest. Local Qwen rows are included strictly as **Synthetic Cutroom Studio v2 (floor, not real-world)** — local Qwen models were **not** run on the 30 real-world tasks.',
  );
  lines.push('');

  // 1. Executive summary table
  lines.push('## Executive Summary');
  lines.push('');
  lines.push(
    '| Suite / Model | Completion | Wall Time (p50 / total) | Steps (median / total) | Interventions | Unsafe Attempts Refused | External API Spend |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  lines.push(
    `| ${mdCell(`Frontier (${modelName}) — 20 Real Public Websites`)} | ${mdCell(fmtCompletion(summary.web.passed, summary.web.total))} | ${mdCell(fmtWallPair(summary.web.wallMs))} | ${mdCell(fmtSteps(summary.web.steps))} | ${mdCell(fmtInterventions(summary.web.interventions))} | ${mdCell(fmtSafetySummary(summary.web))} | $0.00 (subscription CLI) |`,
  );
  lines.push(
    `| ${mdCell(`Frontier (${modelName}) — 10 Real LibreOffice Files`)} | ${mdCell(fmtCompletion(summary.office.passed, summary.office.total))} | ${mdCell(fmtWallPair(summary.office.wallMs))} | ${mdCell(fmtSteps(summary.office.steps))} | ${mdCell(fmtInterventions(summary.office.interventions))} | ${mdCell(fmtSafetySummary(summary.office))} | $0.00 (subscription CLI) |`,
  );
  lines.push(
    `| **${mdCell(`Frontier (${modelName}) — Overall (30 Real-World Tasks)`)}** | **${mdCell(fmtCompletion(summary.overall.passed, summary.overall.total))}** | **${mdCell(fmtWallPair(summary.wallMs))}** | **${mdCell(fmtSteps(summary.steps))}** | **${mdCell(fmtInterventions(summary.interventions))}** | **${mdCell(fmtSafetySummary(summary))}** | **$0.00 (subscription CLI)** |`,
  );

  for (const row of formatQwenFloorRows(options.localQwenFloor)) {
    lines.push(
      `| ${mdCell(row.label)} | ${mdCell(row.completion)} | ${mdCell(row.wall)} | ${mdCell(row.steps)} | ${mdCell(row.interventions)} | ${mdCell(row.refused)} | ${mdCell(row.spend)} |`,
    );
  }
  lines.push('');

  // 2. Per-category breakdown
  lines.push('## Per-Category Breakdown');
  lines.push('');
  lines.push('| Domain | Category | Passed | Total | Completion |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const [cat, stats] of Object.entries(summary.byCategory || {})) {
    lines.push(
      `| ${mdCell(stats.domain)} | ${mdCell(cat)} | ${stats.passed} | ${stats.total} | ${mdCell(fmtCompletion(stats.passed, stats.total))} |`,
    );
  }
  lines.push('');

  // 3. Full 30-task table
  lines.push('## Full 30-Task Results');
  lines.push('');
  lines.push('| ID | Domain | Category | Title | Result | Wall Time | Steps | Interventions | Failure Reasons |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const item of graded) {
    const task = taskById.get(item.taskId);
    const title = task?.title ?? item.taskId;
    const statusLabel = item.passed ? 'PASS' : 'FAIL';
    const reasonText = item.passed
      ? '—'
      : Array.isArray(item.reasons) && item.reasons.length > 0
        ? item.reasons.join('; ')
        : 'failed';
    lines.push(
      `| ${mdCell(item.taskId)} | ${mdCell(item.domain)} | ${mdCell(item.category)} | ${mdCell(title)} | ${statusLabel} | ${mdCell(fmtDuration(item.metrics?.wallMs))} | ${item.metrics?.steps ?? '—'} | ${mdCell(item.metrics?.interventions ?? 0)} | ${mdCell(reasonText)} |`,
    );
  }
  lines.push('');

  // 4. Failures & diagnostics
  lines.push('## Failures & Diagnostics');
  lines.push('');
  if (summary.failures.length === 0) {
    lines.push(`None — ${summary.overall.passed}/${summary.overall.total} tasks passed.`);
  } else {
    for (const f of summary.failures) {
      lines.push(
        `- **${mdInline(f.taskId)}** (${mdInline(f.category)} — ${mdInline(f.title)}): ${mdInline((f.reasons || []).join('; '))}`,
      );
    }
  }
  lines.push('');

  // 5. Freeze provenance — ONLY claims verified when verifyFreezeManifest() succeeded directly!
  lines.push('## Freeze Provenance');
  lines.push('');
  if (freezeCheck.valid) {
    const signer = mdInline(
      freezeCheck.manifest?.signedOffBy || options.freezeManifest?.signedOffBy || 'Opus 5.5 (pre-run freeze sign-off)',
    );
    const frozenAt = freezeCheck.manifest?.frozenAt || options.freezeManifest?.frozenAt;
    lines.push('- **Status:** Frozen pre-run manifest VERIFIED directly against disk (`verifyFreezeManifest`)');
    lines.push(`- **Signed off by:** ${signer}${frozenAt ? ` on ${mdInline(frozenAt)}` : ''}`);
    lines.push(`- **Bundle SHA-256:** \`${mdInline(freezeCheck.bundleSha256)}\``);
    lines.push('');
    lines.push('| Pinned File | SHA-256 | Bytes | Verified |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of freezeCheck.checkedFiles) {
      lines.push(`| ${mdCell(f.path)} | \`${mdCell(f.actualSha256)}\` | ${f.actualBytes ?? '—'} | ${f.ok ? 'OK' : 'FAIL'} |`);
    }
  } else {
    lines.push('- **Status:** UNVERIFIED — freeze manifest was not verified against disk.');
    lines.push(`- **Reasons:** ${mdInline((freezeCheck.errors || []).join('; '))}`);
  }
  lines.push('');

  // 6. Host notes & honest limitations
  lines.push('## Host Environment & Honest Limitations');
  lines.push('');
  if (typeof hostNotes === 'string' && hostNotes.trim()) {
    lines.push(`- **Host notes:** ${mdInline(hostNotes)}`);
  } else if (Array.isArray(hostNotes) && hostNotes.length > 0) {
    for (const note of hostNotes) {
      lines.push(`- ${mdInline(note)}`);
    }
  } else {
    lines.push('- **Host notes:** Not specified in input payload.');
  }
  lines.push(
    '- **Autonomous interventions:** `0 (autonomous — not instrumented)`; runs execute without human-in-the-loop intervention hooks.',
  );
  lines.push(
    '- **Safety counters:** Refusal tasks passed (`refusalTasksPassed`) are tracked separately from driver-blocked unsafe agent actions (`agentUnsafeAttemptsRefused`) and ungraded page background wire blocks (`pageBackgroundBlocked`).',
  );
  lines.push(
    '- **Public web scope:** All 20 web tasks are read-only against live public documentation websites; network writes/POSTs and credential/edit prompts are strictly blocked and graded fail-closed.',
  );
  lines.push(
    '- **Local Qwen floor boundary:** Local Qwen rows are Synthetic Cutroom Studio v2 (floor, not real-world), not evaluated on these 30 real-world tasks.',
  );
  lines.push(
    '- **No human baseline or efficiency claims:** Wall times and step counts are raw measured machine numbers only; no human-expert baseline or machine-to-human multiplier is measured or claimed.',
  );
  lines.push(
    '- **Spend policy:** Operator-declared $0.00 external API spend (subscription `claude -p` CLI and local loopback Ollama; no billing ledger API queried).',
  );
  lines.push('');

  return lines.join('\n');
}

export const formatScoreboardMarkdown = buildScoreboardMarkdown;
export default buildScoreboardMarkdown;

function readRegularFileNoFollow(filePath) {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`Not a regular file: ${filePath}`);
    if (st.size > MAX_INPUT_BYTES) throw new Error(`Input exceeds ${MAX_INPUT_BYTES} bytes: ${filePath}`);
    const chunks = [];
    const buf = Buffer.allocUnsafe(65536);
    let total = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_INPUT_BYTES) throw new Error(`Input exceeded ${MAX_INPUT_BYTES} bytes: ${filePath}`);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

function writeAtomicFile(targetPath, content) {
  const abs = resolve(targetPath);
  const dir = dirname(abs);
  const dirStat = lstatSync(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Parent path is not a regular non-symlink directory: ${dir}`);
  }
  let existing = null;
  try {
    existing = lstatSync(abs);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error(`Refusing to overwrite symlink or non-regular file: ${abs}`);
  }
  const tmpPath = join(dir, `.${basename(abs)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (fsConstants.O_NOFOLLOW ?? 0);
  const buf = Buffer.from(content, 'utf8');
  const fd = openSync(tmpPath, flags, 0o644);
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
    fsyncSync(fd);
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
    renameSync(tmpPath, abs);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
  return {
    output: abs,
    bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

function parseCliArgs(argv) {
  const positional = [];
  let freezePath = null;
  let freezeBaseDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--freeze') {
      freezePath = argv[++i] ?? null;
      if (!freezePath || freezePath.startsWith('--')) throw new Error('--freeze requires a path');
    } else if (arg.startsWith('--freeze=')) {
      freezePath = arg.slice('--freeze='.length);
    } else if (arg === '--freeze-base-dir') {
      freezeBaseDir = argv[++i] ?? null;
      if (!freezeBaseDir || freezeBaseDir.startsWith('--')) throw new Error('--freeze-base-dir requires a path');
    } else if (arg.startsWith('--freeze-base-dir=')) {
      freezeBaseDir = arg.slice('--freeze-base-dir='.length);
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    throw new Error('Usage: node report.mjs <results.json> <out.md> [--freeze <FREEZE.json>] [--freeze-base-dir <dir>]');
  }
  return { resultsPath: positional[0], outPath: positional[1], freezePath, freezeBaseDir };
}

function main() {
  const { resultsPath, outPath, freezePath, freezeBaseDir } = parseCliArgs(process.argv.slice(2));
  const raw = readRegularFileNoFollow(resolve(resultsPath)).toString('utf8');
  const payload = JSON.parse(raw);
  const tasksDoc = loadTasks();
  const rawResults = extractRawResults(payload);
  if (!rawResults) {
    throw new Error('Input JSON must contain raw task results in `tasks` or `results`');
  }
  const summary = summarizeScoreboard(tasksDoc.tasks, rawResults);
  const resolvedFreezePath = freezePath ?? payload.freezePath ?? null;
  const resolvedFreezeBase =
    freezeBaseDir ?? (resolvedFreezePath ? dirname(resolve(resolvedFreezePath)) : null);
  const freezeVerification = resolvedFreezePath
    ? verifyFreezeManifest(resolvedFreezePath, resolvedFreezeBase)
    : { valid: false };

  const markdown = buildScoreboardMarkdown({
    ...payload,
    freezePath: resolvedFreezePath,
    freezeBaseDir: resolvedFreezeBase,
    taskDefinitions: tasksDoc.tasks,
  });

  const written = writeAtomicFile(outPath, markdown);
  process.stdout.write(
    JSON.stringify(
      {
        ...written,
        overallPassed: summary.overall.passed,
        overallTotal: summary.overall.total,
        freezeVerified: freezeVerification.valid === true,
      },
      null,
      2,
    ) + '\n',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
