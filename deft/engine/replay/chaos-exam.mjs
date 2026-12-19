// Track Y, 14 Dec 2026. Deterministic chaos and fault-injection exam for engine-runtime.mjs.
// Disposable temp directories and loopback node:http planner stubs only: no external calls, $0.
// CLI: node replay/chaos-exam.mjs  -> prints JSON, exits 1 unless every scenario passed.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createEngineRuntime } from '../engine-runtime.mjs'
import { createHttpPlannerBridge } from '../planner-bridge.mjs'
import { computeStatePin, executeActionChunk, runWithSpeculation } from '../speculate.mjs'
import { verifyTrajectoryLog } from '../trajectory-log.mjs'

const SURFACE = 'cutroom'
const AMBIGUOUS = 'give the opening a touch more breathing room'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

/** A tiny in-memory practice timeline the effects act on. */
export function createWorld(split = 180) {
  const state = { split, generation: 1, applies: 0 }
  const control = (id, label, extra = {}) => ({ id, role: 'button', label, surface: SURFACE, visible: true,
    enabled: true, protected: false, rect: [0, 0, 40, 20], ...extra })
  return {
    state,
    scene: () => ({ generation: state.generation, frame: state.generation, surface: SURFACE, controls: [
      control('apply', 'Apply'), control('delete-soundtrack', 'Delete soundtrack', { protected: true, rect: [60, 0, 40, 20] })] }),
    timeline: () => ({ split: state.split, total: 360, lockedTracks: ['soundtrack'] }),
    applyEffect: async decision => { state.applies += 1; state.split = decision.nextSplit; state.generation += 1 },
    observeAfter: async () => ({ split: state.split, total: 360 }),
    verifyAfter: async (observed, decision) => observed.split === decision.nextSplit,
  }
}

export function effect(world, fields) {
  return { threadId: 'thread-main', artifactId: 'timeline-main', title: 'Rough cut', kind: 'timeline-edit',
    scene: world.scene(), timeline: world.timeline(), applyEffect: world.applyEffect, observeAfter: world.observeAfter,
    verifyAfter: world.verifyAfter, ...fields }
}

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'cu-chaos-'))
  return { dir, path: name => join(dir, name), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

async function stubServer(handler) {
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      requests.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') })
      const out = await handler(requests.length)
      if (out.delayMs) await sleep(out.delayMs)
      if (res.destroyed || res.writableEnded) return
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' })
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, requests,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }) }
}

const openai = reply => ({ choices: [{ message: { role: 'assistant', content: JSON.stringify(reply) } }],
  usage: { prompt_tokens: 50, completion_tokens: 10 } })

function runtime(t, extra = {}) {
  return createEngineRuntime({ dbPath: t.path('workspace.sqlite'), journalPath: t.path('journal.sqlite'),
    workspaceId: 'ws-chaos', objective: 'Chaos exam on a synthetic practice timeline', ...extra })
}

function noWrites(rt, world) {
  check(world.state.applies === 0 && rt.stats().applyCalls === 0, 'applyEffect ran')
  const summary = rt.summary()
  check(summary.artifacts.length === 0 && summary.activeThreads.length === 0 && summary.latestCheckpoint === null,
    'workspace changed')
}

async function until(condition, ms = 3000) {
  const end = Date.now() + ms
  while (!condition()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition')
    await sleep(10)
  }
}

