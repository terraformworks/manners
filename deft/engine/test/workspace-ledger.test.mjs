// CU lead, 14 Dec 2026. Unit tests for workspace-ledger.mjs. Temporary SQLite files only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LedgerError, WorkspaceLedger } from '../workspace-ledger.mjs'

const SHA = n => String(n).repeat(64).slice(0, 64)
const A = SHA(1), B = SHA(2), C = SHA(3)

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-ledger-'))
  const path = join(dir, 'ledger.sqlite')
  let tick = 0
  const open = () => {
    const ledger = new WorkspaceLedger(path, { now: () => `2026-12-14T10:00:00.${String(++tick).padStart(3, '0')}Z` })
    t.after(() => { try { ledger.close() } catch {} })
    return ledger
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { path, open }
}

function seed(ledger, id = 'trailer') {
  ledger.createWorkspace({ id, objective: 'Tighten the 60 s trailer without moving the music.',
    contextItems: ['Six shots, 1800 frames at 30 fps', 'Bed track is locked'] })
}

const code = expected => error => error instanceof LedgerError && error.code === expected

test('the whole workspace survives close and reopen, and the summary is deeply frozen', t => {
  const { open } = fixture(t)
  const first = open()
  seed(first)
  first.openThread({ workspaceId: 'trailer', threadId: 'pacing', title: 'Tighten pacing', ownerAgent: 'cu-editor',
    targetResource: 'timeline/rough-cut' })
  first.openThread({ workspaceId: 'trailer', threadId: 'notes', title: 'Collect notes', ownerAgent: 'cu-notes' })
  first.updateThreadStatus('trailer', 'notes', 'waiting', 'Waiting for Arnav on Shot2.')
  first.publishArtifactVersion({ workspaceId: 'trailer', artifactId: 'cut-plan', title: 'Cut plan', kind: 'edit-plan',
    contentSha256: A, authorThreadId: 'pacing' })
  first.publishArtifactVersion({ workspaceId: 'trailer', artifactId: 'cut-plan', title: 'Cut plan v2', kind: 'edit-plan',
    contentSha256: B, authorThreadId: 'pacing', parentVersion: 1 })
  first.attachFeedback({ workspaceId: 'trailer', feedbackId: 'pause', anchorType: 'timestamp', anchorRef: '00:18',
    note: 'Keep this pause.' })
  first.attachFeedback({ workspaceId: 'trailer', feedbackId: 'shot2', anchorType: 'scene', anchorRef: 'Shot2',
    note: 'Too long.', threadId: 'pacing' })
  first.saveCheckpoint('trailer', { summary: 'Plan v2 drafted.', openQuestions: ['Keep the Shot2 hold?'] })
  const before = first.renderSummary('trailer')
  first.close()

  const reopened = open()
  const after = reopened.renderSummary('trailer')
  assert.deepEqual(after, before)
  assert.deepEqual(Object.keys(after), ['workspace', 'activeThreads', 'waitingThreads', 'artifacts', 'unresolvedFeedback',
    'latestCheckpoint'])
  assert.deepEqual(after.workspace.contextItems, ['Six shots, 1800 frames at 30 fps', 'Bed track is locked'])
  assert.deepEqual(after.activeThreads.map(x => [x.threadId, x.targetResource]), [['pacing', 'timeline/rough-cut']])
  assert.deepEqual(after.waitingThreads.map(x => [x.threadId, x.summary]), [['notes', 'Waiting for Arnav on Shot2.']])
  assert.deepEqual(after.artifacts.map(a => [a.artifactId, a.latestVersion, a.contentSha256, a.title]),
    [['cut-plan', 2, B, 'Cut plan v2']])
  assert.deepEqual(after.unresolvedFeedback.map(f => [f.feedbackId, f.anchorType, f.anchorRef, f.threadId]),
    [['pause', 'timestamp', '00:18', null], ['shot2', 'scene', 'Shot2', 'pacing']])
  assert.equal(after.latestCheckpoint.sequence, 1)
  for (const part of [after, after.workspace, after.workspace.contextItems, after.activeThreads[0], after.artifacts[0],
    after.unresolvedFeedback[0].previousRefs, after.latestCheckpoint.openQuestions, after.latestCheckpoint.threads[0]])
    assert.ok(Object.isFrozen(part))
  assert.throws(() => { after.activeThreads.push({}) }, TypeError)
})

