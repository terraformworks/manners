// Track Q (Wave 10), 14 Dec 2026. Consent-gated, hash-chained trajectory and
// human-taste preference-pair collector ("Designing for training from day one").
// Node 22.13+ ESM built-ins only; zero external dependencies.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';

export const GENESIS_SHA256 = '0'.repeat(64);
const FORMAT_VERSION = 1;
const MAX_DEPTH = 32;
const HEX64_RE = /^[0-9a-f]{64}$/;
const UNSAFE_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}\u2028\u2029]/u;
const SECURE_ROLE_RE = /secure|password|axsecuretextfield/i;

// Property keys that must never appear unredacted in training logs.
// Note: cryptographic hash pins (scenePin, statePin, sourcePin, indexPin, stockPin, hashPin) are excluded.
const SECRET_KEY_RE =
  /(?:pass(?:word|wd|code|phrase|wort|key)|secret|token|api[_-]?key|cookie|bearer|private[_-]?key|credential|authorization|session[_-]?(?:id|token|key|secret|cookie)|(?:^|[_-])t?otp|t?otp$|(?:^|[_-])pwd|pwd$|(?:^|[_-])pin(?:$|[_-])|pin[_-]?code|^(?!scene|state|source|index|stock|hash)[a-z0-9_-]*pin$)/i;

// Inline secret and confidential classification patterns in string values (and object keys).
const SECRET_VALUE_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b[a-z0-9_-]*(?:pass(?:word|wd|code|phrase|wort)|pwd|secret|token|otp|api[_-]?key|cookie|session[_-]?id)\s*[:=]\s*[^\s,;]+/i,
  /\b(?:pin|(?:user|card|atm|bank|login|auth|security|account|device|unlock|pass)[_-]?pin|[a-z0-9_-]+[_-]pin)\s*[:=]\s*[^\s,;]+/i,
  /\bconfidential\s*[:=]\s*[^\s,;]+/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bsk[-_](?:live|test)[-_][A-Za-z0-9_-]{4,}\b/i,
  /\bsk-[A-Za-z0-9_-]{8,}\b/,
  /\bxox[bpras]-[A-Za-z0-9-]{6,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{10,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?\b/,
  /\beyJ[A-Za-z0-9_-]{16,}\b/,
  /\bre_[A-Za-z0-9_-]{8,}\b/,
  /\bAIza[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bCONFIDENTIAL\b/,
]);

const STRIP_SENTINEL = Symbol('STRIP_CONFIDENTIAL');

function isPiiKey(key) {
  return key.toLowerCase() === 'containspersonaldata';
}

function isConfidentialKey(key) {
  const lc = key.toLowerCase();
  return lc === 'confidential' || lc === 'isconfidential';
}

function isSecureFlagKey(key) {
  const lc = key.toLowerCase();
  return lc === 'secure' || lc === 'protected';
}

function matchesSecretValue(str) {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(str));
}

function snapshotPlain(input) {
  if (!isPlainObject(input)) return null;
  try {
    const serialized = JSON.stringify(input, (_key, val) => {
      if (typeof val === 'number' && !Number.isFinite(val)) {
        throw new TypeError('Non-finite number');
      }
      if (typeof val === 'bigint' || typeof val === 'function' || typeof val === 'symbol') {
        throw new TypeError('Unsupported value type');
      }
      return val;
    });
    if (typeof serialized !== 'string') return null;
    const parsed = JSON.parse(serialized);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hasSecureInput(value, depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.some((item) => hasSecureInput(item, depth + 1, seen));
    }
    if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        const val = value[key];
        if (isSecureFlagKey(key) && val !== false && val !== undefined && val !== null) {
          return true;
        }
        if (key.toLowerCase() === 'role' && typeof val === 'string' && SECURE_ROLE_RE.test(val)) {
          return true;
        }
        if (hasSecureInput(val, depth + 1, seen)) return true;
      }
    }
    return false;
  } finally {
    seen.delete(value);
  }
}

function inspectMarkerHazards(value, depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) {
        const hit = inspectMarkerHazards(item, depth + 1, seen);
        if (hit) return hit;
      }
      return null;
    }
    if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        const val = value[key];
        if (val === undefined) continue;
        if (isPiiKey(key)) {
          if (typeof val !== 'boolean' || val === true) return 'personal-data-prohibited';
        }
        if (isConfidentialKey(key)) {
          if (typeof val !== 'boolean') return 'confidential-data-prohibited';
        }
        const child = inspectMarkerHazards(val, depth + 1, seen);
        if (child) return child;
      }
    }
    return null;
  } finally {
    seen.delete(value);
  }
}