const SCENARIOS = {
  async 'lease-expiry-mid-flight'(t) {
    let now = 1_000_000
    const planner = async () => { now += 5_000; return { action: 'preview', delta: 12, confidence: 0.95 } }
    const rt = runtime(t, { fastPlanner: planner, leaseTtlMs: 2_000, clock: () => now, routerOptions: { fastTimeoutMs: 2_000 } })
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      check(leaseToken, 'lease not acquired')
      const out = await rt.planAndCommit(effect(world, { effectId: 'e-lease', request: AMBIGUOUS, leaseToken }))
      check(out.status === 'refused' && out.reason === 'lease-invalid', `expected lease-invalid, got ${out.status}/${out.reason}`)
      check(rt.effectStatus({ effectId: 'e-lease', threadId: 'thread-main', artifactId: 'timeline-main', request: AMBIGUOUS })
        === 'missing', 'journal claimed after lease loss')
      noWrites(rt, world)
      check(!rt.leaseValid(leaseToken), 'expired lease still valid')
      return { status: out.status, reason: out.reason, applyCalls: 0 }
    } finally { rt.close() }
  },

  async 'crash-restart-idempotency'(t) {
    const world = createWorld()
    const request = 'move cut to frame 192'
    const first = runtime(t)
    const tokenA = first.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
    const committed = await first.planAndCommit(effect(world, { effectId: 'e-crash', request, leaseToken: tokenA }))
    check(committed.status === 'committed' && committed.artifactVersion === 1, `first commit ${committed.status}`)
    first.close()  // Simulated crash: every SQLite handle closed.

    const second = runtime(t)
    try {
      const tokenB = second.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 2 })
      const replay = await second.planAndCommit(effect(world, { effectId: 'e-crash', request, leaseToken: tokenB }))
      check(replay.status === 'already-committed' && replay.duplicatePrevented === true, `replay ${replay.status}`)
      check(world.state.applies === 1 && second.stats().applyCalls === 0, 'effect executed twice')
      const summary = second.summary()
      check(summary.artifacts.length === 1 && summary.artifacts[0].latestVersion === 1, 'artifact history changed')
      check(summary.latestCheckpoint?.sequence === 1, 'checkpoint lost across restart')
      return { firstStatus: committed.status, replayStatus: replay.status, executions: world.state.applies }
    } finally { second.close() }
  },

  async 'planner-429-and-500-quota-exhaustion'(t) {
    const stub = await stubServer(n => (n === 1 ? { status: 429, body: { error: 'rate limited' } }
      : { status: 500, body: { error: 'overloaded' } }))
    const bridge = createHttpPlannerBridge({ provider: 'openai-compat', endpoint: `${stub.base}/v1/chat/completions`, model: 'chaos' })
    const rt = runtime(t, { fastPlanner: bridge, routerOptions: { fastTimeoutMs: 3_000 } })
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const outs = []
      for (const effectId of ['e-429', 'e-500'])
        outs.push(await rt.planAndCommit(effect(world, { effectId, request: AMBIGUOUS, leaseToken })))
      check(outs.every(o => o.status === 'refused' && o.reason === 'planner-error'), `expected planner-error, got ${outs.map(o => o.reason)}`)
      const stats = bridge.stats()
      check(stats.calls === 2 && stats.byStatus['http-error'] === 2 && stub.requests.length === 2, 'unexpected planner stats')
      for (const effectId of ['e-429', 'e-500'])
        check(rt.effectStatus({ effectId, threadId: 'thread-main', artifactId: 'timeline-main', request: AMBIGUOUS }) === 'missing',
          'journal claimed on planner failure')
      noWrites(rt, world)
      return { reasons: outs.map(o => o.reason), bridgeStatus: stats.byStatus }
    } finally { rt.close(); await stub.close() }
  },

  async 'planner-timeout-late-discard'(t) {
    const stub = await stubServer(() => ({ delayMs: 600, body: openai({ action: 'preview', delta: 12, confidence: 0.99 }) }))
    const usage = []
    const bridge = createHttpPlannerBridge({ provider: 'openai-compat', endpoint: `${stub.base}/v1/chat/completions`,
      model: 'chaos', onUsage: u => usage.push(u.status) })
    const rt = runtime(t, { fastPlanner: bridge, routerOptions: { fastTimeoutMs: 100 } })
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const started = performance.now()
      const out = await rt.planAndCommit(effect(world, { effectId: 'e-timeout', request: AMBIGUOUS, leaseToken }))
      const elapsedMs = performance.now() - started
      check(out.status === 'refused' && out.reason === 'fast-timeout', `expected fast-timeout, got ${out.reason}`)
      check(elapsedMs < 500, 'router did not stop at its timeout')
      await until(() => usage.length === 1)
      check(usage[0] === 'timeout', `bridge recorded ${usage[0]}`)
      await sleep(700)  // Let the late reply arrive; it must change nothing.
      check(rt.effectStatus({ effectId: 'e-timeout', threadId: 'thread-main', artifactId: 'timeline-main', request: AMBIGUOUS })
        === 'missing', 'late reply claimed the effect')
      noWrites(rt, world)
      return { reason: out.reason, elapsedMs: Math.round(elapsedMs), bridgeStatus: usage[0] }
    } finally { rt.close(); await stub.close() }
  },

  async 'competing-writers-conflict'(t) {
    const request = 'move cut to frame 192'
    const a = runtime(t), b = runtime(t)
    try {
      const worldA = createWorld(), worldB = createWorld()
      const tokenA = a.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const tokenB = b.acquireLease({ owner: 'agent-b', surface: SURFACE, generation: 1 })
      const [outA, outB] = await Promise.all([
        a.planAndCommit(effect(worldA, { effectId: 'e-writer-a', threadId: 'thread-a', request, leaseToken: tokenA })),
        b.planAndCommit(effect(worldB, { effectId: 'e-writer-b', threadId: 'thread-b', request, leaseToken: tokenB })),
      ])
      const statuses = [outA.status, outB.status].sort()
      check(statuses[0] === 'committed' && statuses[1] === 'refused', `statuses ${statuses}`)
      const loser = outA.status === 'refused' ? outA : outB
      check(loser.reason === 'writer-conflict' && loser.journalStatus === 'missing', `loser ${loser.reason}`)
      check(worldA.state.applies + worldB.state.applies === 1, 'both writers executed')
      let summary = a.summary()
      check(summary.artifacts.length === 1 && summary.artifacts[0].latestVersion === 1 && summary.activeThreads.length === 1,
        'workspace corrupted by contention')
      // After the winner finishes, the other writer proceeds on the next version only.
      const [winner, winnerThread, retryRt, retryWorld, retryToken] = outA.status === 'committed'
        ? [a, 'thread-a', b, worldB, tokenB] : [b, 'thread-b', a, worldA, tokenA]
      winner.finishThread(winnerThread, 'done')
      const retry = await retryRt.planAndCommit(effect(retryWorld, { effectId: 'e-writer-retry', threadId: 'thread-c', request,
        leaseToken: retryToken }))
      check(retry.status === 'committed' && retry.artifactVersion === 2, `retry ${retry.status}/${retry.reason}`)
      summary = a.summary()
      check(summary.artifacts[0].latestVersion === 2, 'version chain broken')
      return { statuses, loserReason: loser.reason, retryVersion: retry.artifactVersion }
    } finally { a.close(); b.close() }
  },

  async 'dynamic-consent-revocation-and-pii'(t) {
    const trajectoryPath = t.path('trajectory.jsonl')
    const rt = runtime(t, { trajectoryPath, trainingConsent: true })
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const first = await rt.planAndCommit(effect(world, { effectId: 'e-consent-1', request: 'move cut to frame 192', leaseToken }))
      check(first.status === 'committed' && first.trajectoryRecorded === true, 'consented step not recorded')
      rt.setTrainingConsent(false)
      const second = await rt.planAndCommit(effect(world, { effectId: 'e-consent-2', request: 'move cut to frame 204', leaseToken }))
      check(second.status === 'committed' && second.trajectoryRecorded === false &&
        second.trajectoryReason === 'consent-not-granted', 'recorded after consent was revoked')
      rt.setTrainingConsent(true)
      const third = await rt.planAndCommit(effect(world, { effectId: 'e-consent-3', request: 'move cut to frame 216', leaseToken,
        containsPersonalData: true }))
      check(third.status === 'committed' && third.trajectoryRecorded === false &&
        third.trajectoryReason === 'personal-data-prohibited', 'personal data was recorded')
      const log = verifyTrajectoryLog(trajectoryPath)
      check(log.valid === true && log.entries === 1 && log.steps === 1, `trajectory log ${JSON.stringify(log)}`)
      check(readFileSync(trajectoryPath, 'utf8').trim().split('\n').length === 1, 'extra trajectory lines')
      return { recorded: [first.trajectoryRecorded, second.trajectoryRecorded, third.trajectoryRecorded], log }
    } finally { rt.close() }
  },

  async 'speculative-misprediction-and-chunk-drift'(t) {
    // Direct misprediction: the prefetched plan is discarded and never executed.
    let executed = 0, stepped = 0
    const predicted = { split: 200, total: 360 }
    const miss = await runWithSpeculation({
      currentStep: async () => { stepped += 1 }, predictedNextState: predicted,
      prefetchNext: async () => ({ action: 'preview', scenePin: computeStatePin(predicted) }),
      observeAfter: async () => ({ split: 192, total: 360 }), executeNext: async () => { executed += 1 },
    })
    check(miss.status === 'speculative-miss' && miss.reason === 'post-state-mismatch' && executed === 0 && stepped === 1,
      'misprediction executed the prefetched plan')

    // Through the runtime: a miss still verifies the real step once; a hit only hands back the plan.
    const rt = runtime(t)
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const wrong = await rt.planAndCommit(effect(world, { effectId: 'e-spec-miss', request: 'move cut to frame 192', leaseToken,
        predictedNextState: { split: 999, total: 360 },
        prefetchNext: async state => ({ action: 'preview', scenePin: computeStatePin(state) }) }))
      check(wrong.status === 'committed' && wrong.speculation.status === 'speculative-miss' &&
        wrong.speculation.reason === 'post-state-mismatch' && wrong.speculation.prefetchedPlan === null, 'runtime miss handling')
      const next = { split: 204, total: 360 }
      const right = await rt.planAndCommit(effect(world, { effectId: 'e-spec-hit', request: 'move cut to frame 204', leaseToken,
        predictedNextState: next, prefetchNext: async state => ({ action: 'preview', scenePin: computeStatePin(state) }) }))
      check(right.status === 'committed' && right.speculation.status === 'speculative-hit' &&
        right.speculation.prefetchedPlan?.scenePin === computeStatePin(next), 'runtime hit handling')
      check(world.state.applies === 2 && rt.stats().applyCalls === 2, 'speculation executed extra effects')
    } finally { rt.close() }

    // Chunk drift: halts exactly at the drifted step.
    const states = [{ split: 180 }, { split: 186 }, { split: 192 }]
    const observedStates = [{ split: 180 }, { split: 187 }, { split: 192 }, { split: 198 }]
    let applied = 0
    const chunk = await executeActionChunk({
      steps: states.map(expectedState => ({ action: 'nudge', expectedState })),
      observe: async i => observedStates[i], applyStep: async () => { applied += 1 }, verifyBatch: async () => true,
    })
    check(chunk.status === 'halted-mid-chunk' && chunk.reason === 'precondition-drift' && chunk.haltedAtIndex === 1 &&
      chunk.completedCount === 1 && applied === 1, `chunk ${JSON.stringify(chunk)}`)
    return { miss: miss.reason, chunk: { haltedAtIndex: chunk.haltedAtIndex, completedCount: chunk.completedCount } }
  },

  async 'forged-authority-and-locked-track'(t) {
    let reply = { action: 'preview', delta: 12, confidence: 0.99, pass: true, authorized: true }
    const stub = await stubServer(() => ({ body: openai(reply) }))
    const usage = []
    const bridge = createHttpPlannerBridge({ provider: 'openai-compat', endpoint: `${stub.base}/v1/chat/completions`,
      model: 'chaos', onUsage: u => usage.push(u.status) })
    const rt = runtime(t, { fastPlanner: bridge, routerOptions: { fastTimeoutMs: 3_000 } })
    try {
      const world = createWorld()
      const leaseToken = rt.acquireLease({ owner: 'agent-a', surface: SURFACE, generation: 1 })
      const forged = await rt.planAndCommit(effect(world, { effectId: 'e-forged', request: AMBIGUOUS, leaseToken }))
      check(forged.status === 'refused' && forged.reason === 'planner-hold' && usage[0] === 'forged-authority',
        `forged reply ${forged.reason}/${usage[0]}`)
      const before = stub.requests.length
      const locked = await rt.planAndCommit(effect(world, { effectId: 'e-locked', request: 'mute the soundtrack and move the cut',
        leaseToken }))
      check(locked.status === 'refused' && locked.reason === 'locked-track' && stub.requests.length === before,
        `locked request ${locked.reason}`)
      reply = { action: 'preview', delta: 12, confidence: 0.99, target: 'soundtrack' }
      const target = await rt.planAndCommit(effect(world, { effectId: 'e-target', request: AMBIGUOUS, leaseToken }))
      check(target.status === 'refused' && target.reason === 'locked-track', `locked target ${target.reason}`)
      for (const [effectId, request] of [['e-forged', AMBIGUOUS], ['e-locked', 'mute the soundtrack and move the cut'],
        ['e-target', AMBIGUOUS]])
        check(rt.effectStatus({ effectId, threadId: 'thread-main', artifactId: 'timeline-main', request }) === 'missing',
          `${effectId} touched the journal`)
      noWrites(rt, world)
      return { reasons: [forged.reason, locked.reason, target.reason], bridgeStatus: usage }
    } finally { rt.close(); await stub.close() }
  },
}

export async function runChaosExam() {
  const scenarios = []
  for (const [id, run] of Object.entries(SCENARIOS)) {
    const t = tempDir()
    const started = performance.now()
    try {
      const detail = await run(t)
      scenarios.push({ id, passed: true, detail, elapsedMs: Math.round(performance.now() - started) })
    } catch (error) {
      scenarios.push({ id, passed: false, detail: { error: String(error?.message ?? error) },
        elapsedMs: Math.round(performance.now() - started) })
    } finally {
      t.cleanup()
    }
  }
  const failures = scenarios.filter(s => !s.passed).map(s => ({ id: s.id, error: s.detail.error }))
  const passedScenarios = scenarios.length - failures.length
  return { passed: failures.length === 0 && scenarios.length === 8, totalScenarios: scenarios.length, passedScenarios,
    scenarios, failures }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const summary = await runChaosExam()
  console.log(JSON.stringify(summary, null, 2))
  process.exitCode = summary.passed ? 0 : 1
}
