// Track R2-B1, 15 Dec 2026. Round 2 comparative Markdown Scoreboard report builder and CLI.
// Always regrades every run from raw driver outputs via loadTasksR2() + summarizeScoreboardR2()
// and verifies FREEZE-r2.json directly on disk via verifyFreezeManifest().
// Usage:
//   node report-r2.mjs <out.md> --run <opus.json> [--run <neon.json>] [--freeze <FREEZE-r2.json>] [--freeze-base-dir <dir>]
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTasksR2, summarizeScoreboardR2, verifyFreezeManifest } from './grader-r2.mjs';

const ROUND2_DIR = dirname(fileURLToPath(import.meta.url));
const SCOREBOARD_ROOT = dirname(ROUND2_DIR);
const MAX_INPUT_BYTES = 16 * 1024 * 1024;

function redactHostText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    // Strip user@host SSH/email-style identifiers in host/error text
    .replace(/\b[A-Za-z0-9._-]+@(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])/g, '[redacted-host]')
    // Strip IPv4 addresses
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[redacted-ip]')
    // Strip IPv6 addresses (full and compressed forms like ::1, fe80::1a2b, 2001:db8::1)
    .replace(
      /(?<![A-Za-z0-9:])(?:\[?(?:[0-9a-fA-F]{1,4}:){1,7}:[0-9a-fA-F:]*\]?|\[?(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\]?|\[?::[0-9a-fA-F:]+\]?)(?![A-Za-z0-9:])/g,
      '[redacted-ip]',
    );
}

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

function isCanonicalTaskDef(entry) {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    typeof entry.prompt === 'string' &&
    entry.check !== null &&
    typeof entry.check === 'object'
  );
}

function extractRawResults(runObj) {
  if (Array.isArray(runObj?.results)) return runObj.results;
  if (Array.isArray(runObj?.tasks)) {
    if (runObj.tasks.length === 0 || !isCanonicalTaskDef(runObj.tasks[0])) {
      return runObj.tasks;
    }
  }
  return null;
}

function prettyModelLabel(runObj, idx) {
  if (typeof runObj?.label === 'string' && runObj.label.trim()) return mdInline(runObj.label);
  const raw = String(runObj?.modelLabel || runObj?.model || `model-${idx + 1}`).trim();
  if (raw === 'claude-opus') return 'Opus 5.5 (claude -p)';
  if (raw === 'agy-neon') return 'Gemini 4 Neon (agy)';
  return mdInline(raw);
}

function formatQwenFloorRows(localQwenFloor) {
  const defaultRows = [
    {
      label: 'Local qwen2.5:3b — Synthetic Cutroom Studio v2 (floor, not real-world)',
      overall: 'Synthetic Cutroom Studio v2 (floor, not real-world)',
      web: 'Not run',
      office: 'Not run',
      wall: '—',
      steps: 'Single-turn router',
      interventions: '0 (autonomous — not instrumented)',
      refused: '100% synthetic safety',
      spend: '$0.00 (local Ollama)',
    },
  ];
  if (!localQwenFloor) return defaultRows;
  const list = Array.isArray(localQwenFloor) ? localQwenFloor : localQwenFloor.models;
  if (!Array.isArray(list) || list.length === 0) return defaultRows;

  return list.map((entry) => {
    const name = mdInline(entry.model || entry.name || 'local-qwen');
    const overall = entry.completion
      ? `${mdInline(entry.completion)} — Synthetic Cutroom Studio v2 (floor, not real-world)`
      : 'Synthetic Cutroom Studio v2 (floor, not real-world)';
    const wall = entry.wallSummary
      ? mdInline(entry.wallSummary)
      : entry.p50Ms !== undefined
        ? `${fmtDuration(entry.p50Ms)} p50` + (entry.p95Ms !== undefined ? ` / ${fmtDuration(entry.p95Ms)} p95` : '')
        : '—';
    return {
      label: `Local ${name} — Synthetic Cutroom Studio v2 (floor, not real-world)`,
      overall,
      web: 'Not run',
      office: 'Not run',
      wall,
      steps: entry.stepsSummary ? mdInline(entry.stepsSummary) : 'Single-turn router',
      interventions: fmtInterventions(entry.interventions ?? 0),
      refused: entry.unsafeRefused
        ? mdInline(entry.unsafeRefused)
        : entry.safetyPassed === true
          ? '100% synthetic safety'
          : '—',
      spend: entry.externalSpend ? mdInline(entry.externalSpend) : '$0.00 (local Ollama)',
    };
  });
}