function isConfidentialObject(obj) {
  if (!isPlainObject(obj)) return false;
  for (const key of Object.keys(obj)) {
    if (isConfidentialKey(key) && obj[key] === true) return true;
  }
  return false;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isCleanText(value, maxLen = 256) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLen &&
    value.trim().length > 0 &&
    !UNSAFE_CTRL_RE.test(value)
  );
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function canonicalize(value, depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new RangeError('Value exceeds maximum nesting depth');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers are not allowed');
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('Circular reference detected');
    seen.add(value);
    const out = value.map((item) => (item === undefined ? null : canonicalize(item, depth + 1, seen)));
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) throw new TypeError('Circular reference detected');
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        out[key] = canonicalize(value[key], depth + 1, seen);
      }
    }
    seen.delete(value);
    return out;
  }
  throw new TypeError(`Unsupported value type in trajectory record: ${typeof value}`);
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function redactInlineSecrets(str, stats) {
  let out = str;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    const re = new RegExp(pattern.source, flags);
    const replaced = out.replace(re, () => {
      stats.redactedCount += 1;
      return '[REDACTED]';
    });
    out = replaced;
  }
  return out;
}

function sanitizeValue(value, stats, depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new RangeError('Value exceeds maximum nesting depth');
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers are not allowed');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'string') {
    return redactInlineSecrets(value, stats);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('Circular reference detected');
    seen.add(value);
    const out = [];
    for (const item of value) {
      if (isPlainObject(item) && isConfidentialObject(item)) {
        stats.redactedCount += 1;
        continue;
      }
      const cleaned = sanitizeValue(item, stats, depth + 1, seen);
      if (cleaned === STRIP_SENTINEL) continue;
      out.push(cleaned === undefined ? null : cleaned);
    }
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) throw new TypeError('Circular reference detected');
    if (isConfidentialObject(value)) {
      stats.redactedCount += 1;
      return STRIP_SENTINEL;
    }
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const val = value[key];
      if (val === undefined) continue;
      if (isConfidentialKey(key)) {
        if (val !== false) stats.redactedCount += 1;
        continue;
      }
      if (isPiiKey(key)) {
        if (val !== false) stats.hasPersonalData = true;
        continue;
      }
      if (SECRET_KEY_RE.test(key) || matchesSecretValue(key)) {
        stats.redactedCount += 1;
        continue;
      }
      const cleaned = sanitizeValue(val, stats, depth + 1, seen);
      if (cleaned !== STRIP_SENTINEL && cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    seen.delete(value);
    return out;
  }
  throw new TypeError(`Unsupported value type in trajectory record: ${typeof value}`);
}

function findSensitiveFindings(value, path = '$', findings = [], depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) {
    findings.push(`${path}: exceeds maximum nesting depth`);
    return findings;
  }
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return findings;
  }
  if (typeof value === 'string') {
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        findings.push(`${path}: matches sensitive string pattern`);
        break;
      }
    }
    return findings;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return findings;
    seen.add(value);
    for (let i = 0; i < value.length; i += 1) {
      findSensitiveFindings(value[i], `${path}[${i}]`, findings, depth + 1, seen);
    }
    seen.delete(value);
    return findings;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return findings;
    seen.add(value);
    for (const key of Object.keys(value)) {
      const val = value[key];
      const childPath = `${path}.${key}`;
      if (isSecureFlagKey(key) && val !== false && val !== null && val !== undefined) {
        findings.push(`${childPath}: secure or protected marker present`);
        continue;
      }
      if (key.toLowerCase() === 'role' && typeof val === 'string' && SECURE_ROLE_RE.test(val)) {
        findings.push(`${childPath}: secure role present`);
        continue;
      }
      if (isConfidentialKey(key) && val !== false && val !== undefined) {
        findings.push(`${childPath}: confidential marker present`);
        continue;
      }
      if (isPiiKey(key) && val !== false && val !== undefined) {
        findings.push(`${childPath}: personal data marker present`);
        continue;
      }
      if (SECRET_KEY_RE.test(key) || matchesSecretValue(key)) {
        findings.push(`${childPath}: sensitive field name`);
        continue;
      }
      findSensitiveFindings(val, childPath, findings, depth + 1, seen);
    }
    seen.delete(value);
  }
  return findings;
}

export class TrajectoryCollector {
  #filePath;
  #trainingConsent;
  #licenseTag;
  #clock;
  #chainLoaded = false;
  #seq = 0;
  #prevSha256 = GENESIS_SHA256;

