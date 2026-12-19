// Track Z (Wave 13), 14 Dec 2026. Cross-language bridge validating canonical JSON
// snapshots from mac/Scene.swift and projecting them into canonical Node
// layout.mjs / router.mjs / skill-compiler.mjs scenes.
// Node 22.13+ ESM built-ins only (`node:crypto`, `node:child_process`, `node:fs`).
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_JSON_DEPTH = 64;
const MAX_LABEL_LEN = 120;
const MAX_SURFACE_LEN = 128;
const MAX_APP_LEN = 96;
const MAX_ROLE_LEN = 64;

const HEX64_RE = /^[0-9a-f]{64}$/;
const CONTROL_ID_RE = /^ax_[0-9a-f]{16}$/;
// Matches Scene.swift isUnsafeScalar & scene_exam.py unsafe(): Cc, Cf (bidi/ZW/BOM), Zl (U+2028), Zp (U+2029).
const UNSAFE_CHAR_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const CORE_ENVELOPE_KEYS = new Set([
  'version',
  'generation',
  'frame',
  'surface',
  'app',
  'pid',
  'trusted',
  'secureInput',
  'controlCount',
  'truncated',
  'controls',
  'sha256',
]);
const ALLOWED_ENVELOPE_KEYS = new Set([...CORE_ENVELOPE_KEYS, 'selfTest', 'checks']);
const ALLOWED_CONTROL_KEYS = new Set([
  'id',
  'role',
  'label',
  'rect',
  'surface',
  'visible',
  'enabled',
  'protected',
]);

const EXIT_CODE_REASONS = Object.freeze({
  2: 'usage-error',
  3: 'ax-untrusted',
  4: 'secure-input-active',
  5: 'no-target',
  6: 'scene-error',
});

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

/**
 * Lexicographic comparison by Unicode scalar / code point, matching Swift's
 * `unicodeScalars.lexicographicallyPrecedes` and Python's `sort_keys=True`.
 */
function compareCodePoints(a, b) {
  let ia = 0;
  let ib = 0;
  while (ia < a.length && ib < b.length) {
    const ca = a.codePointAt(ia);
    const cb = b.codePointAt(ib);
    if (ca !== cb) return ca < cb ? -1 : 1;
    ia += ca > 0xffff ? 2 : 1;
    ib += cb > 0xffff ? 2 : 1;
  }
  return ia === a.length ? (ib === b.length ? 0 : -1) : 1;
}

/**
 * Compact sorted-key UTF-8 JSON matching mac/Scene.swift's canonical encoder
 * and Python's json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=False).
 */
export function canonicalJson(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    throw new RangeError('canonicalJson exceeded maximum nesting depth');
  }
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('canonicalJson does not allow NaN or Infinity');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
      items.push(canonicalJson(value[i] === undefined ? null : value[i], depth + 1));
    }
    return `[${items.join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort(compareCodePoints);
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k], depth + 1)}`);
    return `{${pairs.join(',')}}`;
  }
  throw new TypeError(`canonicalJson received unsupported type: ${t}`);
}

class StrictJsonError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * RFC 8259 recursive-descent JSON parser that strictly rejects duplicate object keys
 * (including unicode-escaped duplicates) and excessive nesting depth.
 */
