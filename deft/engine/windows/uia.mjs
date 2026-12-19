/**
 * Pure Windows UI Automation (UIA) snapshot adapter. No native calls or I/O.
 *
 * Input `snapshot`:
 *   app: string                       foreground process/app name (non-empty)
 *   window: string                    foreground window title/id (non-empty)
 *   processId: number                 positive safe integer owning the window
 *   windowHandle?: string | number    HWND of the scoped window
 *   generation: number                non-negative safe integer seat generation fence
 *   frame: number | string            non-negative safe integer or non-empty string
 *   desktop: { name: "Default", secure?, isSecure?, locked?, elevated?, disconnected?, switched?, protected? }
 *   session: { active: true, generation?, expectedGeneration?, minGeneration?, minFrame?,
 *              id?, expectedId?, epoch?, expectedEpoch?, stale?, expired?, revoked?,
 *              capturedAtMs?, expiresAtMs?, nowMs?, maxAgeMs? }
 *   bounds?: Rect                     [x,y,w,h] | {x,y,width,height} | {left,top,right,bottom} (physical px)
 *   scale?: number                    optional positive finite DPI scale metadata
 *   ownership?: { ambiguous?, elevatedForeground?, focusProcessId?, focusWindowHandle?,
 *                 modalOwnerProcessId?, modalOwnerWindowHandle?, candidateWindows?, owners? }
 *   before? / after?: { app?, window?, processId?, windowHandle?, generation?, scale?, desktopName?,
 *                       modalOwnerProcessId?, modalOwnerWindowHandle? }
 *   scoped? / inScope? / unscoped? / protected? / scope? / origin?
 *   allowedApps?, allowedProcessIds?, allowedWindowHandles?, allowedOrigins?
 *   tree: UIANode { controlType|role, id?, runtimeId?, automationId?, name?, label?,
 *                   rect|bounds|boundingRectangle?, children?, isOffscreen?, visible?, isControlElement?,
 *                   isPassword?, password?, inputType?, valueType?,
 *                   isProtected?, protected?, isContentProtected?, confidential?, sensitive?,
 *                   redacted?, elevated?, uac?, classification?, securityLevel?, state?, states?,
 *                   scoped?, inScope?, unscoped?, scope?, processId?, windowHandle?, app?, origin? }
 *
 * Returns `{ app, window, generation, frame, targets: [{ id, label, role, rect: [x, y, width, height] }] }`
 * or `null` on insecure desktop, ownership ambiguity, invalid geometry, stale session, or unscoped/protected root.
 *
 * Hardening (Track X, 14 Dec 2026):
 *   - Untrusted text is NFC-normalized; format (bidi, zero-width) characters are removed and other control,
 *     line and paragraph separators fold to spaces. Emitted app, window and frame are capped at 256 code points.
 *     Roles containing unsafe characters or longer than 64 code points refuse the snapshot.
 *   - isOffscreen, visible, isControlElement, isEnabled and enabled must be strict booleans when present.
 *     Disabled nodes (isEnabled === false or enabled === false) are not emitted and their subtrees are pruned.
 *   - before and after must declare the same non-modal bracket keys.
 *   - Non-string `states` entries mark the node protected.
 *   - Only plain objects (Object.prototype or null prototype) are accepted. Rects are read from own properties.
 *   - snapshot.requireFreshness === true additionally requires session.nowMs and either expiresAtMs or maxAgeMs.
 */

const PROTECTED_APPS = new Set([
  "consent",
  "logonui",
  "lockapp",
  "credentialuibroker",
  "winlogon",
  "credwiz",
  "useraccountcontrolsettings",
  "sechealthui",
]);

const PASSWORD_ROLES = new Set([
  "password",
  "passwordbox",
  "passwordedit",
  "passwordfield",
  "securetext",
  "secureedit",
]);

const PROTECTED_TAGS = new Set([
  "protected",
  "secret",
  "confidential",
  "restricted",
  "credential",
  "sensitive",
  "redacted",
  "elevated",
  "uac",
]);

const FRAME_ROLES = new Set(["document", "frame", "iframe", "webview"]);

