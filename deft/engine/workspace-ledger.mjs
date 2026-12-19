// CU lead, 14 Dec 2026. Durable living-workspace ledger.
// "The conversation is where you direct the work. The workspace is where the work lives."
// One SQLite file holds workspaces, named threads, versioned artifacts, anchored feedback and
// checkpoints. It records state only: it never runs work, grants authority or performs input.
import { DatabaseSync } from 'node:sqlite'

export const THREAD_STATUSES = Object.freeze(['working', 'waiting', 'paused', 'done', 'failed'])
export const ANCHOR_TYPES = Object.freeze(['timestamp', 'scene', 'artifact'])
// Statuses that hold the single-writer lock on a thread's target resource.
const HOLDS_LOCK = new Set(['working', 'waiting'])
const TRANSITIONS = Object.freeze({
  working: ['waiting', 'paused', 'done', 'failed'],
  waiting: ['working', 'paused', 'done', 'failed'],
  paused: ['working', 'waiting', 'failed'],
  done: [],
  failed: [],
})

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/
const SHA_RE = /^[0-9a-f]{64}$/
const KIND_RE = /^[a-z][a-z0-9-]{0,63}$/
const TIMESTAMP_RE = /^(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?:\.(\d{1,3}))?$/
const ARTIFACT_REF_RE = /^([A-Za-z0-9][A-Za-z0-9._:/-]{0,127})(?:@v([1-9]\d{0,8}))?$/
// Cc controls and every Cf format character (bidi controls, zero-width, BOM, Unicode Tags).
const UNSAFE_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u

export class LedgerError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'LedgerError'
    this.code = code
  }
}

const fail = (code, message) => { throw new LedgerError(code, message) }

function checkId(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value)) fail('INVALID_INPUT', `Invalid ${label}`)
  return value
}

function checkText(value, label, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || UNSAFE_RE.test(value))
    fail('INVALID_INPUT', `Invalid ${label}`)
  return value
}

function checkList(value, label, maxItems = 64, maxText = 500) {
  if (!Array.isArray(value) || value.length > maxItems) fail('INVALID_INPUT', `Invalid ${label}`)
  return value.map((item, i) => checkText(item, `${label}[${i}]`, maxText))
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner)
    Object.freeze(value)
  }
  return value
}

export class WorkspaceLedger {
  #db
  #now

