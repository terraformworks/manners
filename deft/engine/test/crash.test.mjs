import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Journal } from '../journal.mjs'
import { propose, execute } from '../trim.mjs'

const selfPath = fileURLToPath(import.meta.url)
const effectId = 'trim-req-0001'
const baseScene = Object.freeze({
  app: 'Cutroom', surface: 'rough-cut', generation: 'timeline-gen-0001',
  revision: 0, split: 180, total: 360, locked: false,
})

const paths = dir => ({
  db: join(dir, 'journal.db'),
  scene: join(dir, 'scene.json'),
  effects: join(dir, 'effects.log'),
  receipt: join(dir, 'receipt.json'),
  result: join(dir, 'result.json'),
})

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))
const countEffects = p => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).length : 0

function makeDiskSeat(p, { mode = 'normal', overrideScene } = {}) {
  return {
    async observe() { return overrideScene ? { ...overrideScene } : readJson(p.scene) },
    async coverage() { return 'miss' },
    async trim(plan, signal) {
      signal?.throwIfAborted()
      if (mode === 'after-claim') process.exit(41)
      const current = readJson(p.scene)
      const next = { ...current, split: current.split + 6, revision: current.revision + 1 }
      appendFileSync(p.effects, JSON.stringify({ effectId, key: plan.key, digest: plan.digest }) + '\n')
      writeFileSync(p.scene, JSON.stringify(next))
      if (mode === 'ambiguous-receipt') {
        writeFileSync(p.receipt, JSON.stringify({
          key: plan.key, digest: plan.digest, ambiguous: true,
          candidates: [plan.after, { ...plan.after, split: plan.after.split + 6 }],
        }))
      } else if (mode === 'corrupt-receipt') {
        writeFileSync(p.receipt, '{"key":')
      } else if (mode !== 'missing-receipt') {
        writeFileSync(p.receipt, JSON.stringify({ key: plan.key, digest: plan.digest, after: plan.after }))
      }
      if (mode === 'after-effect') process.exit(42)
    },
    async check(plan, initial) {
      if (!existsSync(p.receipt)) return false
      try {
        const r = readJson(p.receipt)
        return Boolean(
          r && r.ambiguous !== true && r.key === plan.key && r.digest === plan.digest &&
          initial?.revision === plan.before.revision &&
          r.after?.generation === plan.after.generation && r.after?.revision === plan.after.revision &&
          r.after?.split === plan.after.split && r.after?.total === plan.after.total,
        )
      } catch {
        return false
      }
    },
  }
}

async function runWorker() {
  const mode = process.env.CU_CRASH_MODE
  const p = paths(process.env.CU_CRASH_DIR)
  const journal = new Journal(p.db)
  if (mode === 'after-verify') {
    const origVerify = journal.verify.bind(journal)
    journal.verify = (key, digest) => { origVerify(key, digest); process.exit(43) }
  }
  const plan = propose(readJson(p.scene), 'miss', effectId)
  const res = await execute({ effectId, plan, seat: makeDiskSeat(p, { mode }), journal })
  writeFileSync(p.result, JSON.stringify(res))
  journal.close()
}

function runChild(dir, mode) {
  const env = { ...process.env, CU_CRASH_MODE: mode, CU_CRASH_DIR: dir }
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, [selfPath], { env, encoding: 'utf8', timeout: 10_000 })
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cu-crash-'))
  const p = paths(dir)
  const journals = []
  writeFileSync(p.scene, JSON.stringify(baseScene))
  t.after(() => {
    for (const j of journals) { try { j.close() } catch {} }
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir, p, plan: propose(baseScene, 'miss', effectId),
    openJournal: () => { const j = new Journal(p.db); journals.push(j); return j },
  }
}

async function assertNoReplay(p, plan, journal, replayStatus, expectedEffects) {
  assert.deepEqual(
    await execute({ effectId, plan, seat: makeDiskSeat(p, { overrideScene: baseScene }), journal }),
    { status: replayStatus, dispatched: false },
  )
  const nextPlan = propose(readJson(p.scene), 'miss', effectId)
  if (nextPlan.digest !== plan.digest) {
    assert.deepEqual(
      await execute({ effectId, plan: nextPlan, seat: makeDiskSeat(p), journal }),
      { status: 'conflict', dispatched: false },
    )
  }
  assert.equal(countEffects(p.effects), expectedEffects)
}

if (process.env.CU_CRASH_MODE) {
  runWorker().then(
    () => process.exit(0),
    err => { console.error(err); process.exit(99) },
  )
} else {
  test('normal control completes once and blocks duplicate replay after reopen', async t => {
    const { dir, p, plan, openJournal } = setup(t)
    const child = runChild(dir, 'normal')
    assert.equal(child.status, 0, child.error?.message || child.stderr)
    assert.deepEqual(readJson(p.result), { status: 'verified', dispatched: true, observed: plan.after })
    assert.equal(countEffects(p.effects), 1)
    const journal = openJournal()
    assert.equal(journal.status(plan.key, plan.digest), 'verified')
    await assertNoReplay(p, plan, journal, 'regressed', 1)
  })

  test('crash after claim before action leaves zero effects and blocks retry on reopen', async t => {
    const { dir, p, plan, openJournal } = setup(t)
    const child = runChild(dir, 'after-claim')
    assert.equal(child.status, 41, child.error?.message || child.stderr)
    assert.equal(countEffects(p.effects), 0)
    assert.equal(existsSync(p.receipt), false)
    const journal = openJournal()
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
    await assertNoReplay(p, plan, journal, 'uncertain', 0)
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
  })

  test('crash after synthetic effect receipt before proof prevents duplicate effect and false completion', async t => {
    const { dir, p, plan, openJournal } = setup(t)
    const child = runChild(dir, 'after-effect')
    assert.equal(child.status, 42, child.error?.message || child.stderr)
    assert.equal(countEffects(p.effects), 1)
    assert.equal(existsSync(p.receipt), true)
    const journal = openJournal()
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
    assert.deepEqual(await execute({ effectId, plan, seat: makeDiskSeat(p), journal }), { status: 'stale' })
    await assertNoReplay(p, plan, journal, 'uncertain', 1)
    assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
  })

  test('crash after verification preserves verified state and blocks duplicate effect on reopen', async t => {
    const { dir, p, plan, openJournal } = setup(t)
    const child = runChild(dir, 'after-verify')
    assert.equal(child.status, 43, child.error?.message || child.stderr)
    assert.equal(countEffects(p.effects), 1)
    assert.equal(existsSync(p.result), false)
    const journal = openJournal()
    assert.equal(journal.status(plan.key, plan.digest), 'verified')
    await assertNoReplay(p, plan, journal, 'regressed', 1)
  })

  test('missing, ambiguous, or corrupt receipts prevent false completion and duplicate effects', async t => {
    for (const mode of ['missing-receipt', 'ambiguous-receipt', 'corrupt-receipt']) {
      const { dir, p, plan, openJournal } = setup(t)
      const child = runChild(dir, mode)
      assert.equal(child.status, 0, child.error?.message || child.stderr)
      assert.deepEqual(readJson(p.result), { status: 'uncertain' })
      assert.equal(countEffects(p.effects), 1)
      const journal = openJournal()
      assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
      await assertNoReplay(p, plan, journal, 'uncertain', 1)
      assert.equal(journal.status(plan.key, plan.digest), 'uncertain')
    }
  })
}