test('one active writer per target resource; done, failed and paused release the lock', t => {
  const { open } = fixture(t)
  const ledger = open()
  seed(ledger)
  seed(ledger, 'other')
  const thread = (workspaceId, threadId) => ledger.openThread({ workspaceId, threadId, title: threadId,
    ownerAgent: 'agent-' + threadId, targetResource: 'timeline/rough-cut' })
  thread('trailer', 'a')
  assert.throws(() => thread('trailer', 'b'), code('WRITER_CONFLICT'))
  assert.throws(() => thread('other', 'b'), code('WRITER_CONFLICT'))
  assert.deepEqual(ledger.renderSummary('trailer').activeThreads.map(x => x.threadId), ['a'])

  ledger.updateThreadStatus('trailer', 'a', 'waiting', 'Waiting on a decision.')
  assert.throws(() => thread('trailer', 'b'), code('WRITER_CONFLICT'), 'waiting still holds the lock')

  ledger.updateThreadStatus('trailer', 'a', 'paused', 'Paused for review.')
  thread('trailer', 'b')
  assert.throws(() => ledger.updateThreadStatus('trailer', 'a', 'working'), code('WRITER_CONFLICT'),
    'resuming must re-acquire the lock')
  assert.equal(ledger.renderSummary('trailer').activeThreads.length, 1)

  ledger.updateThreadStatus('trailer', 'b', 'done', 'Pacing pass finished.')
  assert.equal(ledger.updateThreadStatus('trailer', 'a', 'working').status, 'working')
  ledger.updateThreadStatus('trailer', 'a', 'failed', 'Render crashed.')
  thread('other', 'c')
  // Threads without a target resource never contend.
  ledger.openThread({ workspaceId: 'trailer', threadId: 'notes-1', title: 'Notes', ownerAgent: 'n1' })
  ledger.openThread({ workspaceId: 'trailer', threadId: 'notes-2', title: 'Notes', ownerAgent: 'n2' })
})

test('the database itself refuses a second active writer', t => {
  const { path, open } = fixture(t)
  const ledger = open()
  seed(ledger)
  ledger.openThread({ workspaceId: 'trailer', threadId: 'a', title: 'A', ownerAgent: 'x', targetResource: 'r' })
  ledger.openThread({ workspaceId: 'trailer', threadId: 'b', title: 'B', ownerAgent: 'y' })
  const raw = new DatabaseSync(path)
  t.after(() => raw.close())
  assert.throws(() => raw.prepare("UPDATE threads SET target_resource='r' WHERE thread_id='b'").run(), /UNIQUE/)
})

test('thread status transitions are validated', t => {
  const { open } = fixture(t)
  const ledger = open()
  seed(ledger)
  ledger.openThread({ workspaceId: 'trailer', threadId: 'a', title: 'A', ownerAgent: 'x' })
  assert.throws(() => ledger.updateThreadStatus('trailer', 'a', 'working'), code('ILLEGAL_TRANSITION'))
  assert.throws(() => ledger.updateThreadStatus('trailer', 'a', 'sleeping'), code('INVALID_INPUT'))
  assert.throws(() => ledger.updateThreadStatus('trailer', 'missing', 'done'), code('NOT_FOUND'))
  ledger.updateThreadStatus('trailer', 'a', 'paused')
  assert.throws(() => ledger.updateThreadStatus('trailer', 'a', 'done'), code('ILLEGAL_TRANSITION'))
  ledger.updateThreadStatus('trailer', 'a', 'working')
  ledger.updateThreadStatus('trailer', 'a', 'done', 'Finished.')
  for (const status of ['working', 'waiting', 'paused', 'failed'])
    assert.throws(() => ledger.updateThreadStatus('trailer', 'a', status), code('ILLEGAL_TRANSITION'))
  assert.throws(() => ledger.openThread({ workspaceId: 'trailer', threadId: 'a', title: 'A', ownerAgent: 'x' }),
    code('DUPLICATE'))
})

