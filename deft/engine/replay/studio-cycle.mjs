// CU examiner, 13 Dec 2026. Run only on the approved isolated browser seat under its lease.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { TextDecoder } from 'node:util'

const engine = fileURLToPath(new URL('../', import.meta.url))
const briefs = {
  linger: 'Hold the first shot a fifth of a second longer. Keep the music fixed. Save a copy.',
  sooner: 'Bring Afterglow in 200 ms sooner. Leave the music alone and save a copy.'
}
const fields = ['version', 'generation', 'revision', 'before', 'after', 'fps', 'total', 'request', 'waveformSha256'].sort()
const hex = /^[0-9a-f]{64}$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const plan = [
  { id: 'linger', case: 'linger', kind: 'transfer', flags: [] },
  { id: 'sooner', case: 'sooner', kind: 'transfer', flags: [] },
  { id: 'correct', case: 'sooner', kind: 'hold', flags: ['--correct'] },
  { id: 'manual', case: 'linger', kind: 'reject', flags: ['--break-studio=manual'] },
  { id: 'reword', case: 'linger', kind: 'reject', flags: ['--break-studio=reword'] },
  { id: 'lease', case: 'sooner', kind: 'reject', flags: ['--break-studio=lost-lease'] }
]
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
function stat(path) {
  try { return lstatSync(path) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
function readJSON(path, max) {
  const info = stat(path)
  if (!info?.isFile() || info.size > max) throw Error('Missing, non-regular or oversized ' + path.split('/').at(-1))
  const raw = readFileSync(path)
  if (raw.length > max) throw Error('File grew beyond size limit')
  return { raw, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw) }
}

function scoreRun(spec, dir, child, elapsedMs) {
  const failures = [], check = (ok, why) => { if (!ok) failures.push(why) }
  const stdout = child.stdout ?? '', stderr = child.stderr ?? ''
  const pinLines = stdout.split(/\r?\n/).filter(line => line.includes('CU_HANDOFF'))
  const announced = pinLines.length === 1 ? /^CU_HANDOFF ([0-9a-f]{64})$/.exec(pinLines[0])?.[1] : null
  check(!child.error, child.error?.message ?? 'Child process error')
  check(child.signal === null, 'Exam terminated by signal ' + child.signal)
  check(Number.isInteger(child.status) && (spec.kind === 'reject' ? child.status !== 0 : child.status === 0),
    'Unexpected exit status ' + child.status)
  let report, digest = null
  try {
    report = JSON.parse(readJSON(join(dir, 'result.json'), 1024 * 1024).text)
    check(object(report), 'Result must be an object')
    if (!object(report)) report = null
  } catch (error) { failures.push('Result: ' + error.message) }
  if (report) {
    check(report.fixture === 'Cutroom studio' && report.practiceOnly === true, 'Wrong fixture or scope')
    check(report.handoff === spec.case && report.correct === (spec.kind === 'hold'), 'Wrong transfer case/correction')
    check(Number.isFinite(report.elapsedMs) && report.elapsedMs >= 0, 'Invalid reported elapsed time')
    check(Array.isArray(report.failures) && report.failures.every(v => typeof v === 'string'), 'Malformed failure evidence')
    if (spec.kind === 'reject') {
      check(report.pass === false && report.held === false, 'Broken evidence must fail, not hold')
      check(Array.isArray(report.failures) && report.failures.some(v => typeof v === 'string' && v.includes('Studio handoff invalidated')),
        'Missing Studio handoff invalidated failure evidence')
    } else {
      check(report.pass === true && report.failures?.length === 0, 'Exam did not pass cleanly')
      check(report.held === (spec.kind === 'hold'), 'Wrong held status')
    }
  }
  try {
    const file = join(dir, 'handoff.json')
    if (spec.kind !== 'transfer') {
      check(stat(file) === null, 'Held/rejected run emitted a handoff file')
      check(!stdout.includes('CU_HANDOFF') && !stderr.includes('CU_HANDOFF'), 'Held/rejected run emitted a pin')
      check(report?.handoffSha256 === null, 'Held/rejected result retained a hash')
    } else {
      check(!!announced && pinLines.length === 1 && !stderr.includes('CU_HANDOFF'), 'Expected exactly one stdout CU_HANDOFF <sha256> line')
      const { raw, text } = readJSON(file, 2048)
      digest = createHash('sha256').update(raw).digest('hex')
      check(announced === digest && report?.handoffSha256 === digest, 'Raw bytes, announced pin and result hash disagree')
      const data = JSON.parse(text)
      check(object(data) && JSON.stringify(Object.keys(data).sort()) === JSON.stringify(fields), 'Expected exact nine handoff fields')
      // All valid field names and values are colon-free. A tenth colon exposes
      // duplicate JSON members which JSON.parse would otherwise silently discard.
      check(text.split(':').length === 10, 'Duplicate or extra handoff members')
      if (object(data)) {
        for (const [key, expected] of Object.entries({ version: 1, revision: 1, before: 180,
          after: spec.case === 'linger' ? 186 : 174, fps: 30, total: 360, request: briefs[spec.case] })) {
          check(data[key] === expected, 'Wrong handoff ' + key)
        }
        check(typeof data.generation === 'string' && data.generation.length === 36 && uuid.test(data.generation), 'Invalid UUIDv4 generation')
        check(typeof data.waveformSha256 === 'string' && data.waveformSha256.length === 64 && hex.test(data.waveformSha256), 'Invalid waveform SHA256')
        check(report?.initial?.generation === data.generation && report?.final?.generation === data.generation,
          'Handoff generation disagrees with observed states')
        check(report?.initial?.lockedDigest === data.waveformSha256 && report?.final?.lockedDigest === data.waveformSha256,
          'Handoff waveform disagrees with observed states')
      }
    }
  } catch (error) { failures.push('Handoff: ' + error.message) }
  return { id: spec.id, case: spec.case, expected: spec.kind, pass: failures.length === 0,
    elapsedMs, reportedElapsedMs: report?.elapsedMs ?? null, exitCode: child.status,
    signal: child.signal, handoffSha256: digest, failures }
}

function main() {
  const args = process.argv.slice(2)
  if (args.length !== 1 || args[0].startsWith('--')) throw Error('Usage: node replay/studio-cycle.mjs fresh-dir')
  const out = resolve(args[0])
  mkdirSync(out, { mode: 0o700 }) // Never reuse an earlier run, including a symlink.
  const started = performance.now(), rows = []
  let stopped = false
  for (const spec of plan) {
    if (stopped) {
      rows.push({ id: spec.id, case: spec.case, expected: spec.kind, pass: false, elapsedMs: 0,
        failures: ['Not launched after a child process timeout or transport failure'] })
      continue
    }
    const dir = join(out, spec.id), start = performance.now()
    const child = spawnSync(process.execPath, [join(engine, 'exam.mjs'), dir, '--studio',
      '--handoff=' + spec.case, ...spec.flags], { cwd: engine, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGTERM' })
    const elapsedMs = performance.now() - start
    for (const [name, text] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
      writeFileSync(join(out, spec.id + '.' + name + '.log'), text ?? '', { flag: 'wx', mode: 0o600 })
    }
    rows.push(scoreRun(spec, dir, child, elapsedMs))
    stopped = !!child.error || child.signal !== null
  }
  const passed = rows.filter(row => row.pass).length
  const result = { fixture: 'Cutroom studio cycle', pass: passed === plan.length, passed,
    total: plan.length, elapsedMs: performance.now() - started, rows }
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify(result))
  if (!result.pass) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() }
  catch (error) { console.log(JSON.stringify({ pass: false, failures: [error.message] })); process.exitCode = 1 }
}