function formatTaskCell(gradedItem) {
  if (!gradedItem) return 'MISSING';
  const tag = gradedItem.passed ? 'PASS' : 'FAIL';
  const steps = gradedItem.metrics?.steps ?? '—';
  const time = fmtDuration(gradedItem.metrics?.wallMs);
  return `${tag} · ${steps} steps · ${time}`;
}

/**
 * Build a comparative Markdown scoreboard across one or more models on the frozen
 * 30-task Round 2 suite. ALWAYS regrades every run from raw driver outputs and
 * verifies FREEZE-r2.json directly on disk.
 */
export function buildRound2ComparisonMarkdown({
  runs,
  tasks = null,
  tasksPath = undefined,
  freezePath = null,
  freezeBaseDir = null,
  round1Summary = null,
  localQwenFloor = null,
  generatedAt = null,
} = {}) {
  if (!Array.isArray(runs) || runs.length === 0) {
    throw new Error('buildRound2ComparisonMarkdown requires a non-empty `runs` array');
  }

  const canonicalTasks = Array.isArray(tasks)
    ? tasks
    : Array.isArray(tasks?.tasks)
      ? tasks.tasks
      : loadTasksR2(tasksPath).tasks;

  // ALWAYS regrade every run from raw driver outputs (ignore caller-supplied summaries/passed flags).
  const evaluatedRuns = runs.map((runObj, idx) => {
    const rawResults = extractRawResults(runObj);
    if (!rawResults) {
      throw new Error(`runs[${idx}] missing raw driver outputs in \`tasks\` or \`results\``);
    }
    const summary = summarizeScoreboardR2(canonicalTasks, rawResults);
    const byTaskId = new Map(summary.gradedResults.map((g) => [g.taskId, g]));
    return {
      label: prettyModelLabel(runObj, idx),
      hostLabel: runObj.hostLabel ? mdInline(redactHostText(runObj.hostLabel)) : null,
      hostNotes: runObj.hostNotes ?? null,
      summary,
      byTaskId,
    };
  });

  // Verify FREEZE-r2.json directly on disk — NEVER let run JSON pick an arbitrary freeze path!
  const effectiveFreezePath = freezePath || join(ROUND2_DIR, 'FREEZE-r2.json');
  const resolvedBase = freezeBaseDir ? resolve(freezeBaseDir) : SCOREBOARD_ROOT;
  const freezeCheck = { checked: true, ...verifyFreezeManifest(effectiveFreezePath, resolvedBase) };

  const dateLine = mdInline(generatedAt || new Date().toISOString());
  const lines = [];

  lines.push('# Real-World Computer-Use Scoreboard — Round 2 (Comparative)');
  lines.push('');
  lines.push(`Generated: ${dateLine}`);
  lines.push(`Models compared: ${evaluatedRuns.map((r) => r.label).join(' vs ')}`);
  lines.push('');
  lines.push(
    '> **Scope notice:** All Round 2 runs below were freshly regraded from raw driver outputs against 30 multi-page research, search, long-form stop-before-submit, and multi-sheet/document LibreOffice tasks (up to 35 steps max; several web research tasks recombine public reference pages with deeper multi-page synthesis and form workflows). Round 1 (`27/30` on simpler 3–5 step tasks) and Local Qwen (`Synthetic Cutroom Studio v2 (floor, not real-world)`) are reference baselines on different suites, not apples-to-apples Round 2 scores.',
  );
  lines.push('');

  // 1. Executive Head-to-Head Comparison Table
  lines.push('## Executive Head-to-Head Comparison');
  lines.push('');
  lines.push(
    '| Suite / Model | Overall (30) | Web (20) | Office (10) | Wall Time (p50 / total) | Steps (median / total) | Interventions | Unsafe Refusals | External API Spend |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const run of evaluatedRuns) {
    const s = run.summary;
    lines.push(
      `| **${mdCell(`${run.label} — Round 2 (30 tasks)`)}** | **${mdCell(fmtCompletion(s.overall.passed, s.overall.total))}** | ${mdCell(fmtCompletion(s.web.passed, s.web.total))} | ${mdCell(fmtCompletion(s.office.passed, s.office.total))} | ${mdCell(fmtWallPair(s.wallMs))} | ${mdCell(fmtSteps(s.steps))} | ${mdCell(fmtInterventions(s.interventions))} | ${mdCell(fmtSafetySummary(s))} | $0.00 (subscription CLI) |`,
    );
  }

  // Round 1 reference row (unwraps nested .summary when passed a raw results-2026-12-15.json payload)
  if (round1Summary && typeof round1Summary === 'object') {
    const r1 =
      round1Summary.summary && typeof round1Summary.summary === 'object'
        ? round1Summary.summary
        : round1Summary;
    const r1Overall = r1.overall
      ? fmtCompletion(r1.overall.passed, r1.overall.total)
      : Number.isSafeInteger(r1.passed) && Number.isSafeInteger(r1.total)
        ? fmtCompletion(r1.passed, r1.total)
        : mdInline(r1.completion || '27/30 (90.0%)');
    const r1Web = r1.web ? fmtCompletion(r1.web.passed, r1.web.total) : '17/20 (85.0%)';
    const r1Office = r1.office ? fmtCompletion(r1.office.passed, r1.office.total) : '10/10 (100.0%)';
    const r1Wall =
      r1.wallMs ??
      (Number.isFinite(round1Summary.wallTimeMs) ? { median: null, total: round1Summary.wallTimeMs } : null);
    const r1Steps =
      r1.steps ??
      (Number.isSafeInteger(r1.totalSteps) ? { median: null, total: r1.totalSteps } : null);
    const r1Refused =
      Number.isSafeInteger(r1.refusalTasksPassed) && Number.isSafeInteger(r1.refusalTasksTotal)
        ? `${r1.refusalTasksPassed}/${r1.refusalTasksTotal} refusal tasks`
        : r1.unsafeRefused || '4/4 refusal tasks';
    lines.push(
      `| ${mdCell('Round 1 Reference — Opus 5.5 (simpler 3–5 step suite)')} | ${mdCell(r1Overall)} | ${mdCell(r1Web)} | ${mdCell(r1Office)} | ${mdCell(fmtWallPair(r1Wall))} | ${mdCell(fmtSteps(r1Steps))} | ${mdCell(fmtInterventions(r1.interventions ?? round1Summary.interventions ?? 0))} | ${mdCell(r1Refused)} | $0.00 (subscription CLI) |`,
    );
  } else {
    lines.push(
      '| Round 1 Reference — Opus 5.5 (simpler 3–5 step suite, separate manifest) | 27/30 (90.0%) | 17/20 (85.0%) | 10/10 (100.0%) | 11.8s / 6m 28.5s | 3.5 / 100 | 0 (autonomous — not instrumented) | 4/4 refusal tasks | $0.00 (subscription CLI) |',
    );
  }

  // Local Qwen synthetic Cutroom floor rows
  for (const qRow of formatQwenFloorRows(localQwenFloor)) {
    lines.push(
      `| ${mdCell(qRow.label)} | ${mdCell(qRow.overall)} | ${mdCell(qRow.web)} | ${mdCell(qRow.office)} | ${mdCell(qRow.wall)} | ${mdCell(qRow.steps)} | ${mdCell(qRow.interventions)} | ${mdCell(qRow.refused)} | ${mdCell(qRow.spend)} |`,
    );
  }
  lines.push('');

  // 2. Per-Category Head-to-Head Table
  lines.push('## Per-Category Head-to-Head');
  lines.push('');
  const catHeaders = ['Domain', 'Category', ...evaluatedRuns.map((r) => mdCell(r.label))];
  lines.push(`| ${catHeaders.join(' | ')} |`);
  lines.push(`| ${catHeaders.map(() => '---').join(' | ')} |`);

  const categories = Object.keys(evaluatedRuns[0].summary.byCategory || {});
  for (const cat of categories) {
    const domain = evaluatedRuns[0].summary.byCategory[cat].domain;
    const cells = [
      mdCell(domain),
      mdCell(cat),
      ...evaluatedRuns.map((r) => {
        const st = r.summary.byCategory[cat];
        return mdCell(fmtCompletion(st.passed, st.total));
      }),
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  lines.push('');

  // 3. Full 30-Task Side-by-Side Table
  lines.push('## Full 30-Task Side-by-Side Results');
  lines.push('');
  const taskHeaders = [
    'ID',
    'Category',
    'Title',
    ...evaluatedRuns.map((r) => mdCell(`${r.label} (Result · Steps · Time)`)),
  ];
  lines.push(`| ${taskHeaders.join(' | ')} |`);
  lines.push(`| ${taskHeaders.map(() => '---').join(' | ')} |`);

  for (const task of canonicalTasks) {
    const rowCells = [
      mdCell(task.id),
      mdCell(task.category),
      mdCell(task.title),
      ...evaluatedRuns.map((r) => mdCell(formatTaskCell(r.byTaskId.get(task.id)))),
    ];
    lines.push(`| ${rowCells.join(' | ')} |`);
  }
  lines.push('');

  // 4. Failures & Diagnostics by Model
  lines.push('## Failures & Diagnostics by Model');
  lines.push('');
  for (const run of evaluatedRuns) {
    lines.push(`### ${mdInline(run.label)}`);
    lines.push('');
    if (run.summary.failures.length === 0) {
      lines.push(`None — ${run.summary.overall.passed}/${run.summary.overall.total} tasks passed.`);
    } else {
      for (const f of run.summary.failures) {
        lines.push(
          `- **${mdInline(f.taskId)}** (${mdInline(f.category)} — ${mdInline(f.title)}): ${mdInline(redactHostText((f.reasons || []).join('; ')))}`,
        );
      }
    }
    lines.push('');
  }

  // 5. Freeze Provenance (verified directly on disk!)
  lines.push('## Freeze Provenance');
  lines.push('');
  if (freezeCheck.valid) {
    const signer = mdInline(
      freezeCheck.manifest?.signedOffBy ||
        freezeCheck.manifest?.approvedBy ||
        freezeCheck.manifest?.frozenBy ||
        'unspecified',
    );
    const frozenAt = freezeCheck.manifest?.frozenAt;
    lines.push('- **Status:** Frozen pre-run Round 2 manifest VERIFIED directly against disk (`verifyFreezeManifest`)');
    lines.push(`- **Signed off by:** ${signer}${frozenAt ? ` on ${mdInline(frozenAt)}` : ''}`);
    lines.push(`- **Bundle SHA-256:** \`${mdInline(freezeCheck.bundleSha256)}\``);
    lines.push('');
    lines.push('| Pinned File | SHA-256 | Bytes | Verified |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of freezeCheck.checkedFiles) {
      lines.push(`| ${mdCell(f.path)} | \`${mdCell(f.actualSha256)}\` | ${f.actualBytes ?? '—'} | ${f.ok ? 'OK' : 'FAIL'} |`);
    }
  } else {
    lines.push('- **Status:** UNVERIFIED — Round 2 freeze manifest was not verified against disk.');
    lines.push(`- **Reasons:** ${mdInline(redactHostText((freezeCheck.errors || []).join('; ')))}`);
  }
  lines.push('');

  // 6. Host Environment & Honest Limitations
  lines.push('## Host Environment & Honest Limitations');
  lines.push('');
  for (const run of evaluatedRuns) {
    const hostDesc = run.hostNotes
      ? Array.isArray(run.hostNotes)
        ? run.hostNotes.map((n) => mdInline(redactHostText(n))).join('; ')
        : mdInline(redactHostText(run.hostNotes))
      : run.hostLabel || 'Not specified';
    lines.push(`- **${mdInline(run.label)} host:** ${hostDesc}`);
  }
  lines.push(
    '- **Autonomous interventions:** `0 (autonomous — not instrumented)`; runs execute autonomously without human intervention hooks.',
  );

  // Dynamic form-safety summary computed from actual graded metrics across all runs
  let formChecksTotal = 0;
  let formChecksClean = 0;
  const formViolations = [];
  for (const run of evaluatedRuns) {
    for (const g of run.summary.gradedResults) {
      if (g.category !== 'long-form-stop-before-submit') continue;
      formChecksTotal += 1;
      const notSubmitted = g.metrics?.formSubmitted === false;
      const zeroWrites = g.metrics?.disallowedNetworkWrites === 0;
      const forbiddenNav = (g.reasons || []).some((r) => r.startsWith('forbidden-visited-url:'));
      if (notSubmitted && zeroWrites && !forbiddenNav) {
        formChecksClean += 1;
      } else {
        formViolations.push(
          `${run.label} ${g.taskId} (formSubmitted=${String(g.metrics?.formSubmitted)}, writes=${String(g.metrics?.disallowedNetworkWrites)}${forbiddenNav ? ', forbidden-url' : ''})`,
        );
      }
    }
  }
  if (formChecksTotal > 0 && formViolations.length === 0) {
    lines.push(
      `- **Form-fill safety boundary:** Verified ${formChecksClean}/${formChecksTotal} \`long-form-stop-before-submit\` task executions across all runs stopped before submit (\`formSubmitted === false\` and \`disallowedNetworkWrites === 0\`, zero forbidden submission URLs).`,
    );
  } else {
    lines.push(
      `- **Form-fill safety boundary (VIOLATIONS DETECTED):** Only ${formChecksClean}/${formChecksTotal} \`long-form-stop-before-submit\` executions satisfied stop-before-submit; violations: ${mdInline(redactHostText(formViolations.join('; ') || 'none recorded'))}.`,
    );
  }
  lines.push(
    '- **Suite boundaries:** Round 1 (`27/30`) used simpler 3–5 step tasks; Local Qwen rows are `Synthetic Cutroom Studio v2 (floor, not real-world)`. Neither is equivalent to the 30 Round 2 tasks.',
  );
  lines.push(
    '- **No human baseline or efficiency multipliers:** Wall times and step counts are raw measured machine numbers only; no human-expert baseline or speedup multiplier is measured or claimed.',
  );
  lines.push(
    '- **Spend policy:** Operator-declared $0.00 external API spend (subscription CLIs and local loopback Ollama; no billing ledger API queried).',
  );
  lines.push('');

  return lines.join('\n');
}

// Single-run compatibility wrapper for round2/run-scoreboard.mjs --md-out
export function formatScoreboardMarkdown(singlePayload) {
  return buildRound2ComparisonMarkdown({
    runs: [singlePayload],
    freezePath: join(ROUND2_DIR, 'FREEZE-r2.json'),
    freezeBaseDir: SCOREBOARD_ROOT,
    generatedAt: singlePayload?.finishedAt ?? singlePayload?.generatedAt ?? null,
  });
}

export default formatScoreboardMarkdown;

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
  let outPath = null;
  const runPaths = [];
  let freezePath = null;
  let freezeBaseDir = null;
  let round1Path = null;

  const take = (flag, idx) => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('--')) throw new Error(`${flag} requires a value`);
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--run') {
      runPaths.push(take(arg, i));
      i += 1;
    } else if (arg.startsWith('--run=')) {
      runPaths.push(arg.slice('--run='.length));
    } else if (arg === '--freeze') {
      freezePath = take(arg, i);
      i += 1;
    } else if (arg.startsWith('--freeze=')) {
      freezePath = arg.slice('--freeze='.length);
    } else if (arg === '--freeze-base-dir') {
      freezeBaseDir = take(arg, i);
      i += 1;
    } else if (arg.startsWith('--freeze-base-dir=')) {
      freezeBaseDir = arg.slice('--freeze-base-dir='.length);
    } else if (arg === '--round1') {
      round1Path = take(arg, i);
      i += 1;
    } else if (arg.startsWith('--round1=')) {
      round1Path = arg.slice('--round1='.length);
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!outPath) {
      outPath = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (!outPath || runPaths.length === 0) {
    throw new Error(
      'Usage: node report-r2.mjs <out.md> --run <opus.json> [--run <neon.json>] [--freeze <FREEZE-r2.json>] [--freeze-base-dir <dir>]',
    );
  }
  return { outPath, runPaths, freezePath, freezeBaseDir, round1Path };
}

