import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worklog } from '../worklog.mjs'

const items = [
  { key: 'd', dependsOn: ['c', 'b'], sourceVersion: 'v1' },
  { key: 'b', dependsOn: ['a'], sourceVersion: 'v1' },
  { key: 'a', dependsOn: [], sourceVersion: 'v1' },
  { key: 'c', dependsOn: ['a'], sourceVersion: 'v1' },
  { key: 'u', dependsOn: [], sourceVersion: 'v1' },
]

describe('Worklog', () => {
  it('upgrades a pre-fence database and keeps original proofs and current assignments across reopen', t => {
    const dir = mkdtempSync(join(tmpdir(), 'worklog-upgrade-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'worklog.db')
    const db = new DatabaseSync(path)
    db.exec(`
      CREATE TABLE jobs (job_id TEXT PRIMARY KEY NOT NULL) STRICT;
      CREATE TABLE items (job_id TEXT NOT NULL, key TEXT NOT NULL, source_version TEXT NOT NULL,
        proof_id TEXT, PRIMARY KEY (job_id, key)) STRICT;
      CREATE TABLE deps (job_id TEXT NOT NULL, item_key TEXT NOT NULL, dep_key TEXT NOT NULL,
        PRIMARY KEY (job_id, item_key, dep_key)) STRICT;
      INSERT INTO jobs VALUES ('old');
      INSERT INTO items VALUES ('old','parent','v1','proof-1'), ('old','child','v1',NULL);
      INSERT INTO deps VALUES ('old','child','parent');
    `)
    db.close()
    const first = new Worklog(path)
    const assignment = JSON.parse(JSON.stringify(first.begin('old', 'child')))
    first.close()
    assert.equal(assignment.fence, 1)
    assert.equal(assignment.deps[0].proofId, 'proof-1')
    const restored = new Worklog(path)
    try {
      restored.proveAssignment(assignment, 'proof-2')
      assert.deepEqual(restored.snapshot('old').map(x=>x.proofId), ['proof-2', 'proof-1'])
    } finally { restored.close() }
  })

  it('rejects relabelled assignments even for identical jobs, items and fences', t => {
    const log = new Worklog(':memory:')
    t.after(() => log.close())
    for (const job of ['one', 'two']) log.create(job, items)
    const original = JSON.parse(JSON.stringify(log.begin('one', 'a')))
    assert.throws(() => log.proveAssignment({...original, jobId: 'two'}, 'wrong-job'), /binding/)
    assert.throws(() => log.proveAssignment({...original, key: 'u'}, 'wrong-item'), /binding/)
    assert.throws(() => log.proveAssignment({...original, assignmentTag: undefined}, 'unbound'), /binding/)
    assert.deepEqual(log.ready('two'), ['a','u'])
    log.proveAssignment(original, 'right-job')
    assert.deepEqual(log.ready('one'), ['b','c','u'])
  })

  it('preserves single-worker prove, ready order, snapshot shape, and scoped revise', t => {
    const w = new Worklog(':memory:')
    t.after(() => w.close())
    w.create('job-1', items)
    assert.deepEqual(w.ready('job-1'), ['a', 'u'])

    assert.throws(() => w.prove('job-1', 'b', 'v1', 'pb1'))
    assert.throws(() => w.prove('job-1', 'a', 'v2', 'pa1'))
    w.prove('job-1', 'a', 'v1', 'pa1')
    w.prove('job-1', 'a', 'v1', 'pa1')
    assert.throws(() => w.prove('job-1', 'a', 'v1', 'pa2'))

    w.prove('job-1', 'u', 'v1', 'pu1')
    w.prove('job-1', 'b', 'v1', 'pb1')
    w.prove('job-1', 'c', 'v1', 'pc1')
    w.prove('job-1', 'd', 'v1', 'pd1')
    assert.deepEqual(w.ready('job-1'), [])

    w.revise('job-1', 'b', 'v2')
    assert.deepEqual(w.ready('job-1'), ['b'])
    assert.throws(() => w.prove('job-1', 'b', 'v1', 'pb2'))
    assert.deepEqual(w.snapshot('job-1'), [
      { key: 'a', sourceVersion: 'v1', proofId: 'pa1', dependsOn: [] },
      { key: 'b', sourceVersion: 'v2', proofId: null, dependsOn: ['a'] },
      { key: 'c', sourceVersion: 'v1', proofId: 'pc1', dependsOn: ['a'] },
      { key: 'd', sourceVersion: 'v1', proofId: null, dependsOn: ['b', 'c'] },
      { key: 'u', sourceVersion: 'v1', proofId: 'pu1', dependsOn: [] },
    ])
  })

  it('rejects stale child assignment after parent revise and reproof across reopen', t => {
    const dir = mkdtempSync(join(tmpdir(), 'cutroom-worklog-'))
    let w2
    t.after(() => { w2?.close(); rmSync(dir, { recursive: true, force: true }) })
    const db = join(dir, 'worklog.db')

    const w1 = new Worklog(db)
    w1.create('job-r', items)
    assert.throws(() => w1.begin('job-r', 'b'))
    w1.proveAssignment(w1.begin('job-r', 'a'), 'pa1')
    assert.throws(() => w1.begin('job-r', 'a'))

    const staleChild = w1.begin('job-r', 'b')
    assert.equal(Object.isFrozen(staleChild), true)
    assert.equal(Object.isFrozen(staleChild.deps), true)
    assert.equal(Object.isFrozen(staleChild.deps[0]), true)

    // Parent revised while child worker is in flight; child sourceVersion stays v1
    w1.revise('job-r', 'a', 'v2')
    w1.close()

    w2 = new Worklog(db)
    w2.proveAssignment(w2.begin('job-r', 'a'), 'pa2')
    assert.throws(() => w2.proveAssignment(staleChild, 'pb-stale'))
    assert.throws(() => w2.proveAssignment(JSON.parse(JSON.stringify(staleChild)), 'pb-stale'))

    const freshChild = w2.begin('job-r', 'b')
    assert.ok(freshChild.fence > staleChild.fence)
    w2.proveAssignment(freshChild, 'pb-fresh')
    assert.equal(w2.snapshot('job-r').find(x => x.key === 'b').proofId, 'pb-fresh')
  })

  it('rejects ABA and repeated sourceVersion assignments across reopen', t => {
    const dir = mkdtempSync(join(tmpdir(), 'cutroom-worklog-aba-'))
    let w2
    t.after(() => { w2?.close(); rmSync(dir, { recursive: true, force: true }) })
    const db = join(dir, 'worklog.db')

    const w1 = new Worklog(db)
    w1.create('job-aba', items)
    w1.prove('job-aba', 'a', 'v1', 'pa1')
    const abaChild = w1.begin('job-aba', 'b')

    // ABA: v1 -> v2 -> v1, then reopen and reprove with identical v1 and pa1
    w1.revise('job-aba', 'a', 'v2')
    w1.revise('job-aba', 'a', 'v1')
    w1.close()

    w2 = new Worklog(db)
    w2.prove('job-aba', 'a', 'v1', 'pa1')
    assert.throws(() => w2.proveAssignment(abaChild, 'pb-aba-stale'))

    // Direct repeated sourceVersion revision also bumps fence and rejects in-flight child
    const preRepeat = w2.begin('job-aba', 'b')
    w2.revise('job-aba', 'a', 'v1')
    w2.prove('job-aba', 'a', 'v1', 'pa1')
    assert.throws(() => w2.proveAssignment(preRepeat, 'pb-repeat-stale'))

    const postRepeat = w2.begin('job-aba', 'b')
    assert.ok(postRepeat.fence > preRepeat.fence)
    w2.proveAssignment(postRepeat, 'pb-ok')
    assert.equal(w2.snapshot('job-aba').find(x => x.key === 'b').proofId, 'pb-ok')
  })

  it('isolates stale parallel jobs and parallel workers on the same item', t => {
    const w = new Worklog(':memory:')
    t.after(() => w.close())
    w.create('job-1', items)
    w.create('job-2', items)
    w.prove('job-1', 'a', 'v1', 'pa1')
    w.prove('job-2', 'a', 'v1', 'pa1')

    const j1Stale = w.begin('job-1', 'b')
    const j2Live = w.begin('job-2', 'b')
    const j1Unrelated = w.begin('job-1', 'u')

    // Revising job-1 fences job-1 descendants only; job-2 and job-1 unrelated work survive
    w.revise('job-1', 'a', 'v2')
    w.prove('job-1', 'a', 'v2', 'pa2')
    assert.throws(() => w.proveAssignment(j1Stale, 'pb-stale'))
    assert.throws(() => w.proveAssignment({ ...j2Live, jobId: 'job-1' }, 'pb-cross'))
    w.proveAssignment(j2Live, 'pb-j2')
    w.proveAssignment(j1Unrelated, 'pu-j1')

    // Competing parallel workers on the same fresh assignment cannot overwrite proof
    const wA = w.begin('job-1', 'b')
    const wB = w.begin('job-1', 'b')
    w.proveAssignment(wA, 'pb-win')
    w.proveAssignment(wA, 'pb-win')
    assert.throws(() => w.proveAssignment(wB, 'pb-lose'))
    assert.equal(w.snapshot('job-1').find(x => x.key === 'b').proofId, 'pb-win')
    assert.equal(w.snapshot('job-2').find(x => x.key === 'b').proofId, 'pb-j2')
  })

  it('rejects mismatched create on restart, cycles, unknown deps, and duplicate keys atomically', t => {
    const dir = mkdtempSync(join(tmpdir(), 'cutroom-worklog-val-'))
    let w2
    t.after(() => { w2?.close(); rmSync(dir, { recursive: true, force: true }) })
    const db = join(dir, 'worklog.db')

    const w1 = new Worklog(db)
    w1.create('job-m', items)
    w1.prove('job-m', 'a', 'v1', 'pa1')
    w1.close()

    w2 = new Worklog(db)
    w2.create('job-m', [...items].reverse())
    assert.throws(() => w2.create('job-m', items.slice(0, 4)))
    assert.throws(() => w2.create('job-m', items.map(x => x.key === 'a' ? { ...x, sourceVersion: 'v9' } : x)))
    assert.throws(() => w2.create('job-m', items.map(x => x.key === 'u' ? { ...x, dependsOn: ['a'] } : x)))
    assert.equal(w2.snapshot('job-m').find(x => x.key === 'a').proofId, 'pa1')

    assert.throws(() => w2.create('c1', [{ key: 'a', dependsOn: ['a'], sourceVersion: 'v1' }]))
    assert.throws(() => w2.create('c2', [{ key: 'a', dependsOn: ['b'], sourceVersion: 'v1' }, { key: 'b', dependsOn: ['a'], sourceVersion: 'v1' }]))
    assert.throws(() => w2.create('u1', [{ key: 'a', dependsOn: ['missing'], sourceVersion: 'v1' }]))
    assert.throws(() => w2.create('d1', [{ key: 'a', dependsOn: [], sourceVersion: 'v1' }, { key: 'a', dependsOn: [], sourceVersion: 'v2' }]))
    assert.deepEqual(w2.snapshot('c1'), [])
    assert.deepEqual(w2.ready('u1'), [])
  })
})
