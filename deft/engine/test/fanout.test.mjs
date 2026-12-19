import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { generateCatalog } from '../browser/catalog.mjs'
import { fanoutRequests, runFanout } from '../replay/fanout.mjs'

function freshDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cutroom-fanout-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const truth = seed => {
  const { code, revision, title, quantity } = generateCatalog(seed).target
  return { code, revision, title, quantity }
}
// Dummy reader: answers from the generator after a short, seed-dependent delay. No browser.
const honest = calls => async request => {
  calls?.push(request.seed)
  await sleep(2 + (request.seed % 5))
  return truth(request.seed)
}
const readersOf = (n, make) => Array.from({ length: n }, (_, i) => make(i))

describe('replay.runFanout', () => {
  it('fans 100 reads over four readers once each, in request order, and reopens with no lookups', async t => {
    const out = freshDir(t)
    const calls = []
    const result = await runFanout({ out, readers: readersOf(4, () => honest(calls)) })
    const saved = JSON.parse(readFileSync(join(out, 'fanout.json'), 'utf8'))
    assert.deepEqual(Object.keys(saved).toSorted(),
      ['count', 'lookupP50Ms', 'lookupP95Ms', 'maxInFlight', 'reopenLookups', 'rows', 'verified', 'wallMs', 'workers'])
    assert.equal(saved.count, 100)
    assert.equal(saved.workers, 4)
    assert.equal(saved.maxInFlight, 4)
    assert.equal(saved.verified, 100)
    assert.equal(saved.reopenLookups, 0)
    assert.equal(calls.length, 100)
    assert.equal(new Set(calls).size, 100)
    assert.deepEqual(saved.rows.map(r => r.seed), fanoutRequests(100).map(r => r.seed))
    assert.equal(saved.rows[0].seed, 300)
    assert.equal(saved.rows.at(-1).seed, 201)
    for (const row of saved.rows) {
      const { seed, worker, startedMs, endedMs, ...record } = row
      assert.deepEqual(record, truth(seed))
      assert(Number.isInteger(worker) && worker >= 0 && worker < 4)
      assert(0 <= startedMs && startedMs < endedMs && endedMs <= saved.wallMs)
    }
    assert.deepEqual(new Set(saved.rows.map(r => r.worker)), new Set([0, 1, 2, 3]))
    const spans = saved.rows.map(r => r.endedMs - r.startedMs).toSorted((a, b) => a - b)
    assert.equal(saved.lookupP50Ms, spans[49])
    assert.equal(saved.lookupP95Ms, spans[94])
    assert.equal(result.wallMs, saved.wallMs)
    await assert.rejects(runFanout({ out, readers: readersOf(4, () => honest()) }), /fresh/)
  })

  it('runs a single reader serially', async t => {
    const out = freshDir(t)
    const result = await runFanout({ out, readers: [honest()], count: 3 })
    assert.equal(result.maxInFlight, 1)
    assert.deepEqual(result.rows.map(r => r.worker), [0, 0, 0])
    // The ledger schedules by key. Returned rows use the original request order.
    const actual = result.rows.toSorted((a,b) => a.startedMs - b.startedMs)
    for (let i = 1; i < actual.length; i++) assert(actual[i].startedMs >= actual[i-1].endedMs)
  })

  it('fails closed without a report when any reader fails', async t => {
    const out = freshDir(t)
    const readers = readersOf(3, i => async request => {
      if (i === 1) throw Error('synthetic lookup failure')
      return honest()(request)
    })
    await assert.rejects(runFanout({ out, readers, count: 20 }), /reader failures/)
    assert.equal(existsSync(join(out, 'fanout.json')), false)
  })

  for (const [name, spoof] of [
    ['a wrong revision', seed => ({ ...truth(seed), revision: generateCatalog(seed).decoys[0].revision })],
    ['another seed\'s record', seed => truth(seed + 1)],
    ['a wrong quantity', seed => ({ ...truth(seed), quantity: truth(seed).quantity + 1 })],
    ['an empty object', () => ({})],
    ['no result', () => undefined],
  ]) {
    it(`rejects ${name} and writes no report`, async t => {
      const out = freshDir(t)
      const readers = readersOf(2, () => async request => {
        await sleep(1)
        return request.seed === 299 ? spoof(request.seed) : truth(request.seed)
      })
      await assert.rejects(runFanout({ out, readers, count: 5 }), /Batch ended partial/)
      assert.equal(existsSync(join(out, 'fanout.json')), false)
    })
  }

  it('rejects zero results even when every reader returns nothing', async t => {
    const out = freshDir(t)
    await assert.rejects(runFanout({ out, readers: readersOf(3, () => async () => null), count: 6 }), /Batch ended partial/)
    assert.equal(existsSync(join(out, 'fanout.json')), false)
  })

  it('refuses invalid readers and counts', async t => {
    const out = freshDir(t)
    const same = honest()
    await assert.rejects(runFanout({ out, readers: [] }), /readers/)
    await assert.rejects(runFanout({ out, readers: readersOf(13, () => honest()) }), /readers/)
    await assert.rejects(runFanout({ out, readers: [same, same] }), /distinct/)
    await assert.rejects(runFanout({ out, readers: [honest(), 'x'] }), /functions/)
    await assert.rejects(runFanout({ out, readers: [honest()], count: 0 }), /count/)
    await assert.rejects(runFanout({ out, readers: [honest()], count: 301 }), /count/)
    await assert.rejects(runFanout({ out: join(out, 'missing'), readers: [honest()] }), /existing folder/)
  })
})