test('artifact versions use optimistic concurrency and are immutable', t => {
  const { path, open } = fixture(t)
  const ledger = open()
  seed(ledger)
  ledger.openThread({ workspaceId: 'trailer', threadId: 'a', title: 'A', ownerAgent: 'x' })
  ledger.openThread({ workspaceId: 'trailer', threadId: 'b', title: 'B', ownerAgent: 'y' })
  const publish = (contentSha256, parentVersion, authorThreadId = 'a', extra = {}) => ledger.publishArtifactVersion({
    workspaceId: 'trailer', artifactId: 'cut-plan', title: 'Cut plan', kind: 'edit-plan', contentSha256,
    authorThreadId, parentVersion, ...extra })
  assert.deepEqual([publish(A).version, publish(B, 1).version], [1, 2])
  assert.throws(() => publish(C), code('VERSION_CONFLICT'), 'a second first version')
  assert.throws(() => publish(C, 1), code('VERSION_CONFLICT'), 'stale parent')
  assert.throws(() => publish(C, 5), code('VERSION_CONFLICT'), 'future parent')
  // Two threads race from the same parent: the first wins, the second must rebase.
  assert.equal(publish(C, 2, 'a').version, 3)
  assert.throws(() => publish(A, 2, 'b'), code('VERSION_CONFLICT'))
  assert.equal(publish(A, 3, 'b').version, 4)
  assert.throws(() => publish(A, 4, 'a', { kind: 'script' }), code('INVALID_INPUT'))
  ledger.updateThreadStatus('trailer', 'b', 'paused')
  assert.throws(() => publish(B, 4, 'b'), code('ILLEGAL_TRANSITION'), 'only working threads publish')
  assert.throws(() => publish(B, 4, 'ghost'), code('NOT_FOUND'))
  const history = ledger.artifactHistory('trailer', 'cut-plan')
  assert.deepEqual(history.map(v => [v.version, v.parentVersion, v.contentSha256, v.authorThreadId]),
    [[1, null, A, 'a'], [2, 1, B, 'a'], [3, 2, C, 'a'], [4, 3, A, 'b']])
  const raw = new DatabaseSync(path)
  t.after(() => raw.close())
  assert.throws(() => raw.prepare('UPDATE artifact_versions SET content_sha256=? WHERE version=1').run(B), /immutable/)
  assert.throws(() => raw.prepare('DELETE FROM artifact_versions').run(), /immutable/)
  assert.equal(ledger.artifactHistory('trailer', 'cut-plan').length, 4)
})

test('a thread holding an artifact as its target resource is the only one that may publish it', t => {
  const { open } = fixture(t)
  const ledger = open()
  seed(ledger)
  ledger.openThread({ workspaceId: 'trailer', threadId: 'owner', title: 'Owner', ownerAgent: 'x', targetResource: 'cut-plan' })
  ledger.openThread({ workspaceId: 'trailer', threadId: 'other', title: 'Other', ownerAgent: 'y' })
  const publish = authorThreadId => ledger.publishArtifactVersion({ workspaceId: 'trailer', artifactId: 'cut-plan',
    title: 'Cut plan', kind: 'edit-plan', contentSha256: A, authorThreadId })
  assert.throws(() => publish('other'), code('WRITER_CONFLICT'))
  assert.equal(publish('owner').version, 1)
})

