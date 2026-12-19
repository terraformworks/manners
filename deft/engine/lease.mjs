import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'

export const LEASE_TTL_MS = 30_000

// Single-process desktop input lease state machine.
// Exclusive ownership, 30s TTL, fail-closed on expiry or clock fault until explicit rearm().
export class Lease {
  #now
  #ttlMs = LEASE_TTL_MS
  #lastNow = null
  #fenced = false
  #generation = 0
  #owner = null
  #token = null
  #expiresAt = -Infinity

  constructor({ now = () => performance.now() } = {}) {
    if (typeof now !== 'function') {
      throw new TypeError('Lease option "now" must be a function')
    }
    this.#now = now
  }

  #readNow() {
    let t
    try {
      t = this.#now()
    } catch {
      this.fence()
      return null
    }
    if (typeof t !== 'number' || !Number.isFinite(t) || (this.#lastNow !== null && t < this.#lastNow)) {
      this.fence()
      return null
    }
    this.#lastNow = t
    return t
  }

  #sync() {
    const t = this.#readNow()
    if (t === null) return null
    if (this.#token !== null && t >= this.#expiresAt) {
      this.fence()
    }
    return t
  }

  acquire(owner) {
    if (this.#token !== null && this.#sync() === null) return null
    if (this.#fenced || this.#token !== null) return null
    if (typeof owner !== 'string' || owner.trim().length === 0) return null
    const t = this.#readNow()
    if (t === null) return null
    const expiresAt = t + this.#ttlMs
    if (!Number.isFinite(expiresAt)) {
      this.fence()
      return null
    }
    this.#generation += 1
    this.#owner = owner
    this.#token = `${this.#generation}-${randomBytes(16).toString('hex')}`
    this.#expiresAt = expiresAt
    return this.#token
  }

  valid(token) {
    if (this.#token === null) return false
    if (this.#sync() === null || this.#token === null) return false
    return typeof token === 'string' && token === this.#token
  }

  renew(token) {
    if (this.#token === null) return false
    const t = this.#sync()
    if (t === null || this.#token === null) return false
    if (typeof token !== 'string' || token !== this.#token) return false
    const expiresAt = t + this.#ttlMs
    if (!Number.isFinite(expiresAt)) {
      this.fence()
      return false
    }
    this.#expiresAt = expiresAt
    return true
  }

  fence() {
    this.#generation += 1
    this.#fenced = true
    this.#owner = null
    this.#token = null
    this.#expiresAt = -Infinity
  }

  rearm() {
    if (this.#token !== null) {
      const t = this.#sync()
      if (t === null || this.#token !== null) return
    }
    this.#fenced = false
  }

  release(token) {
    if (this.#token === null) return false
    if (this.#sync() === null || this.#token === null) return false
    if (typeof token !== 'string' || token !== this.#token) return false
    this.#generation += 1
    this.#owner = null
    this.#token = null
    this.#expiresAt = -Infinity
    return true
  }
}
