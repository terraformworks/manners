// CU lead, 13 Dec 2026. Serial-vs-parallel private reader benchmark over the synthetic catalog.
// Runs exam.mjs once with one reader and once with N readers, each in its own process and fresh folder,
// scores both fanout.json reports with scoreFanout and writes result.json only when every arm passed.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scoreFanout } from './fanout-score.mjs'

const usage = 'Usage: node replay/bench-readers.mjs fresh-dir --count=100|300 --readers=2..12 [--parallel-first]'
const exam = fileURLToPath(new URL('../exam.mjs', import.meta.url))

function fail(errors) {
  console.error(JSON.stringify({ valid: false, errors }, null, 2))
  process.exit(1)
}

function parseArgs(argv) {
  let out = null, count = null, readers = null, parallelFirst = false
  for (const arg of argv) {
    if (arg === '--parallel-first') parallelFirst = true
    else if (/^--count=(100|300)$/.test(arg)) count = Number(arg.slice(8))
    else if (/^--readers=([2-9]|1[0-2])$/.test(arg)) readers = Number(arg.slice(10))
    else if (!arg.startsWith('--') && out === null) out = resolve(arg)
    else fail([`Unexpected argument ${JSON.stringify(arg)}`, usage])
  }
  if (out === null || count === null || readers === null) fail([usage])
  return { out, count, readers, parallelFirst }
}

// One bounded child process; outerMs covers spawn, Chrome startup, the run and shutdown.
function runArm(out, name, workers, count) {
  const dir = join(out, name)
  const started = performance.now()
  const child = spawnSync(process.execPath, [exam, dir, '--readers=' + workers, '--rows=' + count], {
    stdio: ['ignore', 2, 2], timeout: 120000 + count * 4000, killSignal: 'SIGTERM',
  })
  const outerMs = performance.now() - started
  const errors = []
  if (child.error) errors.push(`${name}: ${child.error.message}`)
  if (child.status !== 0) errors.push(`${name}: exam exited with status ${child.status} signal ${child.signal}`)
  let report = null
  const path = join(dir, 'fanout.json')
  if (!errors.length) {
    if (!existsSync(path)) errors.push(`${name}: no fanout.json`)
    else {
      try { report = JSON.parse(readFileSync(path, 'utf8')) } catch { errors.push(`${name}: unreadable fanout.json`) }
    }
  }
  if (report) {
    if (report.count !== count) errors.push(`${name}: count ${report.count} is not ${count}`)
    if (report.workers !== workers) errors.push(`${name}: workers ${report.workers} is not ${workers}`)
  }
  return { name, workers, outerMs, exitCode: child.status, report, errors }
}

const { out, count, readers, parallelFirst } = parseArgs(process.argv.slice(2))
try { mkdirSync(out, { mode: 0o700 }) } catch (err) { fail([`Output folder must be new: ${err.code ?? err.message}`]) }

const plan = [['serial', 1], ['parallel', readers]]
if (parallelFirst) plan.reverse()
const arms = {}
for (const [name, workers] of plan) {
  const arm = runArm(out, name, workers, count)
  if (arm.errors.length) fail(arm.errors)
  arms[name] = arm
}

const score = scoreFanout(arms.serial.report, arms.parallel.report)
if (!score.valid) fail(score.errors)
const coldRatio = arms.serial.outerMs / arms.parallel.outerMs
if (!(Number.isFinite(coldRatio) && coldRatio > 0)) fail(['cold ratio is not representable'])

const summary = name => {
  const arm = arms[name], scored = score[name]
  return { workers: arm.workers, count: scored.count, verified: scored.verified, reopenLookups: scored.reopenLookups,
    maxInFlight: scored.maxInFlight, reportedMaxInFlight: arm.report.maxInFlight,
    wallMs: scored.wallMs, hotMs: scored.hotMs, outerMs: arm.outerMs, exitCode: arm.exitCode }
}
const result = {
  valid: true, count, readers, order: plan.map(([name]) => name),
  wholeRunRatio: score.wholeRunRatio, hotLoopRatio: score.hotLoopRatio, coldRatio,
  verifier: { valid: score.valid, errors: score.errors },
  serial: summary('serial'), parallel: summary('parallel'),
}
const text = JSON.stringify(result, null, 2)
writeFileSync(join(out, 'result.json'), text + '\n', { flag: 'wx' })
console.log(text)