const STRUCTURAL_ROLES = new Set([
  "window",
  "pane",
  "group",
  "toolbar",
  "menubar",
  "menu",
  "list",
  "table",
  "datagrid",
  "grid",
  "tree",
  "tab",
  "titlebar",
  "scrollbar",
  "statusbar",
  "header",
  "semanticzoom",
  "separator",
  "tooltip",
]);

const DECORATIVE_ROLES = new Set(["separator", "tooltip"]);

const DESKTOP_BLOCK_FLAGS = [
  "secure",
  "isSecure",
  "locked",
  "elevated",
  "disconnected",
  "switched",
  "protected",
];

const PROTECTED_NODE_FLAGS = [
  "isProtected",
  "protected",
  "isContentProtected",
  "confidential",
  "sensitive",
  "redacted",
  "elevated",
  "uac",
];

const STATE_PROTECTED_FLAGS = [
  "isPassword",
  "password",
  ...PROTECTED_NODE_FLAGS,
];

const BRACKET_KEYS = [
  "app",
  "window",
  "processId",
  "windowHandle",
  "generation",
  "scale",
  "desktopName",
  "modalOwnerProcessId",
  "modalOwnerWindowHandle",
];

const MAX_DEPTH = 64;
const MAX_NODES = 10_000;
const MAX_LABEL_LEN = 1024;
const MAX_TEXT_LEN = 256;
const MAX_ROLE_LEN = 64;
// Bidi, zero-width and other format characters are removed. Controls and line/paragraph separators fold to spaces.
const FORMAT_RE = /\p{Cf}/gu;
const FOLD_RE = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const STRICT_BOOLEAN_FLAGS = ["isOffscreen", "visible", "isControlElement", "isEnabled", "enabled"];
const RECT_KEYS = ["rect", "bounds", "boundingRectangle"];

const isObj = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const isFin = (v) => typeof v === "number" && Number.isFinite(v);
const isNonNegFin = (v) => isFin(v) && v >= 0;
const isNonNegInt = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isFalseOrUndef = (v) => v === undefined || v === false;
const isTrueOrUndef = (v) => v === undefined || v === true;
const isHandle = (v) => isStr(v) || isPosInt(v);
const normZero = (n) => (n === 0 ? 0 : n);
const normApp = (s) => s.trim().toLowerCase();
// Windows ignores trailing dots and spaces, and ":stream" names an NTFS alternate data stream.
const isProtectedApp = (s) => {
  const base = s
    .normalize("NFC")
    .replace(FORMAT_RE, "")
    .replace(FOLD_RE, "")
    .trim()
    .toLowerCase()
    .split(/[\\/]/)
    .pop()
    .replace(/:.*$/, "")
    .replace(/[\u0000\s.]+$/, "")
    .replace(/\.exe$/, "")
    .replace(/[\u0000\s.]+$/, "");
  return PROTECTED_APPS.has(base);
};
const normOrigin = (s) => s.trim().toLowerCase().replace(/\/+$/, "");
const cleanId = (s) => s.normalize("NFC").replace(FORMAT_RE, "").replace(FOLD_RE, "").trim();

// Display-safe text: NFC, no format characters, folded whitespace, capped by code point.
function displayText(raw, max) {
  const text = raw.normalize("NFC").replace(FORMAT_RE, "").replace(FOLD_RE, " ").replace(/\s+/g, " ").trim();
  return Array.from(text).slice(0, max).join("");
}

function normalizeRole(raw) {
  if (!isStr(raw)) return null;
  if (UNSAFE_RE.test(raw) || Array.from(raw.trim()).length > MAX_ROLE_LEN) return null;
  const role = raw
    .trim()
    .replace(/^controltype\./i, "")
    .replace(/^uia_/i, "")
    .replace(/controltypeid$/i, "")
    .replace(/[\s_-]+/g, "")
    .toLowerCase();
  return role.length > 0 ? role : null;
}

function normalizeLabel(raw) {
  if (typeof raw !== "string") return "";
  return displayText(raw, MAX_LABEL_LEN);
}

