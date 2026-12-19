import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('a stalled worker produces a failure report and leaves no temporary databases', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-exam-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir }
  delete env.NODE_TEST_CONTEXT
  // Run in a fresh process so node:test cannot mask an unreferenced timer.
  const script = `
    import { runSchedulerExam } from './replay/scheduler-exam.mjs'
    import { runReady } from './jobs.mjs'
    const result = await runSchedulerExam(options =>
      options.jobId === 'job-par' ? new Promise(() => {}) : runReady(options))
    console.log(JSON.stringify(result))
    process.exitCode = result.pass ? 0 : 1
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), env, encoding: 'utf8', timeout: 10000
  })
  assert.equal(child.status, 1, child.error?.message || child.stderr)
  const report = JSON.parse(child.stdout)
  assert.equal(report.pass, false)
  assert.deepEqual(report.totals, { scenarios: 4, passed: 3, failed: 1 })
  assert.match(report.scenarios[0].failures.join(' '), /timeout.*parallel runReady/)
  assert.deepEqual(readdirSync(dir), [])
})