function parseStrictJson(text) {
  const len = text.length;
  let pos = 0;

  const skipWs = () => {
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const parseString = () => {
    if (text.charCodeAt(pos) !== 0x22) {
      throw new StrictJsonError('invalid-json', `Expected '"' at position ${pos}`);
    }
    const start = pos;
    pos += 1;
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        const slice = text.slice(start, pos);
        try {
          return JSON.parse(slice);
        } catch (err) {
          throw new StrictJsonError('invalid-json', `Invalid JSON string at ${start}: ${err.message}`);
        }
      }
      if (ch === 0x5c) {
        pos += 2;
        if (pos > len) {
          throw new StrictJsonError('invalid-json', 'Unterminated escape sequence');
        }
      } else if (ch < 0x20) {
        throw new StrictJsonError('invalid-json', `Unescaped control character at position ${pos}`);
      } else {
        pos += 1;
      }
    }
    throw new StrictJsonError('invalid-json', 'Unterminated JSON string');
  };

  const NUM_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  const parseNumber = () => {
    NUM_RE.lastIndex = pos;
    const m = NUM_RE.exec(text);
    if (!m) {
      throw new StrictJsonError('invalid-json', `Invalid number at position ${pos}`);
    }
    const token = m[0];
    pos += token.length;
    const num = Number(token);
    if (!Number.isFinite(num)) {
      throw new StrictJsonError('invalid-json', `Non-finite number at position ${pos}`);
    }
    return num;
  };

  const parseValue = (depth) => {
    if (depth > MAX_JSON_DEPTH) {
      throw new StrictJsonError('invalid-json', 'JSON exceeds maximum nesting depth');
    }
    skipWs();
    if (pos >= len) {
      throw new StrictJsonError('invalid-json', 'Unexpected end of JSON input');
    }
    const ch = text.charCodeAt(pos);
    if (ch === 0x7b) return parseObject(depth + 1); // '{'
    if (ch === 0x5b) return parseArray(depth + 1); // '['
    if (ch === 0x22) return parseString(); // '"'
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseNumber();
    if (text.startsWith('true', pos)) {
      pos += 4;
      return true;
    }
    if (text.startsWith('false', pos)) {
      pos += 5;
      return false;
    }
    if (text.startsWith('null', pos)) {
      pos += 4;
      return null;
    }
    throw new StrictJsonError('invalid-json', `Unexpected token at position ${pos}`);
  };

  const parseArray = (depth) => {
    pos += 1; // '['
    skipWs();
    const arr = [];
    if (pos < len && text.charCodeAt(pos) === 0x5d) {
      pos += 1;
      return arr;
    }
    while (pos < len) {
      arr.push(parseValue(depth));
      skipWs();
      if (pos >= len) break;
      const ch = text.charCodeAt(pos);
      if (ch === 0x5d) {
        pos += 1;
        return arr;
      }
      if (ch !== 0x2c) {
        throw new StrictJsonError('invalid-json', `Expected ',' or ']' at position ${pos}`);
      }
      pos += 1;
    }
    throw new StrictJsonError('invalid-json', 'Unterminated JSON array');
  };

  const parseObject = (depth) => {
    pos += 1; // '{'
    skipWs();
    const obj = {};
    const seen = new Set();
    if (pos < len && text.charCodeAt(pos) === 0x7d) {
      pos += 1;
      return obj;
    }
    while (pos < len) {
      skipWs();
      const key = parseString();
      if (seen.has(key)) {
        throw new StrictJsonError('duplicate-key', `Duplicate JSON key: ${JSON.stringify(key)}`);
      }
      seen.add(key);
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) {
        throw new StrictJsonError('invalid-json', `Expected ':' after key at position ${pos}`);
      }
      pos += 1;
      const value = parseValue(depth);
      Object.defineProperty(obj, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      skipWs();
      if (pos >= len) break;
      const ch = text.charCodeAt(pos);
      if (ch === 0x7d) {
        pos += 1;
        return obj;
      }
      if (ch !== 0x2c) {
        throw new StrictJsonError('invalid-json', `Expected ',' or '}' at position ${pos}`);
      }
      pos += 1;
    }
    throw new StrictJsonError('invalid-json', 'Unterminated JSON object');
  };

  const root = parseValue(0);
  skipWs();
  if (pos !== len) {
    throw new StrictJsonError('invalid-json', `Unexpected trailing content at position ${pos}`);
  }
  return root;
}

function fail(reason, detail) {
  return deepFreeze({ ok: false, reason, detail });
}