// Read each rect key once, from own properties only.
function getRawRect(node) {
  for (const key of RECT_KEYS) {
    if (Object.hasOwn(node, key)) {
      const value = node[key];
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function parseRect(raw, { allowZero = false } = {}) {
  let x;
  let y;
  let w;
  let h;

  if (Array.isArray(raw)) {
    if (raw.length !== 4) return null;
    [x, y, w, h] = raw;
  } else if (isObj(raw)) {
    const xywh =
      raw.x !== undefined ||
      raw.y !== undefined ||
      raw.width !== undefined ||
      raw.height !== undefined;
    const ltrb =
      raw.left !== undefined ||
      raw.top !== undefined ||
      raw.right !== undefined ||
      raw.bottom !== undefined;
    if (xywh === ltrb) return null;
    if (xywh) {
      ({ x, y, width: w, height: h } = raw);
    } else {
      const { left, top, right, bottom } = raw;
      if (!isFin(left) || !isFin(top) || !isFin(right) || !isFin(bottom)) return null;
      x = left;
      y = top;
      w = right - left;
      h = bottom - top;
    }
  } else {
    return null;
  }

  if (!isFin(x) || !isFin(y) || !isFin(w) || !isFin(h)) return null;
  if (!isFin(x + w) || !isFin(y + h)) return null;
  if (allowZero ? w < 0 || h < 0 : w <= 0 || h <= 0) return null;
  return [normZero(x), normZero(y), normZero(w), normZero(h)];
}

function clipRect(rect, bounds) {
  const x1 = Math.max(rect[0], bounds[0]);
  const y1 = Math.max(rect[1], bounds[1]);
  const x2 = Math.min(rect[0] + rect[2], bounds[0] + bounds[2]);
  const y2 = Math.min(rect[1] + rect[3], bounds[1] + bounds[3]);
  const w = x2 - x1;
  const h = y2 - y1;
  if (!isFin(w) || !isFin(h) || w <= 0 || h <= 0) return null;
  return [normZero(x1), normZero(y1), normZero(w), normZero(h)];
}

function validateDesktop(snapshot) {
  const { desktop } = snapshot;
  if (!isObj(desktop) || !isStr(desktop.name)) return false;
  if (desktop.name.trim().toLowerCase() !== "default") return false;
  if (!DESKTOP_BLOCK_FLAGS.every((k) => isFalseOrUndef(desktop[k]))) return false;
  return !isProtectedApp(snapshot.app);
}

function validateSession(snapshot) {
  const { session, generation, frame } = snapshot;
  if (!isObj(session) || session.active !== true) return false;
  if (
    !isFalseOrUndef(session.stale) ||
    !isFalseOrUndef(session.expired) ||
    !isFalseOrUndef(session.revoked)
  ) {
    return false;
  }
  if (session.generation !== undefined && (!isNonNegInt(session.generation) || session.generation !== generation)) {
    return false;
  }
  if (session.expectedGeneration !== undefined && (!isNonNegInt(session.expectedGeneration) || generation !== session.expectedGeneration)) {
    return false;
  }
  if (session.minGeneration !== undefined && (!isNonNegInt(session.minGeneration) || generation < session.minGeneration)) {
    return false;
  }
  if (session.minFrame !== undefined && (!isNonNegInt(session.minFrame) || !isNonNegInt(frame) || frame < session.minFrame)) {
    return false;
  }
  if (session.expectedId !== undefined && (session.id === undefined || session.id !== session.expectedId)) {
    return false;
  }
  if (session.expectedEpoch !== undefined && (!isNonNegInt(session.epoch) || !isNonNegInt(session.expectedEpoch) || session.epoch !== session.expectedEpoch)) {
    return false;
  }
  if (snapshot.requireFreshness !== undefined && typeof snapshot.requireFreshness !== "boolean") return false;
  if (snapshot.requireFreshness === true) {
    // An expiry or age limit is only enforceable against a supplied clock reading.
    if (!isNonNegFin(session.nowMs)) return false;
    if (session.expiresAtMs === undefined && session.maxAgeMs === undefined) return false;
  }
  if (session.capturedAtMs !== undefined && !isNonNegFin(session.capturedAtMs)) return false;
  if (session.expiresAtMs !== undefined) {
    if (!isNonNegFin(session.expiresAtMs) || !isNonNegFin(session.capturedAtMs) || session.capturedAtMs > session.expiresAtMs) {
      return false;
    }
  }
  if (session.nowMs !== undefined) {
    if (!isNonNegFin(session.nowMs)) return false;
    if (session.capturedAtMs !== undefined && session.nowMs < session.capturedAtMs) return false;
    if (session.expiresAtMs !== undefined && session.nowMs > session.expiresAtMs) return false;
  }
  if (session.maxAgeMs !== undefined) {
    if (
      !isNonNegFin(session.maxAgeMs) ||
      !isNonNegFin(session.nowMs) ||
      !isNonNegFin(session.capturedAtMs) ||
      session.nowMs - session.capturedAtMs > session.maxAgeMs
    ) {
      return false;
    }
  }
  return true;
}

function validateBracket(b, live) {
  if (!isObj(b)) return false;
  if (b.app !== undefined && (!isStr(b.app) || normApp(b.app) !== live.appNorm)) return false;
  if (b.window !== undefined && (!isStr(b.window) || b.window.trim() !== live.window)) return false;
  if (b.processId !== undefined && b.processId !== live.processId) return false;
  if (b.windowHandle !== undefined && (live.windowHandle === undefined || b.windowHandle !== live.windowHandle)) return false;
  if (b.generation !== undefined && b.generation !== live.generation) return false;
  if (b.scale !== undefined && (!isFin(b.scale) || b.scale <= 0 || (live.scale !== undefined && b.scale !== live.scale))) return false;
  if (b.desktopName !== undefined && (!isStr(b.desktopName) || b.desktopName.trim().toLowerCase() !== live.desktopName)) return false;
  if (b.modalOwnerProcessId !== undefined) {
    if (b.modalOwnerProcessId !== null && b.modalOwnerProcessId !== live.processId) return false;
    if (live.modalOwnerProcessId !== undefined && b.modalOwnerProcessId !== live.modalOwnerProcessId) return false;
  }
  if (b.modalOwnerWindowHandle !== undefined) {
    if (b.modalOwnerWindowHandle !== null && (live.windowHandle === undefined || b.modalOwnerWindowHandle !== live.windowHandle)) return false;
    if (live.modalOwnerWindowHandle !== undefined && b.modalOwnerWindowHandle !== live.modalOwnerWindowHandle) return false;
  }
  return true;
}

function matchesWindowEntry(entry, live) {
  return (
    (live.windowHandle !== undefined && entry === live.windowHandle) ||
    (isStr(entry) && entry.trim() === live.window)
  );
}

function matchesOwnerEntry(entry, live) {
  return (
    entry === live.processId ||
    (live.windowHandle !== undefined && entry === live.windowHandle) ||
    (isStr(entry) && normApp(entry) === live.appNorm)
  );
}

function validateOwnership(snapshot, live) {
  const { ownership, before, after } = snapshot;

  if (ownership !== undefined) {
    if (!isObj(ownership)) return false;
    if (!isFalseOrUndef(ownership.ambiguous) || !isFalseOrUndef(ownership.elevatedForeground)) return false;
    if (ownership.focusProcessId !== undefined && ownership.focusProcessId !== live.processId) return false;
    if (ownership.focusWindowHandle !== undefined && (live.windowHandle === undefined || ownership.focusWindowHandle !== live.windowHandle)) return false;
    if (ownership.modalOwnerProcessId !== undefined && ownership.modalOwnerProcessId !== null && ownership.modalOwnerProcessId !== live.processId) return false;
    if (ownership.modalOwnerWindowHandle !== undefined && ownership.modalOwnerWindowHandle !== null && (live.windowHandle === undefined || ownership.modalOwnerWindowHandle !== live.windowHandle)) return false;
    if (ownership.candidateWindows !== undefined) {
      if (
        !Array.isArray(ownership.candidateWindows) ||
        ownership.candidateWindows.length !== 1 ||
        !matchesWindowEntry(ownership.candidateWindows[0], live)
      ) {
        return false;
      }
    }
    if (ownership.owners !== undefined) {
      if (
        !Array.isArray(ownership.owners) ||
        ownership.owners.length !== 1 ||
        !matchesOwnerEntry(ownership.owners[0], live)
      ) {
        return false;
      }
    }
  }

  if (before !== undefined && !validateBracket(before, live)) return false;
  if (after !== undefined && !validateBracket(after, live)) return false;
  if (before !== undefined && after !== undefined) {
    // Drift in a key recorded by only one bracket would otherwise go unchecked.
    const declared = (b) =>
      BRACKET_KEYS.filter(
        (k) => k !== "modalOwnerProcessId" && k !== "modalOwnerWindowHandle" && b[k] !== undefined,
      ).join(",");
    if (declared(before) !== declared(after)) return false;
    for (const k of BRACKET_KEYS) {
      if (k === "modalOwnerProcessId" || k === "modalOwnerWindowHandle") {
        if ((before[k] ?? null) !== (after[k] ?? null)) return false;
      } else if (before[k] !== undefined && after[k] !== undefined) {
        const a = typeof before[k] === "string" ? before[k].trim().toLowerCase() : before[k];
        const b = typeof after[k] === "string" ? after[k].trim().toLowerCase() : after[k];
        if (a !== b) return false;
      }
    }
  }
  return true;
}

function validateSnapshotScope(snapshot, live) {
  if (
    !isTrueOrUndef(snapshot.scoped) ||
    !isTrueOrUndef(snapshot.inScope) ||
    !isFalseOrUndef(snapshot.unscoped) ||
    !isFalseOrUndef(snapshot.protected) ||
    !isFalseOrUndef(snapshot.isProtected)
  ) {
    return null;
  }
  if (snapshot.allowedApps !== undefined) {
    if (!Array.isArray(snapshot.allowedApps)) return null;
    if (!new Set(snapshot.allowedApps.filter(isStr).map(normApp)).has(live.appNorm)) return null;
  }
  if (snapshot.allowedProcessIds !== undefined) {
    if (!Array.isArray(snapshot.allowedProcessIds) || !snapshot.allowedProcessIds.includes(live.processId)) {
      return null;
    }
  }
  if (snapshot.allowedWindowHandles !== undefined) {
    if (
      !Array.isArray(snapshot.allowedWindowHandles) ||
      live.windowHandle === undefined ||
      !snapshot.allowedWindowHandles.includes(live.windowHandle)
    ) {
      return null;
    }
  }

  let allowedOrigins = null;
  let normalizedOrigin;
  if (snapshot.allowedOrigins !== undefined) {
    if (!Array.isArray(snapshot.allowedOrigins)) return null;
    allowedOrigins = new Set(snapshot.allowedOrigins.filter(isStr).map(normOrigin));
    if (snapshot.origin !== undefined) {
      if (!isStr(snapshot.origin)) return null;
      normalizedOrigin = normOrigin(snapshot.origin);
      if (!allowedOrigins.has(normalizedOrigin)) return null;
    }
  }

  return { scope: snapshot.scope, origin: normalizedOrigin, allowedOrigins };
}

function isPasswordNode(node, role) {
  if (!isFalseOrUndef(node.isPassword) || !isFalseOrUndef(node.password)) return true;
  if (role !== null && PASSWORD_ROLES.has(role)) return true;
  if (typeof node.inputType === "string" && node.inputType.trim().toLowerCase() === "password") return true;
  if (typeof node.valueType === "string" && node.valueType.trim().toLowerCase() === "password") return true;
  return false;
}

function isProtectedNode(node) {
  if (PROTECTED_NODE_FLAGS.some((k) => !isFalseOrUndef(node[k]))) return true;
  if (node.classification !== undefined && (!isStr(node.classification) || PROTECTED_TAGS.has(node.classification.trim().toLowerCase()))) return true;
  if (node.securityLevel !== undefined && (!isStr(node.securityLevel) || PROTECTED_TAGS.has(node.securityLevel.trim().toLowerCase()))) return true;
  if (node.state !== undefined) {
    if (!isObj(node.state)) return true;
    if (STATE_PROTECTED_FLAGS.some((k) => !isFalseOrUndef(node.state[k]))) return true;
  }
  if (node.states !== undefined) {
    if (!Array.isArray(node.states)) return true;
    for (const s of node.states) {
      if (typeof s !== "string") return true;
      const tag = s.trim().toLowerCase();
      if (tag === "password" || PROTECTED_TAGS.has(tag)) return true;
    }
  }
  return false;
}

function resolveNodeScope(node, role, live, scopeCtx, inheritedOrigin, isRoot = false) {
  if (!isTrueOrUndef(node.scoped) || !isTrueOrUndef(node.inScope) || !isFalseOrUndef(node.unscoped)) {
    return null;
  }
  if (scopeCtx.scope !== undefined && node.scope !== undefined && node.scope !== scopeCtx.scope) return null;
  if (node.processId !== undefined && node.processId !== live.processId) return null;
  if (node.windowHandle !== undefined && (live.windowHandle === undefined || node.windowHandle !== live.windowHandle)) return null;
  if (node.app !== undefined && (!isStr(node.app) || normApp(node.app) !== live.appNorm)) return null;

  if (scopeCtx.allowedOrigins !== null) {
    if (node.origin !== undefined) {
      if (!isStr(node.origin)) return null;
      const normalized = normOrigin(node.origin);
      if (!scopeCtx.allowedOrigins.has(normalized)) return null;
      return { origin: normalized };
    }
    if (role !== null && FRAME_ROLES.has(role)) {
      if (isRoot && inheritedOrigin !== undefined) return { origin: inheritedOrigin };
      return null;
    }
    return { origin: inheritedOrigin };
  }
  return { origin: undefined };
}

function deriveTargetId(node, pathKey, usedIds) {
  let base;
  if (isStr(node.id) && cleanId(node.id).length > 0) {
    base = cleanId(node.id);
  } else if (
    Array.isArray(node.runtimeId) &&
    node.runtimeId.length > 0 &&
    node.runtimeId.every((n) => typeof n === "number" && Number.isSafeInteger(n))
  ) {
    base = `uia:${node.runtimeId.join(".")}`;
  } else if (isStr(node.runtimeId) && cleanId(node.runtimeId).length > 0) {
    base = `uia:${cleanId(node.runtimeId)}`;
  } else if (isStr(node.automationId) && cleanId(node.automationId).length > 0) {
    base = `aid:${cleanId(node.automationId)}`;
  } else {
    base = `path:${pathKey}`;
  }

  let candidate = base;
  if (usedIds.has(candidate)) {
    candidate = `${base}@${pathKey}`;
    let n = 2;
    while (usedIds.has(candidate)) candidate = `${base}@${pathKey}#${n++}`;
  }
  usedIds.add(candidate);
  return candidate;
}

export function projectUIA(snapshot) {
  if (!isObj(snapshot)) return null;
  if (!isStr(snapshot.app) || !isStr(snapshot.window)) return null;
  if (!isPosInt(snapshot.processId)) return null;
  if (snapshot.windowHandle !== undefined && !isHandle(snapshot.windowHandle)) return null;
  if (!isNonNegInt(snapshot.generation)) return null;

  const frame = isNonNegInt(snapshot.frame)
    ? snapshot.frame
    : isStr(snapshot.frame)
      ? snapshot.frame.trim()
      : null;
  if (frame === null) return null;

  if (snapshot.scale !== undefined && (!isFin(snapshot.scale) || snapshot.scale <= 0)) {
    return null;
  }

  const app = snapshot.app.trim();
  const window = snapshot.window.trim();
  const live = {
    app,
    appNorm: normApp(app),
    window,
    processId: snapshot.processId,
    windowHandle: snapshot.windowHandle,
    generation: snapshot.generation,
    scale: snapshot.scale,
    desktopName: isStr(snapshot.desktop?.name) ? snapshot.desktop.name.trim().toLowerCase() : "",
    modalOwnerProcessId: isObj(snapshot.ownership) ? snapshot.ownership.modalOwnerProcessId : undefined,
    modalOwnerWindowHandle: isObj(snapshot.ownership) ? snapshot.ownership.modalOwnerWindowHandle : undefined,
  };

  if (!validateDesktop(snapshot)) return null;
  if (!validateSession(snapshot)) return null;
  if (!validateOwnership(snapshot, live)) return null;

  const scopeCtx = validateSnapshotScope(snapshot, live);
  if (scopeCtx === null) return null;

  const root = snapshot.tree;
  if (!isObj(root)) return null;
  const rootRole = normalizeRole(root.controlType ?? root.role);
  if (rootRole === null) return null;
  const rootScope = resolveNodeScope(root, rootRole, live, scopeCtx, scopeCtx.origin, true);
  if (isPasswordNode(root, rootRole) || isProtectedNode(root) || rootScope === null) {
    return null;
  }

  const rawBounds = snapshot.bounds !== undefined ? snapshot.bounds : snapshot.windowBounds;
  const rawRootRect = getRawRect(root);
  let windowBounds;
  if (rawBounds !== undefined) {
    windowBounds = parseRect(rawBounds);
    if (windowBounds === null) return null;
    if (rawRootRect !== undefined) {
      const rootRect = parseRect(rawRootRect);
      if (rootRect === null) return null;
      windowBounds = clipRect(rootRect, windowBounds);
      if (windowBounds === null) return null;
    }
  } else if (rawRootRect !== undefined) {
    windowBounds = parseRect(rawRootRect);
    if (windowBounds === null) return null;
  } else {
    return null;
  }

  const targets = [];
  const usedIds = new Set();
  const seen = new Set();
  let nodeCount = 0;

  function visit(node, depth, pathKey, isRoot, inheritedOrigin) {
    if (!isObj(node) || depth > MAX_DEPTH || ++nodeCount > MAX_NODES || seen.has(node)) {
      return false;
    }
    seen.add(node);

    const role = normalizeRole(node.controlType ?? node.role);
    let effectiveOrigin = inheritedOrigin;
    if (!isRoot) {
      if (isPasswordNode(node, role) || isProtectedNode(node)) return true;
      const scoped = resolveNodeScope(node, role, live, scopeCtx, inheritedOrigin, false);
      if (scoped === null) return true;
      effectiveOrigin = scoped.origin;
    }
    if (role === null) return false;
    if (node.children !== undefined && !Array.isArray(node.children)) return false;
    if (STRICT_BOOLEAN_FLAGS.some((k) => node[k] !== undefined && typeof node[k] !== "boolean")) return false;

    const children = node.children ?? [];
    const offscreen = node.isOffscreen === true || node.visible === false;
    const disabled = node.isEnabled === false || node.enabled === false;
    const rawRect = getRawRect(node);

    if (offscreen || disabled) {
      if (isRoot) return false;
      return rawRect === undefined || parseRect(rawRect, { allowZero: true }) !== null;
    }

    const isDecorative = DECORATIVE_ROLES.has(role);
    const isStructural =
      isRoot || STRUCTURAL_ROLES.has(role) || (role === "document" && children.length > 0);
    const shouldEmit = !isStructural && !isDecorative && node.isControlElement !== false;
    const unattributed = scopeCtx.allowedOrigins !== null && effectiveOrigin === undefined;

    if (shouldEmit && !unattributed) {
      if (rawRect === undefined) return false;
      const parsed = parseRect(rawRect);
      if (parsed === null) return false;
      const clipped = clipRect(parsed, windowBounds);
      if (clipped === null) return false;

      targets.push({
        id: deriveTargetId(node, pathKey, usedIds),
        label: normalizeLabel(node.label ?? node.name ?? ""),
        role,
        rect: clipped,
      });
    } else if (!unattributed && rawRect !== undefined && parseRect(rawRect) === null) {
      return false;
    }

    if (!isDecorative) {
      for (let i = 0; i < children.length; i++) {
        const nextPath = pathKey === "" ? String(i) : `${pathKey}.${i}`;
        if (!visit(children[i], depth + 1, nextPath, false, effectiveOrigin)) return false;
      }
    }
    return true;
  }

  if (!visit(root, 0, "", true, rootScope.origin)) return null;

  const safeApp = displayText(app, MAX_TEXT_LEN);
  const safeWindow = displayText(window, MAX_TEXT_LEN);
  const safeFrame = typeof frame === "string" ? displayText(frame, MAX_TEXT_LEN) : frame;
  if (!safeApp || !safeWindow || safeFrame === "") return null;
  return { app: safeApp, window: safeWindow, generation: snapshot.generation, frame: safeFrame, targets };
}