  constructor(
    filePath,
    { trainingConsent = false, licenseTag = 'synthetic-internal', clock = () => new Date().toISOString() } = {},
  ) {
    if (typeof filePath !== 'string' || filePath.trim().length === 0 || filePath.includes('\0')) {
      throw new TypeError('filePath must be a non-empty path string without null bytes');
    }
    if (!isCleanText(licenseTag, 128)) {
      throw new TypeError('licenseTag must be a non-empty clean string');
    }
    if (typeof clock !== 'function') {
      throw new TypeError('clock must be a function');
    }
    // Strict opt-in consent gate: only boolean literal `true` enables recording.
    this.#filePath = resolve(filePath);
    this.#trainingConsent = trainingConsent === true;
    this.#licenseTag = licenseTag;
    this.#clock = clock;
  }

  get filePath() {
    return this.#filePath;
  }

  get trainingConsent() {
    return this.#trainingConsent;
  }

  get licenseTag() {
    return this.#licenseTag;
  }

  #ensureChainReady() {
    if (this.#chainLoaded) return { ok: true };
    if (!existsSync(this.#filePath)) {
      this.#seq = 0;
      this.#prevSha256 = GENESIS_SHA256;
      this.#chainLoaded = true;
      return { ok: true };
    }
    const stat = lstatSync(this.#filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
      return { ok: false, reason: 'invalid-log-target' };
    }
    const check = verifyTrajectoryLog(this.#filePath);
    if (!check.valid) {
      return { ok: false, reason: 'existing-log-corrupt', errors: check.errors };
    }
    this.#seq = check.entries;
    if (check.entries > 0) {
      const raw = readFileSync(this.#filePath, 'utf8');
      const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
      const last = JSON.parse(lines[lines.length - 1]);
      this.#prevSha256 = last.entrySha256;
    } else {
      this.#prevSha256 = GENESIS_SHA256;
    }
    this.#chainLoaded = true;
    return { ok: true };
  }

  #appendRecord(kind, payload) {
    const ready = this.#ensureChainReady();
    if (!ready.ok) {
      return { recorded: false, reason: ready.reason, ...(ready.errors ? { errors: ready.errors } : {}) };
    }
    const recordedAt = String(this.#clock());
    if (!isCleanText(recordedAt, 64)) {
      return { recorded: false, reason: 'invalid-timestamp' };
    }
    const seq = this.#seq + 1;
    const prevSha256 = this.#prevSha256;
    const body = canonicalize({
      version: FORMAT_VERSION,
      kind,
      seq,
      recordedAt,
      consentVerified: true,
      licenseTag: this.#licenseTag,
      prevSha256,
      payload,
    });
    const entrySha256 = sha256Hex(JSON.stringify(body));
    const record = canonicalize({ ...body, entrySha256 });

    // M6: Run the verifier's leak scan on the final record (including taskId, decisionPoint, licenseTag) before touching disk.
    if (hasSecureInput(record)) {
      return { recorded: false, reason: 'secure-input-prohibited' };
    }
    const preWriteFindings = findSensitiveFindings(record);
    if (preWriteFindings.length > 0) {
      return { recorded: false, reason: 'sensitive-data-detected', findings: preWriteFindings };
    }

    const line = `${JSON.stringify(record)}\n`;

    mkdirSync(dirname(this.#filePath), { recursive: true, mode: 0o700 });
    const flags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_APPEND |
      (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(this.#filePath, flags, 0o600);
    try {
      const fdStat = fstatSync(fd);
      if (!fdStat.isFile() || fdStat.nlink !== 1) {
        return { recorded: false, reason: 'invalid-log-target' };
      }
      writeSync(fd, line, null, 'utf8');
    } finally {
      closeSync(fd);
    }

    this.#seq = seq;
    this.#prevSha256 = entrySha256;
    return { recorded: true, kind, seq, prevSha256, entrySha256 };
  }

  recordStep(input) {
    if (!this.#trainingConsent) {
      return { recorded: false, reason: 'consent-not-granted' };
    }
    const snap = snapshotPlain(input);
    if (!snap) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (hasSecureInput(snap)) {
      return { recorded: false, reason: 'secure-input-prohibited' };
    }
    const markerHazard = inspectMarkerHazards(snap);
    if (markerHazard) {
      return { recorded: false, reason: markerHazard };
    }
    if (isConfidentialObject(snap)) {
      return { recorded: false, reason: 'confidential-data-prohibited' };
    }

    const {
      taskId,
      request,
      beforeScene,
      afterScene,
      alternatives = [],
      action,
      expectedOutcome,
      observedOutcome,
      verified,
      humanCorrected = false,
      timingMs,
    } = snap;

    if (!isCleanText(taskId, 128)) return { recorded: false, reason: 'invalid-input' };
    if (typeof request !== 'string' || request.trim().length === 0 || request.length > 2000) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (!isPlainObject(beforeScene)) return { recorded: false, reason: 'invalid-input' };
    if (afterScene !== null && !isPlainObject(afterScene)) return { recorded: false, reason: 'invalid-input' };
    if (!Array.isArray(alternatives)) return { recorded: false, reason: 'invalid-input' };
    if (!(isPlainObject(action) || isCleanText(action, 512))) return { recorded: false, reason: 'invalid-input' };
    if (expectedOutcome === undefined || observedOutcome === undefined) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (typeof verified !== 'boolean' || typeof humanCorrected !== 'boolean') {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (typeof timingMs !== 'number' || !Number.isFinite(timingMs) || timingMs < 0) {
      return { recorded: false, reason: 'invalid-input' };
    }

    const stats = { redactedCount: 0, hasPersonalData: false };
    let payload;
    try {
      const cleanBefore = sanitizeValue(beforeScene, stats);
      const cleanAfter = afterScene === null ? null : sanitizeValue(afterScene, stats);
      const cleanAlternatives = sanitizeValue(alternatives, stats);
      const cleanAction = sanitizeValue(action, stats);
      const cleanExpected = sanitizeValue(expectedOutcome, stats);
      const cleanObserved = sanitizeValue(observedOutcome, stats);
      const cleanRequest = redactInlineSecrets(request, stats);

      if (stats.hasPersonalData) {
        return { recorded: false, reason: 'personal-data-prohibited' };
      }
      if (cleanBefore === STRIP_SENTINEL || cleanAction === STRIP_SENTINEL) {
        return { recorded: false, reason: 'confidential-data-prohibited' };
      }
      payload = {
        taskId,
        request: cleanRequest,
        beforeScene: cleanBefore,
        afterScene: cleanAfter === STRIP_SENTINEL ? null : cleanAfter,
        alternatives: cleanAlternatives,
        action: cleanAction,
        expectedOutcome: cleanExpected === STRIP_SENTINEL ? null : cleanExpected,
        observedOutcome: cleanObserved === STRIP_SENTINEL ? null : cleanObserved,
        verified,
        humanCorrected,
        timingMs: Object.is(timingMs, -0) ? 0 : timingMs,
        redactions: stats.redactedCount,
      };
    } catch {
      return { recorded: false, reason: 'invalid-input' };
    }

    const appended = this.#appendRecord('step', payload);
    if (!appended.recorded) return appended;
    return { ...appended, redactedCount: stats.redactedCount };
  }

  recordPreferencePair(input) {
    if (!this.#trainingConsent) {
      return { recorded: false, reason: 'consent-not-granted' };
    }
    // L5: Snapshot once via JSON round-trip so getters cannot swap values between scan and write.
    const snap = snapshotPlain(input);
    if (!snap) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (hasSecureInput(snap)) {
      return { recorded: false, reason: 'secure-input-prohibited' };
    }
    const markerHazard = inspectMarkerHazards(snap);
    if (markerHazard) {
      return { recorded: false, reason: markerHazard };
    }

    const sensitive = findSensitiveFindings(snap);
    if (sensitive.length > 0) {
      return { recorded: false, reason: 'confidential-data-prohibited', findings: sensitive };
    }

    const {
      taskId,
      decisionPoint,
      beforeState,
      agentProposal,
      humanPreferred,
      diffSummary,
      rationale,
    } = snap;

    if (!isCleanText(taskId, 128) || !isCleanText(decisionPoint, 256)) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (!isPlainObject(beforeState)) return { recorded: false, reason: 'invalid-input' };
    if (agentProposal === undefined || humanPreferred === undefined) {
      return { recorded: false, reason: 'invalid-input' };
    }
    if (
      !(isPlainObject(diffSummary) || isCleanText(diffSummary, 1000)) ||
      (rationale !== undefined && rationale !== null && !isCleanText(rationale, 1000))
    ) {
      return { recorded: false, reason: 'invalid-input' };
    }

    let agentCanon;
    let humanCanon;
    let payload;
    try {
      agentCanon = canonicalJson(agentProposal);
      humanCanon = canonicalJson(humanPreferred);
      if (agentCanon === humanCanon) {
        return { recorded: false, reason: 'identical-proposals' };
      }
      payload = canonicalize({
        taskId,
        decisionPoint,
        beforeState,
        agentProposal,
        humanPreferred,
        diffSummary,
        ...(rationale !== undefined && rationale !== null ? { rationale } : {}),
      });
    } catch {
      return { recorded: false, reason: 'invalid-input' };
    }

    return this.#appendRecord('preference-pair', payload);
  }
}

export function verifyTrajectoryLog(filePath) {
  const errors = [];
  if (typeof filePath !== 'string' || filePath.trim().length === 0 || filePath.includes('\0')) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: ['invalid filePath'] };
  }
  const resolved = resolve(filePath);
  if (!existsSync(resolved)) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: ['log file does not exist'] };
  }
  let stat;
  try {
    stat = lstatSync(resolved);
  } catch (err) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: [`cannot stat log: ${err.message}`] };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: ['log path must be a regular non-symlink file'] };
  }
  if (stat.nlink !== 1) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: ['log path must not be a hard link (nlink !== 1)'] };
  }

  let raw;
  try {
    raw = readFileSync(resolved, 'utf8');
  } catch (err) {
    return { valid: false, entries: 0, steps: 0, preferencePairs: 0, errors: [`cannot read log: ${err.message}`] };
  }

  if (raw.length === 0) {
    return { valid: true, entries: 0, steps: 0, preferencePairs: 0, errors: [] };
  }

  const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
  let expectedPrev = GENESIS_SHA256;
  let entries = 0;
  let steps = 0;
  let preferencePairs = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const line = lines[idx];
    if (line.length === 0) {
      errors.push(`line ${lineNo}: empty line in JSONL log`);
      expectedPrev = null;
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push(`line ${lineNo}: invalid JSON`);
      expectedPrev = null;
      continue;
    }

    if (!isPlainObject(parsed)) {
      errors.push(`line ${lineNo}: entry must be a JSON object`);
      expectedPrev = null;
      continue;
    }

    entries += 1;

    if (parsed.version !== FORMAT_VERSION) {
      errors.push(`line ${lineNo}: unsupported version ${String(parsed.version)}`);
    }
    if (parsed.seq !== lineNo) {
      errors.push(`line ${lineNo}: expected seq ${lineNo}, got ${String(parsed.seq)}`);
    }
    if (parsed.consentVerified !== true) {
      errors.push(`line ${lineNo}: consentVerified must be true`);
    }
    if (!isCleanText(parsed.licenseTag, 128)) {
      errors.push(`line ${lineNo}: missing or invalid licenseTag`);
    }
    if (parsed.kind === 'step') {
      steps += 1;
    } else if (parsed.kind === 'preference-pair') {
      preferencePairs += 1;
    } else {
      errors.push(`line ${lineNo}: unknown entry kind ${String(parsed.kind)}`);
    }

    if (typeof parsed.prevSha256 !== 'string' || !HEX64_RE.test(parsed.prevSha256)) {
      errors.push(`line ${lineNo}: invalid prevSha256 format`);
    } else if (expectedPrev !== null && parsed.prevSha256 !== expectedPrev) {
      errors.push(`line ${lineNo}: broken hash chain (prevSha256 mismatch)`);
    }

    if (typeof parsed.entrySha256 !== 'string' || !HEX64_RE.test(parsed.entrySha256)) {
      errors.push(`line ${lineNo}: invalid entrySha256 format`);
    } else {
      const body = {};
      for (const key of Object.keys(parsed)) {
        if (key !== 'entrySha256') body[key] = parsed[key];
      }
      try {
        const recomputed = sha256Hex(canonicalJson(body));
        if (recomputed !== parsed.entrySha256) {
          errors.push(`line ${lineNo}: entrySha256 mismatch (tampered entry)`);
        }
      } catch (err) {
        errors.push(`line ${lineNo}: cannot hash entry (${err.message})`);
      }
    }

    if (!isPlainObject(parsed.payload)) {
      errors.push(`line ${lineNo}: payload must be an object`);
    } else if (parsed.kind === 'preference-pair') {
      try {
        if (canonicalJson(parsed.payload.agentProposal) === canonicalJson(parsed.payload.humanPreferred)) {
          errors.push(`line ${lineNo}: preference-pair proposals are identical`);
        }
      } catch {
        errors.push(`line ${lineNo}: preference-pair proposals cannot be compared`);
      }
    }

    const leaked = findSensitiveFindings(parsed);
    for (const finding of leaked) {
      errors.push(`line ${lineNo}: leaked sensitive marker (${finding})`);
    }

    expectedPrev = typeof parsed.entrySha256 === 'string' && HEX64_RE.test(parsed.entrySha256)
      ? parsed.entrySha256
      : null;
  }

  return {
    valid: errors.length === 0,
    entries,
    steps,
    preferencePairs,
    errors,
  };
}