function sha256Hex(str) {
  return createHash('sha256').update(str, 'utf8').digest('hex');
}

function hasUnsafeChars(str) {
  return UNSAFE_CHAR_RE.test(str);
}

/**
 * Strictly parses, verifies SHA-256 and security/privacy invariants of a mac/Scene.swift
 * JSON snapshot, and projects it into a canonical layout.mjs / skill-compiler.mjs scene.
 */
export function parseAndVerifyMacScene(rawText, { allowSelfTest = false, allowTruncated = false } = {}) {
  if (typeof rawText !== 'string') {
    return fail('invalid-input', 'rawText must be a string');
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_INPUT_BYTES) {
    return fail('oversized-input', `rawText exceeds ${MAX_INPUT_BYTES} byte limit`);
  }
  if (rawText.trim().length === 0) {
    return fail('invalid-input', 'rawText must not be empty');
  }

  let parsed;
  try {
    parsed = parseStrictJson(rawText);
  } catch (err) {
    const code = err instanceof StrictJsonError ? err.code : 'invalid-json';
    return fail(code, err.message);
  }

  if (!isPlainObject(parsed)) {
    return fail('invalid-schema', 'Scene root must be a JSON object');
  }

  const keys = Object.keys(parsed);
  for (const key of keys) {
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
      return fail('invalid-schema', `Unexpected envelope field: ${key}`);
    }
  }
  for (const req of CORE_ENVELOPE_KEYS) {
    if (!Object.hasOwn(parsed, req)) {
      return fail('invalid-schema', `Missing required envelope field: ${req}`);
    }
  }

  if (typeof parsed.sha256 !== 'string' || !HEX64_RE.test(parsed.sha256)) {
    return fail('invalid-schema', 'sha256 must be a 64-character lowercase hex digest');
  }

  // Recompute canonical SHA-256 over the envelope minus sha256.
  const bodyWithoutHash = {};
  for (const key of keys) {
    if (key !== 'sha256') {
      Object.defineProperty(bodyWithoutHash, key, {
        value: parsed[key],
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }
  let computedHash;
  try {
    computedHash = sha256Hex(canonicalJson(bodyWithoutHash));
  } catch (err) {
    return fail('invalid-schema', `Failed to canonicalize scene payload: ${err.message}`);
  }
  if (computedHash !== parsed.sha256) {
    return fail('sha256-mismatch', `Expected sha256 ${computedHash}, got ${parsed.sha256}`);
  }

  // Envelope field types and safety checks.
  if (parsed.version !== 1) {
    return fail('invalid-schema', `Unsupported version: ${String(parsed.version)}`);
  }
  if (!Number.isSafeInteger(parsed.generation) || parsed.generation <= 0) {
    return fail('invalid-schema', 'generation must be a positive safe integer');
  }
  if (!Number.isSafeInteger(parsed.frame) || parsed.frame <= 0) {
    return fail('invalid-schema', 'frame must be a positive safe integer');
  }
  if (typeof parsed.surface !== 'string' || parsed.surface.trim().length === 0 || parsed.surface.length > MAX_SURFACE_LEN) {
    return fail('invalid-schema', 'surface must be a non-empty string within length limit');
  }
  if (hasUnsafeChars(parsed.surface)) {
    return fail('unsafe-characters', 'surface contains unsafe control, bidi, or separator characters');
  }
  if (typeof parsed.app !== 'string' || parsed.app.trim().length === 0 || parsed.app.length > MAX_APP_LEN) {
    return fail('invalid-schema', 'app must be a non-empty string within length limit');
  }
  if (hasUnsafeChars(parsed.app)) {
    return fail('unsafe-characters', 'app contains unsafe control, bidi, or separator characters');
  }
  if (!Number.isSafeInteger(parsed.pid) || parsed.pid < 0) {
    return fail('invalid-schema', 'pid must be a non-negative safe integer');
  }
  if (typeof parsed.trusted !== 'boolean') {
    return fail('invalid-schema', 'trusted must be a boolean');
  }
  if (typeof parsed.secureInput !== 'boolean') {
    return fail('invalid-schema', 'secureInput must be a boolean');
  }
  if (typeof parsed.truncated !== 'boolean') {
    return fail('invalid-schema', 'truncated must be a boolean');
  }
  if (!Array.isArray(parsed.controls)) {
    return fail('invalid-schema', 'controls must be an array');
  }
  if (!Number.isSafeInteger(parsed.controlCount) || parsed.controlCount !== parsed.controls.length) {
    return fail('invalid-schema', 'controlCount must equal controls.length');
  }

  // Fail-closed security invariants.
  if (parsed.secureInput !== false) {
    return fail('secure-input-active', 'Refused scene captured while secureInput is active');
  }

  const isSelfTest = parsed.selfTest === true;
  if (isSelfTest) {
    if (allowSelfTest !== true) {
      return fail('selftest-disallowed', 'Self-test scenes require explicit allowSelfTest: true');
    }
    if (parsed.trusted !== false) {
      return fail('selftest-failed', 'Self-test scene must have trusted === false');
    }
    if (!isPlainObject(parsed.checks) || Object.keys(parsed.checks).length === 0) {
      return fail('selftest-failed', 'Self-test scene requires a non-empty checks object');
    }
    for (const [checkName, checkVal] of Object.entries(parsed.checks)) {
      if (hasUnsafeChars(checkName)) {
        return fail('unsafe-characters', 'Self-test check name contains unsafe characters');
      }
      if (checkVal !== true) {
        return fail('selftest-failed', `Self-test check ${checkName} is not true`);
      }
    }
  } else {
    if (Object.hasOwn(parsed, 'selfTest') && parsed.selfTest !== false) {
      return fail('invalid-schema', 'selfTest must be boolean when present');
    }
    if (Object.hasOwn(parsed, 'checks')) {
      return fail('invalid-schema', 'checks is only permitted on selfTest scenes');
    }
    if (parsed.trusted !== true || parsed.pid <= 0) {
      return fail('ax-untrusted', 'Live scene requires trusted === true and pid > 0');
    }
  }

  // Validate every control and project into layout.mjs / skill-compiler.mjs shape.
  const seenIds = new Set();
  const projectedControls = [];
  let secureCount = 0;
  let actionableCount = 0;

  for (let i = 0; i < parsed.controls.length; i += 1) {
    const c = parsed.controls[i];
    if (!isPlainObject(c)) {
      return fail('invalid-schema', `controls[${i}] must be an object`);
    }
    for (const ck of Object.keys(c)) {
      if (!ALLOWED_CONTROL_KEYS.has(ck)) {
        return fail('invalid-schema', `controls[${i}] has unexpected field: ${ck}`);
      }
    }
    if (typeof c.id !== 'string' || !CONTROL_ID_RE.test(c.id)) {
      return fail('invalid-schema', `controls[${i}].id must match /^ax_[0-9a-f]{16}$/`);
    }
    if (seenIds.has(c.id)) {
      return fail('invalid-schema', `Duplicate control id: ${c.id}`);
    }
    seenIds.add(c.id);

    if (typeof c.role !== 'string' || c.role.length === 0 || c.role.length > MAX_ROLE_LEN) {
      return fail('invalid-schema', `controls[${i}].role must be a non-empty string`);
    }
    if (hasUnsafeChars(c.role)) {
      return fail('unsafe-characters', `controls[${i}].role contains unsafe characters`);
    }

    if (typeof c.label !== 'string' || [...c.label].length > MAX_LABEL_LEN) {
      return fail('invalid-schema', `controls[${i}].label must be a string <= ${MAX_LABEL_LEN} scalars`);
    }
    if (hasUnsafeChars(c.label)) {
      return fail('unsafe-characters', `controls[${i}].label contains unsafe characters`);
    }

    if (Object.hasOwn(c, 'surface')) {
      if (typeof c.surface !== 'string' || hasUnsafeChars(c.surface)) {
        return fail('unsafe-characters', `controls[${i}].surface is invalid or unsafe`);
      }
      if (c.surface !== parsed.surface) {
        return fail('invalid-schema', `controls[${i}].surface does not match envelope surface`);
      }
    }

    if (
      typeof c.visible !== 'boolean' ||
      typeof c.enabled !== 'boolean' ||
      typeof c.protected !== 'boolean'
    ) {
      return fail('invalid-schema', `controls[${i}] visible/enabled/protected must be booleans`);
    }

    if (
      !Array.isArray(c.rect) ||
      c.rect.length !== 4 ||
      !c.rect.every((n) => Number.isSafeInteger(n)) ||
      c.rect[2] < 0 ||
      c.rect[3] < 0
    ) {
      return fail('invalid-schema', `controls[${i}].rect must be 4 finite ints with w >= 0 and h >= 0`);
    }
    if (c.visible && (c.rect[2] <= 0 || c.rect[3] <= 0)) {
      return fail('invalid-schema', `controls[${i}] is visible with non-positive rect dimensions`);
    }

    if (c.role === 'secure') {
      if (c.label !== '' || c.enabled !== false || c.protected !== true) {
        return fail(
          'secure-control-violation',
          `controls[${i}] has role 'secure' with leaked label, enabled=true, or protected=false`,
        );
      }
      secureCount += 1;
    }

    if (c.visible && c.enabled && !c.protected) {
      actionableCount += 1;
    }

    projectedControls.push({
      id: c.id,
      role: c.role,
      label: c.label,
      rect: [c.rect[0], c.rect[1], c.rect[2], c.rect[3]],
      surface: parsed.surface,
      visible: c.visible,
      enabled: c.enabled,
      protected: c.protected,
    });
  }

  // A truncated walk can hide a second "Delete" or a sheet covering "Save"; never project it as a
  // complete action scene unless the caller explicitly opts in (H7).
  if (parsed.truncated === true && allowTruncated !== true) {
    return fail('truncated', 'Scene walk was truncated by the node, depth or time cap; refusing an incomplete action scene');
  }

  const projectedLayoutScene = {
    generation: parsed.generation,
    frame: parsed.frame,
    surface: parsed.surface,
    controls: projectedControls,
  };

  return deepFreeze({
    ok: true,
    raw: parsed,
    scene: projectedLayoutScene,
    stats: {
      controlCount: projectedControls.length,
      secureCount,
      actionableCount,
      truncated: parsed.truncated,
      sha256: parsed.sha256,
      app: parsed.app,
      pid: parsed.pid,
      selfTest: isSelfTest,
    },
    // Identity of the captured process, kept beside (not inside) the layout.mjs-compatible scene (L7).
    meta: {
      app: parsed.app,
      pid: parsed.pid,
      selfTest: isSelfTest,
      trusted: parsed.trusted,
      truncated: parsed.truncated,
      sha256: parsed.sha256,
    },
  });
}

/**
 * Executes the compiled mac/Scene.swift binary safely (`shell: false`, no symlinks),
 * maps exit codes fail-closed, and validates stdout with parseAndVerifyMacScene.
 */
export async function captureMacScene({
  binaryPath,
  args = [],
  timeoutMs = 12000,
  allowSelfTest = false,
  allowTruncated = false,
  expectedSha256,
} = {}) {
  if (typeof binaryPath !== 'string' || binaryPath.trim().length === 0 || hasUnsafeChars(binaryPath)) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'invalid-binary',
      stderr: 'binaryPath must be a non-empty safe path string',
    });
  }

  let stat;
  try {
    stat = lstatSync(binaryPath);
  } catch (err) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'invalid-binary',
      stderr: `Cannot stat binaryPath: ${err.message}`,
    });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'invalid-binary',
      stderr: 'binaryPath must be a regular non-symlink file',
    });
  }

  // Pin the binary (M8): resolve every path component, require a trusted owner and no group/world
  // write bit, and optionally require an exact SHA-256 of the file that is executed.
  let realPath;
  let realStat;
  try {
    realPath = realpathSync(binaryPath);
    realStat = statSync(realPath);
  } catch (err) {
    return deepFreeze({ ok: false, exitCode: null, reason: 'invalid-binary', stderr: `Cannot resolve binaryPath: ${err.message}` });
  }
  if (!realStat.isFile()) {
    return deepFreeze({ ok: false, exitCode: null, reason: 'invalid-binary', stderr: 'binaryPath must resolve to a regular file' });
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== null && realStat.uid !== uid && realStat.uid !== 0) {
    return deepFreeze({ ok: false, exitCode: null, reason: 'unsafe-binary', stderr: 'binary must be owned by the current user or root' });
  }
  if ((realStat.mode & 0o022) !== 0) {
    return deepFreeze({ ok: false, exitCode: null, reason: 'unsafe-binary', stderr: 'binary must not be group- or world-writable' });
  }
  if (expectedSha256 !== undefined) {
    if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
      return deepFreeze({ ok: false, exitCode: null, reason: 'usage-error', stderr: 'expectedSha256 must be 64 lowercase hex characters' });
    }
    let actual;
    try {
      actual = createHash('sha256').update(readFileSync(realPath)).digest('hex');
    } catch (err) {
      return deepFreeze({ ok: false, exitCode: null, reason: 'invalid-binary', stderr: `Cannot read binary: ${err.message}` });
    }
    if (actual !== expectedSha256) {
      return deepFreeze({ ok: false, exitCode: null, reason: 'binary-hash-mismatch', stderr: 'binary SHA-256 does not match the pinned digest' });
    }
  }

  if (!Array.isArray(args)) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'usage-error',
      stderr: 'args must be an array of strings',
    });
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string' || hasUnsafeChars(arg)) {
      return deepFreeze({
        ok: false,
        exitCode: null,
        reason: 'usage-error',
        stderr: `args[${i}] must be a safe string without control or bidi characters`,
      });
    }
  }
  // Live capture identity comes from Scene.swift itself, never from a caller relabel (L7).
  if (allowSelfTest !== true && args.some((arg) => arg === '--surface' || arg.startsWith('--surface='))) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'usage-error',
      stderr: '--surface is only accepted for self-test captures',
    });
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    return deepFreeze({
      ok: false,
      exitCode: null,
      reason: 'usage-error',
      stderr: 'timeoutMs must be a positive safe integer',
    });
  }

  const execResult = await new Promise((resolvePromise) => {
    execFile(
      realPath,
      args,
      {
        shell: false,
        timeout: timeoutMs,
        maxBuffer: MAX_INPUT_BYTES,
        encoding: 'utf8',
        // Minimal environment: no DYLD_INSERT_LIBRARIES, HOME or caller variables reach the helper (M8).
        env: { PATH: '/usr/bin:/bin' },
      },
      (err, stdout, stderr) => {
        resolvePromise({ err, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });

  if (execResult.err) {
    const { err, stderr } = execResult;
    const isNumberCode = typeof err.code === 'number' && !err.killed && !err.signal;
    const exitCode = isNumberCode ? err.code : null;
    const reason = isNumberCode ? (EXIT_CODE_REASONS[err.code] ?? 'exec-failed') : 'exec-failed';
    return deepFreeze({
      ok: false,
      exitCode,
      reason,
      stderr: typeof stderr === 'string' ? stderr : '',
    });
  }

  return parseAndVerifyMacScene(execResult.stdout, { allowSelfTest, allowTruncated });
}