  constructor(dbPath, { now = () => new Date().toISOString() } = {}) {
    if (typeof dbPath !== 'string' || dbPath.length === 0) fail('INVALID_INPUT', 'Invalid database path')
    if (typeof now !== 'function') fail('INVALID_INPUT', 'Invalid clock')
    this.#now = now
    this.#db = new DatabaseSync(dbPath)
    try {
      this.#init()
    } catch (error) {
      try { this.#db.close() } catch {}  // Never leak the handle on a failed open.
      throw error
    }
  }

  #init() {
    this.#db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA fullfsync=ON;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY NOT NULL, objective TEXT NOT NULL, context TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS threads (
        workspace_id TEXT NOT NULL, thread_id TEXT NOT NULL, title TEXT NOT NULL,
        owner_agent TEXT NOT NULL, target_resource TEXT,
        status TEXT NOT NULL CHECK (status IN ('working','waiting','paused','done','failed')),
        summary TEXT, seq INTEGER NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, thread_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_writer_per_resource ON threads (target_resource)
        WHERE target_resource IS NOT NULL AND status IN ('working','waiting');
      CREATE TABLE IF NOT EXISTS artifacts (
        workspace_id TEXT NOT NULL, artifact_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
        latest_version INTEGER NOT NULL CHECK (latest_version >= 1),
        PRIMARY KEY (workspace_id, artifact_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS artifact_versions (
        workspace_id TEXT NOT NULL, artifact_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 1),
        title TEXT NOT NULL, content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
        author_thread_id TEXT NOT NULL, parent_version INTEGER, created_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, artifact_id, version),
        CHECK ((version = 1 AND parent_version IS NULL) OR parent_version = version - 1),
        FOREIGN KEY (workspace_id, artifact_id) REFERENCES artifacts(workspace_id, artifact_id),
        FOREIGN KEY (workspace_id, author_thread_id) REFERENCES threads(workspace_id, thread_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS artifact_versions_no_update BEFORE UPDATE ON artifact_versions
        BEGIN SELECT RAISE(ABORT, 'artifact versions are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS artifact_versions_no_delete BEFORE DELETE ON artifact_versions
        BEGIN SELECT RAISE(ABORT, 'artifact versions are immutable'); END;
      CREATE TABLE IF NOT EXISTS feedback_anchors (
        workspace_id TEXT NOT NULL, feedback_id TEXT NOT NULL,
        anchor_type TEXT NOT NULL CHECK (anchor_type IN ('timestamp','scene','artifact')),
        anchor_ref TEXT NOT NULL, previous_refs TEXT NOT NULL, note TEXT NOT NULL, thread_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('open','resolved')), resolution TEXT,
        revision INTEGER NOT NULL CHECK (revision >= 0), seq INTEGER NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, feedback_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
        FOREIGN KEY (workspace_id, thread_id) REFERENCES threads(workspace_id, thread_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS checkpoints (
        workspace_id TEXT NOT NULL, sequence INTEGER NOT NULL CHECK (sequence >= 1),
        summary TEXT NOT NULL, open_questions TEXT NOT NULL, cost_usd REAL NOT NULL CHECK (cost_usd >= 0),
        threads TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, sequence),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
      ) STRICT;
    `)
  }

  close() {
    this.#db.close()
  }

  #tx(fn) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.#db.exec('COMMIT')
      return out
    } catch (error) {
      try { this.#db.exec('ROLLBACK') } catch {}
      throw error
    }
  }

  #stamp() {
    const value = this.#now()
    if (typeof value !== 'string' || !value.trim() || value.length > 64 || UNSAFE_RE.test(value))
      fail('INVALID_INPUT', 'Clock returned an invalid stamp')
    return value
  }

  /** One read snapshot: every query in fn sees the same committed WAL state. */
  #snapshot(fn) {
    if (this.#db.isTransaction) return fn()
    this.#db.exec('BEGIN DEFERRED')
    try {
      const out = fn()
      this.#db.exec('COMMIT')
      return out
    } catch (error) {
      try { this.#db.exec('ROLLBACK') } catch {}
      throw error
    }
  }

  #workspace(workspaceId) {
    checkId(workspaceId, 'workspaceId')
    const row = this.#db.prepare('SELECT * FROM workspaces WHERE id=?').get(workspaceId)
    if (!row) fail('NOT_FOUND', `Unknown workspace ${workspaceId}`)
    return row
  }

  #thread(workspaceId, threadId) {
    checkId(threadId, 'threadId')
    const row = this.#db.prepare('SELECT * FROM threads WHERE workspace_id=? AND thread_id=?').get(workspaceId, threadId)
    if (!row) fail('NOT_FOUND', `Unknown thread ${threadId}`)
    return row
  }

  #nextSeq(table, workspaceId) {
    return this.#db.prepare(`SELECT coalesce(max(seq), 0) + 1 AS next FROM ${table} WHERE workspace_id=?`)
      .get(workspaceId).next
  }

  #lockHolder(resource, exceptThread) {
    const row = this.#db.prepare(`SELECT workspace_id, thread_id FROM threads WHERE target_resource=? AND
      status IN ('working','waiting')`).get(resource)
    if (row && !(exceptThread && row.workspace_id === exceptThread[0] && row.thread_id === exceptThread[1])) return row
    return null
  }

  createWorkspace({ id, objective, contextItems = [] } = {}) {
    checkId(id, 'workspace id')
    checkText(objective, 'objective', 2000)
    const context = checkList(contextItems, 'contextItems')
    return this.#tx(() => {
      if (this.#db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id)) fail('DUPLICATE', `Workspace ${id} exists`)
      const createdAt = this.#stamp()
      this.#db.prepare('INSERT INTO workspaces VALUES (?,?,?,?)').run(id, objective, JSON.stringify(context), createdAt)
      return deepFreeze({ id, objective, contextItems: context, createdAt })
    })
  }

  openThread({ workspaceId, threadId, title, ownerAgent, targetResource } = {}) {
    checkId(threadId, 'threadId')
    checkText(title, 'title', 200)
    checkId(ownerAgent, 'ownerAgent')
    if (targetResource !== undefined && targetResource !== null) checkId(targetResource, 'targetResource')
    const resource = targetResource ?? null
    return this.#tx(() => {
      this.#workspace(workspaceId)
      if (this.#db.prepare('SELECT 1 FROM threads WHERE workspace_id=? AND thread_id=?').get(workspaceId, threadId))
        fail('DUPLICATE', `Thread ${threadId} exists`)
      if (resource) {
        const holder = this.#lockHolder(resource)
        if (holder) fail('WRITER_CONFLICT', `${resource} is held by ${holder.workspace_id}/${holder.thread_id}`)
      }
      const updatedAt = this.#stamp()
      this.#db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?)').run(workspaceId, threadId, title, ownerAgent,
        resource, 'working', null, this.#nextSeq('threads', workspaceId), updatedAt)
      return deepFreeze({ workspaceId, threadId, title, ownerAgent, targetResource: resource, status: 'working',
        summary: null, updatedAt })
    })
  }

  updateThreadStatus(workspaceId, threadId, status, summary) {
    if (!THREAD_STATUSES.includes(status)) fail('INVALID_INPUT', 'Invalid status')
    if (summary !== undefined && summary !== null) checkText(summary, 'summary', 2000)
    return this.#tx(() => {
      this.#workspace(workspaceId)
      const thread = this.#thread(workspaceId, threadId)
      if (!TRANSITIONS[thread.status].includes(status))
        fail('ILLEGAL_TRANSITION', `Cannot move ${threadId} from ${thread.status} to ${status}`)
      // Resuming re-acquires the writer lock; another thread may hold it by now.
      if (thread.target_resource && HOLDS_LOCK.has(status) && !HOLDS_LOCK.has(thread.status)) {
        const holder = this.#lockHolder(thread.target_resource, [workspaceId, threadId])
        if (holder) fail('WRITER_CONFLICT', `${thread.target_resource} is held by ${holder.workspace_id}/${holder.thread_id}`)
      }
      const updatedAt = this.#stamp()
      const nextSummary = summary ?? thread.summary
      this.#db.prepare('UPDATE threads SET status=?, summary=?, updated_at=? WHERE workspace_id=? AND thread_id=?')
        .run(status, nextSummary, updatedAt, workspaceId, threadId)
      return deepFreeze({ workspaceId, threadId, title: thread.title, ownerAgent: thread.owner_agent,
        targetResource: thread.target_resource, status, summary: nextSummary, updatedAt })
    })
  }

  publishArtifactVersion({ workspaceId, artifactId, title, kind, contentSha256, authorThreadId, parentVersion } = {}) {
    checkId(artifactId, 'artifactId')
    if (artifactId.includes('@')) fail('INVALID_INPUT', 'Invalid artifactId')
    checkText(title, 'title', 200)
    if (typeof kind !== 'string' || !KIND_RE.test(kind)) fail('INVALID_INPUT', 'Invalid kind')
    if (typeof contentSha256 !== 'string' || !SHA_RE.test(contentSha256)) fail('INVALID_INPUT', 'Invalid contentSha256')
    if (parentVersion !== undefined && parentVersion !== null &&
        (!Number.isSafeInteger(parentVersion) || parentVersion < 1)) fail('INVALID_INPUT', 'Invalid parentVersion')
    const parent = parentVersion ?? null
    return this.#tx(() => {
      this.#workspace(workspaceId)
      const author = this.#thread(workspaceId, authorThreadId)
      if (author.status !== 'working') fail('ILLEGAL_TRANSITION', `Thread ${authorThreadId} is ${author.status}, not working`)
      const holder = this.#lockHolder(artifactId, [workspaceId, authorThreadId])
      if (holder) fail('WRITER_CONFLICT', `${artifactId} is held by ${holder.workspace_id}/${holder.thread_id}`)
      const current = this.#db.prepare('SELECT * FROM artifacts WHERE workspace_id=? AND artifact_id=?')
        .get(workspaceId, artifactId)
      const latest = current ? current.latest_version : null
      if (parent !== latest)
        fail('VERSION_CONFLICT', `Expected parent version ${latest ?? 'none'}, received ${parent ?? 'none'}`)
      if (current && current.kind !== kind) fail('INVALID_INPUT', `Artifact ${artifactId} is a ${current.kind}`)
      const version = (latest ?? 0) + 1
      const createdAt = this.#stamp()
      if (current) {
        this.#db.prepare('UPDATE artifacts SET title=?, latest_version=? WHERE workspace_id=? AND artifact_id=?')
          .run(title, version, workspaceId, artifactId)
      } else {
        this.#db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?)').run(workspaceId, artifactId, title, kind, version)
      }
      this.#db.prepare('INSERT INTO artifact_versions VALUES (?,?,?,?,?,?,?,?)').run(workspaceId, artifactId, version,
        title, contentSha256, authorThreadId, parent, createdAt)
      return deepFreeze({ workspaceId, artifactId, version, parentVersion: parent, title, kind, contentSha256,
        authorThreadId, createdAt })
    })
  }

  artifactHistory(workspaceId, artifactId) {
    this.#workspace(workspaceId)
    checkId(artifactId, 'artifactId')
    const rows = this.#db.prepare(`SELECT * FROM artifact_versions WHERE workspace_id=? AND artifact_id=?
      ORDER BY version`).all(workspaceId, artifactId)
    return deepFreeze(rows.map(r => ({ version: r.version, parentVersion: r.parent_version, title: r.title,
      contentSha256: r.content_sha256, authorThreadId: r.author_thread_id, createdAt: r.created_at })))
  }

  #checkAnchor(workspaceId, anchorType, anchorRef) {
    if (anchorType === 'timestamp') {
      if (typeof anchorRef !== 'string' || !TIMESTAMP_RE.test(anchorRef)) fail('INVALID_INPUT', 'Invalid timestamp anchor')
    } else if (anchorType === 'scene') {
      checkText(anchorRef, 'scene anchor', 128)
    } else if (anchorType === 'artifact') {
      const match = typeof anchorRef === 'string' ? ARTIFACT_REF_RE.exec(anchorRef) : null
      if (!match) fail('INVALID_INPUT', 'Invalid artifact anchor')
      const artifact = this.#db.prepare('SELECT latest_version FROM artifacts WHERE workspace_id=? AND artifact_id=?')
        .get(workspaceId, match[1])
      if (!artifact || (match[2] && Number(match[2]) > artifact.latest_version))
        fail('NOT_FOUND', `Unknown artifact anchor ${anchorRef}`)
    } else {
      fail('INVALID_INPUT', 'Invalid anchorType')
    }
    return anchorRef
  }

  #feedbackView(row) {
    return deepFreeze({ feedbackId: row.feedback_id, anchorType: row.anchor_type, anchorRef: row.anchor_ref,
      previousRefs: JSON.parse(row.previous_refs), note: row.note, threadId: row.thread_id, status: row.status,
      resolution: row.resolution, revision: row.revision, updatedAt: row.updated_at })
  }

  #feedback(workspaceId, feedbackId) {
    checkId(feedbackId, 'feedbackId')
    const row = this.#db.prepare('SELECT * FROM feedback_anchors WHERE workspace_id=? AND feedback_id=?')
      .get(workspaceId, feedbackId)
    if (!row) fail('NOT_FOUND', `Unknown feedback ${feedbackId}`)
    return row
  }

  attachFeedback({ workspaceId, feedbackId, anchorType, anchorRef, note, threadId } = {}) {
    checkId(feedbackId, 'feedbackId')
    checkText(note, 'note', 1000)
    return this.#tx(() => {
      this.#workspace(workspaceId)
      this.#checkAnchor(workspaceId, anchorType, anchorRef)
      if (threadId !== undefined && threadId !== null) this.#thread(workspaceId, threadId)
      if (this.#db.prepare('SELECT 1 FROM feedback_anchors WHERE workspace_id=? AND feedback_id=?').get(workspaceId, feedbackId))
        fail('DUPLICATE', `Feedback ${feedbackId} exists`)
      this.#db.prepare('INSERT INTO feedback_anchors VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(workspaceId, feedbackId,
        anchorType, anchorRef, '[]', note, threadId ?? null, 'open', null, 0,
        this.#nextSeq('feedback_anchors', workspaceId), this.#stamp())
      return this.#feedbackView(this.#feedback(workspaceId, feedbackId))
    })
  }

  /** Move open feedback to a new anchor of the same type, e.g. after a timeline revision. */
  rebindFeedback(workspaceId, feedbackId, newAnchorRef) {
    return this.#tx(() => {
      this.#workspace(workspaceId)
      const row = this.#feedback(workspaceId, feedbackId)
      if (row.status !== 'open') fail('ILLEGAL_TRANSITION', `Feedback ${feedbackId} is resolved`)
      this.#checkAnchor(workspaceId, row.anchor_type, newAnchorRef)
      if (newAnchorRef === row.anchor_ref) fail('INVALID_INPUT', 'Feedback is already bound there')
      const previous = [...JSON.parse(row.previous_refs), row.anchor_ref]
      this.#db.prepare(`UPDATE feedback_anchors SET anchor_ref=?, previous_refs=?, revision=revision+1, updated_at=?
        WHERE workspace_id=? AND feedback_id=?`).run(newAnchorRef, JSON.stringify(previous), this.#stamp(),
        workspaceId, feedbackId)
      return this.#feedbackView(this.#feedback(workspaceId, feedbackId))
    })
  }

  resolveFeedback(workspaceId, feedbackId, resolution) {
    checkText(resolution, 'resolution', 1000)
    return this.#tx(() => {
      this.#workspace(workspaceId)
      const row = this.#feedback(workspaceId, feedbackId)
      if (row.status !== 'open') fail('ILLEGAL_TRANSITION', `Feedback ${feedbackId} is already resolved`)
      this.#db.prepare(`UPDATE feedback_anchors SET status='resolved', resolution=?, updated_at=?
        WHERE workspace_id=? AND feedback_id=?`).run(resolution, this.#stamp(), workspaceId, feedbackId)
      return this.#feedbackView(this.#feedback(workspaceId, feedbackId))
    })
  }

  #threadsOf(workspaceId) {
    return this.#db.prepare('SELECT * FROM threads WHERE workspace_id=? ORDER BY seq').all(workspaceId)
      .map(r => ({ threadId: r.thread_id, title: r.title, ownerAgent: r.owner_agent, targetResource: r.target_resource,
        status: r.status, summary: r.summary, updatedAt: r.updated_at }))
  }

  #checkpointView(row) {
    return row ? { sequence: row.sequence, summary: row.summary, openQuestions: JSON.parse(row.open_questions),
      costUsd: row.cost_usd, threads: JSON.parse(row.threads), createdAt: row.created_at } : null
  }

  /** Record where the work stands, including every thread's status, so it can resume after a pause. */
  saveCheckpoint(workspaceId, { summary, openQuestions = [], costUsd = 0 } = {}) {
    checkText(summary, 'summary', 4000)
    const questions = checkList(openQuestions, 'openQuestions')
    if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0) fail('INVALID_INPUT', 'Invalid costUsd')
    return this.#tx(() => {
      this.#workspace(workspaceId)
      const sequence = this.#db.prepare('SELECT coalesce(max(sequence), 0) + 1 AS next FROM checkpoints WHERE workspace_id=?')
        .get(workspaceId).next
      const threads = this.#threadsOf(workspaceId).map(({ threadId, status, summary: s }) => ({ threadId, status, summary: s }))
      this.#db.prepare('INSERT INTO checkpoints VALUES (?,?,?,?,?,?,?)').run(workspaceId, sequence, summary,
        JSON.stringify(questions), costUsd, JSON.stringify(threads), this.#stamp())
      return deepFreeze(this.#checkpointView(this.#db.prepare(
        'SELECT * FROM checkpoints WHERE workspace_id=? AND sequence=?').get(workspaceId, sequence)))
    })
  }

  /** A deeply frozen view of the workspace, rebuilt entirely from durable rows. */
  renderSummary(workspaceId) {
    return this.#snapshot(() => this.#renderSummary(workspaceId))
  }

  #renderSummary(workspaceId) {
    const ws = this.#workspace(workspaceId)
    const threads = this.#threadsOf(workspaceId)
    const artifacts = this.#db.prepare(`SELECT a.artifact_id, a.title, a.kind, a.latest_version, v.content_sha256,
        v.author_thread_id, v.created_at FROM artifacts a JOIN artifact_versions v
        ON v.workspace_id=a.workspace_id AND v.artifact_id=a.artifact_id AND v.version=a.latest_version
        WHERE a.workspace_id=? ORDER BY a.artifact_id`).all(workspaceId)
      .map(r => ({ artifactId: r.artifact_id, title: r.title, kind: r.kind, latestVersion: r.latest_version,
        contentSha256: r.content_sha256, authorThreadId: r.author_thread_id, updatedAt: r.created_at }))
    const feedback = this.#db.prepare(`SELECT * FROM feedback_anchors WHERE workspace_id=? AND status='open'
      ORDER BY seq`).all(workspaceId).map(r => this.#feedbackView(r))
    const checkpoint = this.#db.prepare('SELECT * FROM checkpoints WHERE workspace_id=? ORDER BY sequence DESC LIMIT 1')
      .get(workspaceId)
    return deepFreeze({
      workspace: { id: ws.id, objective: ws.objective, contextItems: JSON.parse(ws.context), createdAt: ws.created_at },
      activeThreads: threads.filter(t => t.status === 'working'),
      waitingThreads: threads.filter(t => t.status === 'waiting'),
      artifacts,
      unresolvedFeedback: feedback,
      latestCheckpoint: this.#checkpointView(checkpoint),
    })
  }
}