test('timestamp and scene feedback persists and rebinds across timeline revisions', t => {
  const { open } = fixture(t)
  const first = open()
  seed(first)
  first.openThread({ workspaceId: 'trailer', threadId: 'pacing', title: 'Pacing', ownerAgent: 'x' })
  first.publishArtifactVersion({ workspaceId: 'trailer', artifactId: 'cut-plan', title: 'Cut plan', kind: 'edit-plan',
    contentSha256: A, authorThreadId: 'pacing' })
  first.attachFeedback({ workspaceId: 'trailer', feedbackId: 'pause', anchorType: 'timestamp', anchorRef: '00:18',
    note: 'Keep this pause.' })
  first.attachFeedback({ workspaceId: 'trailer', feedbackId: 'shot2', anchorType: 'scene', anchorRef: 'Shot2',
    note: 'Trim the end.', threadId: 'pacing' })
  first.attachFeedback({ workspaceId: 'trailer', feedbackId: 'plan', anchorType: 'artifact', anchorRef: 'cut-plan@v1',
    note: 'Approve this version first.' })
  first.close()

  const second = open()
  // A revision moved the pause three seconds later and renamed the shot slot.
  const moved = second.rebindFeedback('trailer', 'pause', '00:21')
  assert.deepEqual([moved.anchorRef, moved.previousRefs, moved.revision, moved.note], ['00:21', ['00:18'], 1, 'Keep this pause.'])
  second.rebindFeedback('trailer', 'pause', '0:01:02.500')
  second.rebindFeedback('trailer', 'shot2', 'Shot3')
  assert.throws(() => second.rebindFeedback('trailer', 'pause', '00:75'), code('INVALID_INPUT'))
  assert.throws(() => second.rebindFeedback('trailer', 'pause', '0:01:02.500'), code('INVALID_INPUT'))
  assert.throws(() => second.rebindFeedback('trailer', 'plan', 'cut-plan@v2'), code('NOT_FOUND'))
  assert.throws(() => second.rebindFeedback('trailer', 'missing', '00:01'), code('NOT_FOUND'))
  second.close()

  const third = open()
  const open3 = third.renderSummary('trailer').unresolvedFeedback
  assert.deepEqual(open3.map(f => [f.feedbackId, f.anchorRef, f.previousRefs, f.revision]), [
    ['pause', '0:01:02.500', ['00:18', '00:21'], 2], ['shot2', 'Shot3', ['Shot2'], 1], ['plan', 'cut-plan@v1', [], 0]])
  const resolved = third.resolveFeedback('trailer', 'shot2', 'Trimmed 12 frames in plan v2.')
  assert.deepEqual([resolved.status, resolved.resolution], ['resolved', 'Trimmed 12 frames in plan v2.'])
  assert.throws(() => third.resolveFeedback('trailer', 'shot2', 'Again.'), code('ILLEGAL_TRANSITION'))
  assert.throws(() => third.rebindFeedback('trailer', 'shot2', 'Shot4'), code('ILLEGAL_TRANSITION'))
  assert.deepEqual(third.renderSummary('trailer').unresolvedFeedback.map(f => f.feedbackId), ['pause', 'plan'])
  for (const [anchorType, anchorRef, expected] of [['timestamp', '18', 'INVALID_INPUT'], ['timestamp', '00:18:99', 'INVALID_INPUT'],
    ['scene', '', 'INVALID_INPUT'], ['artifact', 'ghost', 'NOT_FOUND'], ['artifact', 'cut-plan@v0', 'INVALID_INPUT'],
    ['frame', '18', 'INVALID_INPUT']])
    assert.throws(() => third.attachFeedback({ workspaceId: 'trailer', feedbackId: 'x', anchorType, anchorRef, note: 'n' }),
      code(expected), `${anchorType} ${anchorRef}`)
  assert.throws(() => third.attachFeedback({ workspaceId: 'trailer', feedbackId: 'pause', anchorType: 'scene',
    anchorRef: 'Shot1', note: 'n' }), code('DUPLICATE'))
  assert.throws(() => third.attachFeedback({ workspaceId: 'trailer', feedbackId: 'y', anchorType: 'scene',
    anchorRef: 'Shot1', note: 'n', threadId: 'ghost' }), code('NOT_FOUND'))
})

