// Opt-in integration check on an authorized Mac with the installed signed helper.
import test from 'node:test'
import assert from 'node:assert/strict'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {execFileSync, spawnSync} from 'node:child_process'

const enabled = process.platform === 'darwin' && !!process.env.CU_HELPER_LAUNCHER

test('granted helper retains PID and pipes under its own permission identity', {skip: !enabled}, async () => {
  const {Helper} = await import(join(homedir(), 'Library/Application Support/Terraform Works/Computer Use/current/src/native.ts'))
  const signed = join(homedir(), 'Applications/Terraform Computer Use.app/Contents/MacOS/ComputerUse')
  const h = new Helper(process.env.CU_HELPER_LAUNCHER, () => {}, 4000)
  try {
    let status = await h.call('health')
    const deadline = performance.now() + 2000
    while (!status.input && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 40))
      status = await h.call('health')
    }
    assert.equal(status.accessibility, true)
    assert.equal(status.screen, true)
    assert.equal(status.input, true)
    const comm = execFileSync('ps', ['-p', String(h.child.pid), '-o', 'comm='], {encoding:'utf8'}).trim()
    assert.equal(comm, signed)
  } finally {
    h.child.stdin.end()
    await h.closed
  }
})

test('pinned launcher refuses a changed helper', {skip: !enabled || !process.env.CU_HELPER_LAUNCHER_BAD}, () => {
  const out = spawnSync(process.env.CU_HELPER_LAUNCHER_BAD, [], {input:'', encoding:'utf8', timeout:2000})
  assert.equal(out.status, 70)
  assert.equal(out.stdout, '')
  assert.match(out.stderr, /helper changed/)
})

test('launcher refuses caller-supplied arguments', {skip: !enabled}, () => {
  const out = spawnSync(process.env.CU_HELPER_LAUNCHER, ['--permissions'], {input:'', encoding:'utf8', timeout:2000})
  assert.equal(out.status, 70)
  assert.equal(out.stdout, '')
  assert.match(out.stderr, /unexpected launcher argument/)
})