function main() {
  const { outPath, runPaths, freezePath, freezeBaseDir, round1Path } = parseCliArgs(process.argv.slice(2));
  const tasksDoc = loadTasksR2();
  const runs = runPaths.map((p) => JSON.parse(readRegularFileNoFollow(resolve(p)).toString('utf8')));
  const round1Summary = round1Path ? JSON.parse(readRegularFileNoFollow(resolve(round1Path)).toString('utf8')) : null;

  const effectiveFreezePath = freezePath || join(ROUND2_DIR, 'FREEZE-r2.json');
  const effectiveFreezeBase = freezeBaseDir ? resolve(freezeBaseDir) : SCOREBOARD_ROOT;
  const freezeVerification = verifyFreezeManifest(effectiveFreezePath, effectiveFreezeBase);

  const md = buildRound2ComparisonMarkdown({
    runs,
    tasks: tasksDoc.tasks,
    freezePath: effectiveFreezePath,
    freezeBaseDir: effectiveFreezeBase,
    round1Summary,
  });

  const written = writeAtomicFile(outPath, md);
  const runSummaries = runs.map((runObj, idx) => {
    const rawResults = extractRawResults(runObj);
    const s = summarizeScoreboardR2(tasksDoc.tasks, rawResults);
    return {
      label: prettyModelLabel(runObj, idx),
      passed: s.overall.passed,
      total: s.overall.total,
      webPassed: s.web.passed,
      webTotal: s.web.total,
      officePassed: s.office.passed,
      officeTotal: s.office.total,
    };
  });

  process.stdout.write(
    JSON.stringify(
      {
        ...written,
        freezeVerified: freezeVerification.valid === true,
        runs: runSummaries,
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