test('checkpoints capture thread state and support pause and resume after reopening', t => {
  const { open } = fixture(t)
  const first = open()
  seed(first)
  assert.equal(first.renderSummary('trailer').latestCheckpoint, null)
  first.openThread({ workspaceId: 'trailer', threadId: 'pacing', title: 'Pacing', ownerAgent: 'x', targetResource: 'timeline' })
  const one = first.saveCheckpoint('trailer', { summary: 'Started pacing.' })
  assert.deepEqual([one.sequence, one.openQuestions, one.costUsd], [1, [], 0])
  first.updateThreadStatus('trailer', 'pacing', 'paused', 'Paused before Shot4.')
  first.saveCheckpoint('trailer', { summary: 'Paused for the night.', openQuestions: ['Swap Shot3 and Shot5?'], costUsd: 0.42 })
  first.close()

  const second = open()
  const view = second.renderSummary('trailer')
  assert.deepEqual(view.activeThreads, [])
  assert.deepEqual(view.latestCheckpoint.threads, [{ threadId: 'pacing', status: 'paused', summary: 'Paused before Shot4.' }])
  assert.deepEqual([view.latestCheckpoint.sequence, view.latestCheckpoint.summary, view.latestCheckpoint.openQuestions,
    view.latestCheckpoint.costUsd], [2, 'Paused for the night.', ['Swap Shot3 and Shot5?'], 0.42])
  assert.equal(second.updateThreadStatus('trailer', 'pacing', 'working', 'Resumed.').status, 'working')
  assert.deepEqual(second.renderSummary('trailer').activeThreads.map(x => x.summary), ['Resumed.'])
  for (const bad of [{ summary: '' }, { summary: 's', costUsd: -1 }, { summary: 's', costUsd: Number.NaN },
    { summary: 's', costUsd: '1' }, { summary: 's', openQuestions: 'why' }, { summary: 's', openQuestions: [''] }])
    assert.throws(() => second.saveCheckpoint('trailer', bad), code('INVALID_INPUT'))
  assert.throws(() => second.saveCheckpoint('ghost', { summary: 's' }), code('NOT_FOUND'))
})

test('strict input validation', t => {
  const { open } = fixture(t)
  assert.throws(() => new WorkspaceLedger(''), code('INVALID_INPUT'))
  assert.throws(() => new WorkspaceLedger(42), code('INVALID_INPUT'))
  const ledger = open()
  seed(ledger)
  assert.throws(() => seed(ledger), code('DUPLICATE'))
  for (const input of [{ id: '', objective: 'o' }, { id: '../x', objective: 'o' }, { id: 'a b', objective: 'o' },
    { id: 'ok', objective: '' }, { id: 'ok', objective: 'move \u202e' }, { id: 'ok', objective: 'o', contextItems: 'x' },
    { id: 'ok', objective: 'o', contextItems: ['fine', 7] }, { id: 'ok', objective: 'line\nbreak' }])
    assert.throws(() => ledger.createWorkspace(input), code('INVALID_INPUT'), JSON.stringify(input))
  assert.throws(() => ledger.renderSummary('ghost'), code('NOT_FOUND'))
  assert.throws(() => ledger.openThread({ workspaceId: 'ghost', threadId: 'a', title: 'A', ownerAgent: 'x' }), code('NOT_FOUND'))
  for (const input of [{ threadId: '', title: 'A', ownerAgent: 'x' }, { threadId: 'a', title: '', ownerAgent: 'x' },
    { threadId: 'a', title: 'A', ownerAgent: 'bad agent' }, { threadId: 'a', title: 'A', ownerAgent: 'x', targetResource: 7 }])
    assert.throws(() => ledger.openThread({ workspaceId: 'trailer', ...input }), code('INVALID_INPUT'))
  ledger.openThread({ workspaceId: 'trailer', threadId: 'a', title: 'A', ownerAgent: 'x' })
  const base = { workspaceId: 'trailer', artifactId: 'plan', title: 'Plan', kind: 'edit-plan', contentSha256: A,
    authorThreadId: 'a' }
  for (const change of [{ contentSha256: 'A'.repeat(64) }, { contentSha256: 'a'.repeat(63) }, { kind: 'Edit Plan' },
    { artifactId: 'plan@v1' }, { parentVersion: 0 }, { parentVersion: 1.5 }, { parentVersion: '1' }, { title: '' }])
    assert.throws(() => ledger.publishArtifactVersion({ ...base, ...change }), code('INVALID_INPUT'), JSON.stringify(change))
  assert.deepEqual(ledger.renderSummary('trailer').artifacts, [])
})

