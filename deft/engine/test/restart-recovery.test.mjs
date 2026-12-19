import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Journal } from '../journal.mjs'
import { propose, execute } from '../trim.mjs'
import { reconcile } from '../recovery.mjs'

const selfPath = fileURLToPath(import.meta.url)
const effectId = 'restart-trim-001'
const OP = Object.freeze({ app: 'Cutroom', verb: 'trim', effect: 'edit-copy' })
const baseScene = Object.freeze({
  app: 'Cutroom', surface: 'rough-cut', generation: 'timeline-gen-0001',
  revision: 0, split: 180, total: 360, locked: false,
})

const paths = dir => ({
  db: join(dir, 'journal.db'), scene: join(dir, 'scene.json'), writes: join(dir, 'writes.log'),
  receipts: join(dir, 'receipts.ndjson'), checkpoint: join(dir, 'checkpoint.json'), result: join(dir, 'result.json'),
})

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))
const readLines = p => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []
const readReceipts = p => async () => readLines(p.receipts).map(line => JSON.parse(line))
const makeReceipt = (plan, cursor, overrides = {}) => ({
  cursor, operation: { ...OP }, surface: 'rough-cut', effectId,
  key: plan.key, digest: plan.digest, before: { ...plan.before }, after: { ...plan.after }, ...overrides,
})

const makeSeat = (p, { mode = 'read-only', readOnly = false } = {}) => {
  const calls = { observe: 0, check: 0, trim: 0 }
  return {
    calls,
    async observe() { calls.observe += 1; return readJson(p.scene) },
    async coverage() { return 'miss' },
    async trim(plan, signal) {
      calls.trim += 1
      if (readOnly) throw Error('must not redispatch')
      signal?.throwIfAborted()
      const current = readJson(p.scene)
      appendFileSync(p.writes, JSON.stringify({ effectId, key: plan.key, digest: plan.digest }) + '\n')
      writeFileSync(p.scene, JSON.stringify({ ...current, split: current.split + 6, revision: current.revision + 1 }))
      const entries = mode === 'crash-stale-receipt' ? [makeReceipt(plan, 4)]
        : mode === 'crash-wrong-app' ? [makeReceipt(plan, 5, { operation: { ...OP, app: 'OtherApp' } })]
        : mode === 'crash-dup-receipt' ? [makeReceipt(plan, 5), makeReceipt(plan, 6)]
        : [makeReceipt(plan, 5)]
      for (const r of entries) appendFileSync(p.receipts, JSON.stringify(r) + '\n')
      if (mode.startsWith('crash-')) process.exit(42)
    },
    async check(plan, initial) {
      calls.check += 1
      const cur = readJson(p.scene)
      return cur.app === 'Cutroom' && cur.surface === 'rough-cut' && cur.locked === false &&
        initial?.revision === plan.before.revision && cur.generation === plan.after.generation &&
        cur.revision === plan.after.revision && cur.split === plan.after.split && cur.total === plan.after.total
    },
  }
}

async function runWorker() {
  const mode = process.env.CU_RECOVERY_MODE
  const p = paths(process.env.CU_RECOVERY_DIR)
  const { plan } = readJson(p.checkpoint)
  const journal = new Journal(p.db)
  const res = await execute({ effectId, plan, seat: makeSeat(p, { mode }), journal })
  writeFileSync(p.result, JSON.stringify(res))
  journal.close()
}

function runChild(dir, mode) {
  const env = { ...process.env, CU_RECOVERY_MODE: mode, CU_RECOVERY_DIR: dir }
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, [selfPath], { env, encoding: 'utf8', timeout: 10_000 })
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-restart-')), p = paths(dir), journals = []
  const plan = propose(baseScene, 'miss', effectId)
  const prior = makeReceipt(plan, 4, {
    effectId: 'prior-trim-000', key: 'prior-key', digest: 'prior-digest',
    before: { generation: 'timeline-gen-0000', revision: 0, split: 150, total: 360 },
    after: { generation: 'timeline-gen-0000', revision: 1, split: 156, total: 360 },
  })
  writeFileSync(p.scene, JSON.stringify(baseScene))
  writeFileSync(p.receipts, JSON.stringify(prior) + '\n')
  writeFileSync(p.checkpoint, JSON.stringify({ effectId, beforeCursor: 4, initial: baseScene, plan }))
  t.after(() => { for (const j of journals) { try { j.close() } catch {} } rmSync(dir, { recursive: true, force: true }) })
  return {
    dir, p,
    reopen() {
      const { beforeCursor, initial, plan: savedPlan } = readJson(p.checkpoint)
      const journal = new Journal(p.db); journals.push(journal)
      const seat = makeSeat(p, { readOnly: true })
      const recover = () => reconcile({ effectId, plan: savedPlan, beforeCursor, journal, receipts: readReceipts(p), seat, initial })
      return { plan: savedPlan, journal, seat, recover }
    },
  }
}

