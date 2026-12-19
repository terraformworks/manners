import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Lease, LEASE_TTL_MS } from '../lease.mjs'

function makeClock(start = 0) {
  let time = start
  return {
    now: () => time,
    advance(ms) {
      time += ms
    },
    set(ms) {
      time = ms
    },
  }
}

describe('Lease', () => {
  it('uses performance.now() by default and validates constructor options', () => {
    const lease = new Lease()
    const token = lease.acquire('worker-default')
    assert.equal(typeof token, 'string')
    assert.match(token, /^[0-9]+-[0-9a-f]{32}$/)
    assert.equal(lease.valid(token), true)
    assert.equal(lease.release(token), true)
    assert.equal(lease.valid(token), false)

    assert.throws(() => new Lease({ now: 'not-a-function' }), TypeError)
    assert.throws(() => new Lease({ now: null }), TypeError)
  })

  it('enforces exclusive ownership and rejects invalid owners without fencing', () => {
    const clock = makeClock(100)
    const lease = new Lease({ now: clock.now })

    for (const badOwner of ['', '   ', null, undefined, 42, {}]) {
      assert.equal(lease.acquire(badOwner), null)
    }

    const tokenA = lease.acquire('worker-a')
    assert.equal(typeof tokenA, 'string')
    assert.equal(lease.valid(tokenA), true)

    assert.equal(lease.acquire('worker-b'), null)
    assert.equal(lease.acquire('worker-a'), null)
    assert.equal(lease.valid(tokenA), true)
  })

  it('enforces 30s TTL and extends TTL on renew()', () => {
    assert.equal(LEASE_TTL_MS, 30_000)

    const clock = makeClock(1_000)
    const lease = new Lease({ now: clock.now })
    const token = lease.acquire('worker-a')
    assert.ok(token)

    clock.advance(29_999)
    assert.equal(lease.valid(token), true)

    assert.equal(lease.renew(token), true)
    clock.advance(29_999)
    assert.equal(lease.valid(token), true)

    clock.advance(1)
    assert.equal(lease.valid(token), false)
    assert.equal(lease.renew(token), false)
    assert.equal(lease.acquire('worker-b'), null)
  })

  it('fails closed on expiry until explicit rearm() across all entry points', () => {
    // Expiry observed via valid()
    {
      const clock = makeClock(0)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      clock.advance(LEASE_TTL_MS)

      assert.equal(lease.valid(token), false)
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.equal(lease.valid(token), false)
      const next = lease.acquire('worker-b')
      assert.ok(next)
      assert.notEqual(next, token)
    }

    // Expiry observed directly via acquire()
    {
      const clock = makeClock(0)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      clock.advance(LEASE_TTL_MS)

      assert.equal(lease.acquire('worker-b'), null)
      assert.equal(lease.valid(token), false)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }

    // Expiry observed via renew()
    {
      const clock = makeClock(0)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      clock.advance(LEASE_TTL_MS)

      assert.equal(lease.renew(token), false)
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }

    // Expiry observed via release() must still fail closed
    {
      const clock = makeClock(0)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      clock.advance(LEASE_TTL_MS)

      assert.equal(lease.release(token), false)
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }

    // Direct rearm() after expiry clears expired lease and reallows acquire
    {
      const clock = makeClock(0)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      clock.advance(LEASE_TTL_MS + 500)

      lease.rearm()
      assert.equal(lease.valid(token), false)
      const next = lease.acquire('worker-b')
      assert.ok(next)
      assert.notEqual(next, token)
    }
  })

  it('fence() invalidates active and idle states; rearm() reallows acquire without revoking live leases', () => {
    const clock = makeClock(0)
    const lease = new Lease({ now: clock.now })

    // Fence while idle
    lease.fence()
    assert.equal(lease.acquire('worker-a'), null)
    lease.rearm()

    const tokenA = lease.acquire('worker-a')
    assert.ok(tokenA)

    // Calling rearm() while a live lease is unexpired does not drop it or permit a second holder
    clock.advance(10_000)
    lease.rearm()
    assert.equal(lease.valid(tokenA), true)
    assert.equal(lease.acquire('worker-b'), null)

    // Explicit fence() invalidates active lease and blocks acquire until rearm()
    lease.fence()
    lease.fence()
    assert.equal(lease.valid(tokenA), false)
    assert.equal(lease.renew(tokenA), false)
    assert.equal(lease.release(tokenA), false)
    assert.equal(lease.acquire('worker-b'), null)

    lease.rearm()
    lease.rearm()
    assert.equal(lease.valid(tokenA), false)
    const tokenB = lease.acquire('worker-b')
    assert.ok(tokenB)
    assert.notEqual(tokenB, tokenA)
    assert.equal(lease.valid(tokenB), true)
  })

  it('rejects stale tokens after release, fence, expiry, across instances, and for malformed values', () => {
    const clock = makeClock(0)
    const lease = new Lease({ now: clock.now })
    const otherLease = new Lease({ now: clock.now })
    const seen = new Set()

    // 1. Stale after release()
    const releasedToken = lease.acquire('worker-1')
    assert.ok(releasedToken)
    seen.add(releasedToken)
    assert.equal(lease.release(releasedToken), true)
    assert.equal(lease.valid(releasedToken), false)
    assert.equal(lease.renew(releasedToken), false)
    assert.equal(lease.release(releasedToken), false)

    // 2. Stale after fence() + rearm()
    const fencedToken = lease.acquire('worker-2')
    assert.ok(fencedToken)
    assert.equal(seen.has(fencedToken), false)
    seen.add(fencedToken)
    lease.fence()
    lease.rearm()
    assert.equal(lease.valid(fencedToken), false)
    assert.equal(lease.renew(fencedToken), false)
    assert.equal(lease.release(fencedToken), false)

    // 3. Stale after expiry + rearm()
    const expiredToken = lease.acquire('worker-3')
    assert.ok(expiredToken)
    assert.equal(seen.has(expiredToken), false)
    seen.add(expiredToken)
    clock.advance(LEASE_TTL_MS)
    assert.equal(lease.valid(expiredToken), false)
    lease.rearm()
    assert.equal(lease.valid(expiredToken), false)
    assert.equal(lease.renew(expiredToken), false)
    assert.equal(lease.release(expiredToken), false)

    // 4. Active holder cannot be disrupted by any stale, foreign, or malformed token
    const activeToken = lease.acquire('worker-4')
    assert.ok(activeToken)
    assert.equal(seen.has(activeToken), false)
    const foreignToken = otherLease.acquire('worker-foreign')
    assert.ok(foreignToken)

    for (const badToken of [
      releasedToken,
      fencedToken,
      expiredToken,
      foreignToken,
      '',
      null,
      undefined,
      123,
      {},
      [activeToken],
    ]) {
      assert.equal(lease.valid(badToken), false)
      assert.equal(lease.renew(badToken), false)
      assert.equal(lease.release(badToken), false)
    }

    // Active lease remained intact and unrenewed by stale calls
    assert.equal(lease.valid(activeToken), true)
    clock.advance(LEASE_TTL_MS - 1)
    assert.equal(lease.valid(activeToken), true)
    clock.advance(1)
    assert.equal(lease.valid(activeToken), false)
  })

  it('fails closed on non-monotonic, non-finite, or throwing clocks', () => {
    // Clock moving backwards
    {
      const clock = makeClock(10_000)
      const lease = new Lease({ now: clock.now })
      const token = lease.acquire('worker-a')
      assert.ok(token)

      clock.set(9_999)
      assert.equal(lease.valid(token), false)
      clock.set(10_001)
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }

    // Non-finite clock reading
    {
      let t = 0
      const lease = new Lease({ now: () => t })
      const token = lease.acquire('worker-a')
      assert.ok(token)

      t = Number.NaN
      assert.equal(lease.renew(token), false)
      t = 100
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }

    // Throwing clock reading
    {
      let broken = false
      const lease = new Lease({
        now() {
          if (broken) throw new Error('clock failure')
          return 100
        },
      })
      const token = lease.acquire('worker-a')
      assert.ok(token)

      broken = true
      assert.equal(lease.valid(token), false)
      broken = false
      assert.equal(lease.acquire('worker-b'), null)
      lease.rearm()
      assert.ok(lease.acquire('worker-b'))
    }
  })
})
