const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export const MAX_LIMIT = 16
// Coordinate callers sharing a Worklog handle. Separate processes still need
// an external owner for the job. This guard never authorizes desktop input.
const activeJobs = new WeakMap()

function validateInputs({ worklog, jobId, workers, signal, limit }) {
  if (!worklog || typeof worklog.ready !== 'function' || typeof worklog.begin !== 'function' ||
      typeof worklog.proveAssignment !== 'function' || typeof worklog.snapshot !== 'function') {
    throw new TypeError('Invalid worklog')
  }
  if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 256) {
    throw new TypeError('Invalid jobId')
  }
  if (!Array.isArray(workers) || workers.length === 0 || Array.from(workers).some(w => typeof w !== 'function')) {
    throw new TypeError('Invalid workers')
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be an integer in 1..${MAX_LIMIT}`)
  }
  if (signal !== undefined && (
    !signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean' ||
    typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'
  )) {
    throw new TypeError('Invalid signal')
  }
}

function summarize(worklog, jobId, { cancelled, hadFailure }) {
  const snap = worklog.snapshot(jobId)
  const proved = snap.filter(r => r.proofId !== null).map(r => r.key).sort(cmp)
  const missing = snap.filter(r => r.proofId === null).map(r => r.key).sort(cmp)
  const status = cancelled ? 'cancelled' : (missing.length === 0 && !hadFailure ? 'complete' : 'partial')
  return { status, proved, missing }
}

// Bounded read-only work scheduler over Worklog ready/begin/proveAssignment.
// Runs distinct ready keys concurrently on disjoint workers, at most one attempt per key,
// keeping independent progress and failing closed on errors, staleness, or cancellation.
export async function runReady({ worklog, jobId, workers, signal, limit = 2 } = {}) {
  validateInputs({ worklog, jobId, workers, signal, limit })

  const initialSnap = worklog.snapshot(jobId)
  if (!Array.isArray(initialSnap) || initialSnap.length === 0) {
    throw Error('Unknown or empty job')
  }
  if (signal?.aborted) {
    return summarize(worklog, jobId, { cancelled: true, hadFailure: false })
  }

  const running = activeJobs.get(worklog) ?? new Set()
  if (running.has(jobId)) throw Error('Job already running on this worklog')
  activeJobs.set(worklog, running)
  running.add(jobId)
  try {
    return await schedule({ worklog, jobId, workers: workers.slice(), signal, limit })
  } finally {
    running.delete(jobId)
  }
}

async function schedule({ worklog, jobId, workers, signal, limit }) {
  const maxInFlight = Math.min(limit, workers.length)
  const freeWorkers = Array.from({ length: maxInFlight }, (_, i) => i)
  const attempted = new Set()
  const inFlight = new Set()
  let cancelled = false
  let hadFailure = false

  let resolveAbort
  const abortPromise = signal
    ? new Promise(resolve => { resolveAbort = resolve })
    : null
  const onAbort = () => {
    cancelled = true
    resolveAbort?.()
  }
  if (signal) signal.addEventListener('abort', onAbort, { once: true })

  async function runOne(workerIndex, assignment) {
    let proofId
    try {
      proofId = await workers[workerIndex](assignment, signal)
    } catch {
      hadFailure = true
      return
    }
    if (cancelled || signal?.aborted) return
    if (typeof proofId !== 'string' || proofId.trim().length === 0 || proofId.length > 256) {
      hadFailure = true
      return
    }
    try {
      worklog.proveAssignment(assignment, proofId)
    } catch {
      hadFailure = true
    }
  }

  try {
    while (!cancelled && !signal?.aborted) {
      if (freeWorkers.length > 0) {
        const candidates = worklog.ready(jobId).filter(k => !attempted.has(k))
        for (const key of candidates) {
          if (freeWorkers.length === 0 || cancelled || signal?.aborted) break
          attempted.add(key)
          let assignment
          try {
            assignment = worklog.begin(jobId, key)
          } catch {
            hadFailure = true
            continue
          }
          const workerIndex = freeWorkers.shift()
          const p = runOne(workerIndex, assignment).finally(() => {
            inFlight.delete(p)
            freeWorkers.push(workerIndex)
          })
          inFlight.add(p)
        }
      }

      if (inFlight.size === 0) break
      if (abortPromise) {
        await Promise.race([...inFlight, abortPromise])
      } else {
        await Promise.race(inFlight)
      }
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
  }

  return summarize(worklog, jobId, { cancelled: cancelled || Boolean(signal?.aborted), hadFailure })
}