if (process.env.CU_RECOVERY_MODE) {
  runWorker().then(() => process.exit(0), err => { console.error(err); process.exit(99) })
} else {
  test('recovers once from unique correlated receipt after mid-flight crash without redispatch', async t => {
    const { dir, p, reopen } = setup(t)
    const child = runChild(dir, 'crash-valid')
    assert.equal(child.status, 42, child.error?.message || child.stderr)
    assert.equal(readLines(p.writes).length, 1)

    const { plan, journal, seat, recover } = reopen()
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(await recover(), { status: 'verified', dispatched: false, cursor: 5, observed: plan.after })
    assert.equal(journal.status(plan.key, plan.digest), 'verified')
    assert.deepEqual(await recover(), { status: 'verified', dispatched: false, alreadyVerified: true, cursor: 5, observed: plan.after })

    const nextPlan = propose(readJson(p.scene), 'miss', effectId)
    assert.deepEqual(await execute({ effectId, plan: nextPlan, seat, journal }), { status: 'conflict', dispatched: false })
    assert.equal(seat.calls.trim, 0)
    assert.equal(readLines(p.writes).length, 1)
  })

  test('rejects stale, wrong-app, and duplicate receipts on reopen without redispatch', async t => {
    for (const [mode, reason] of [
      ['crash-stale-receipt', 'stale-or-missing-receipt'],
      ['crash-wrong-app', 'receipt-mismatch'],
      ['crash-dup-receipt', 'ambiguous-receipts'],
    ]) {
      const { dir, p, reopen } = setup(t)
      const child = runChild(dir, mode)
      assert.equal(child.status, 42, child.error?.message || child.stderr)
      const { plan, journal, seat, recover } = reopen()
      assert.deepEqual(await recover(), { status: 'uncertain', dispatched: false, reason })
      assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
      assert.equal(seat.calls.trim, 0)
      assert.equal(readLines(p.writes).length, 1)
    }
  })

  test('rejects reconciliation when target file changed on disk after crash', async t => {
    for (const [mutation, reason] of [
      [{ split: 192, revision: 2 }, 'readback-mismatch'],
      [{ generation: 'timeline-gen-9999' }, 'wrong-generation'],
      [{ app: 'OtherApp' }, 'invalid-readback'],
    ]) {
      const { dir, p, reopen } = setup(t)
      const child = runChild(dir, 'crash-valid')
      assert.equal(child.status, 42, child.error?.message || child.stderr)
      writeFileSync(p.scene, JSON.stringify({ ...readJson(p.scene), ...mutation }))
      const { plan, journal, seat, recover } = reopen()
      assert.deepEqual(await recover(), { status: 'uncertain', dispatched: false, reason })
      assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
      assert.equal(seat.calls.trim, 0)
      assert.equal(readLines(p.writes).length, 1)
    }
  })

  test('stale pre-action scene after prior verification refuses false completion and redispatch', async t => {
    const { dir, p, reopen } = setup(t)
    const child = runChild(dir, 'verify-then-exit')
    assert.equal(child.status, 0, child.error?.message || child.stderr)
    const { plan, journal, seat, recover } = reopen()
    assert.deepEqual(readJson(p.result), { status: 'verified', dispatched: true, observed: plan.after })

    writeFileSync(p.scene, JSON.stringify(baseScene))
    assert.equal(journal.status(plan.key, plan.digest), 'verified')
    assert.deepEqual(await recover(), { status: 'uncertain', dispatched: false, reason: 'readback-mismatch' })
    assert.deepEqual(await execute({ effectId, plan, seat, journal }), { status: 'regressed', dispatched: false })
    assert.equal(seat.calls.trim, 0)
    assert.equal(readLines(p.writes).length, 1)
  })
}