// ---- Wave 15 security regressions (cross-provider audit, 14 Dec 2026) ----

test('H1: zero-width, BOM, soft hyphen and Unicode Tag format characters are rejected', t => {
  const { open } = fixture(t)
  const ledger = open()
  seed(ledger)
  for (const ch of ['​', '‌', '‍', '⁠', '­', '﻿', '\u{E0041}', '‮']) {
    assert.throws(() => ledger.createWorkspace({ id: `ws-${ch.codePointAt(0).toString(16)}`, objective: `mute the au${ch}dio` }),
      code('INVALID_INPUT'), ch.codePointAt(0).toString(16))
    assert.throws(() => ledger.openThread({ workspaceId: 'trailer', threadId: 'zw', title: `Pa${ch}cing`, ownerAgent: 'cu-editor' }),
      code('INVALID_INPUT'))
  }
  // Ordinary non-ASCII text is still accepted.
  ledger.openThread({ workspaceId: 'trailer', threadId: 'fr', title: 'Équilibrer le montage – 2ᵉ passe', ownerAgent: 'cu-editor' })
})

test('L2: clock stamps are validated like every other text field', t => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-ledger-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [i, bad] of ['   ', 'stamp​', 'stamp\u0007', 'x'.repeat(65)].entries()) {
    const ledger = new WorkspaceLedger(join(dir, `l${i}.sqlite`), { now: () => bad })
    t.after(() => ledger.close())
    assert.throws(() => ledger.createWorkspace({ id: 'ws', objective: 'x' }), code('INVALID_INPUT'), JSON.stringify(bad))
  }
})

test('L2: a failed open throws cleanly instead of leaking a half-initialized ledger', t => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-ledger-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'not-a-db.sqlite')
  writeFileSync(path, 'this is not a SQLite database, just text padded out'.repeat(40))
  assert.throws(() => new WorkspaceLedger(path))
  rmSync(path)
  const ledger = new WorkspaceLedger(path)  // The path is reusable once the bad file is gone.
  ledger.close()
})

test('M8: renderSummary reads one snapshot and leaves no transaction open', t => {
  const { open } = fixture(t)
  const writer = open(), reader = open()
  seed(writer)
  writer.openThread({ workspaceId: 'trailer', threadId: 'pacing', title: 'Tighten pacing', ownerAgent: 'cu-editor',
    targetResource: 'timeline/rough-cut' })
  const before = reader.renderSummary('trailer')
  assert.equal(before.activeThreads.length, 1)
  // The reader can still write right after a summary, so its read transaction was committed.
  reader.saveCheckpoint('trailer', { summary: 'Snapshot taken.' })
  writer.publishArtifactVersion({ workspaceId: 'trailer', artifactId: 'timeline/rough-cut', title: 'Rough cut', kind: 'timeline',
    contentSha256: A, authorThreadId: 'pacing' })
  const after = reader.renderSummary('trailer')
  assert.equal(after.artifacts.length, 1)
  assert.equal(after.latestCheckpoint.summary, 'Snapshot taken.')
  assert.throws(() => reader.renderSummary('missing'), code('NOT_FOUND'))
  reader.saveCheckpoint('trailer', { summary: 'Still writable after a failed read.' })
})
