const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;
const isOpaque = (v) => typeof v === 'string' && v.length > 0 && v.trim().length > 0;
const exactLabel = (v) =>
  typeof v === 'string' ? v.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
const normalizeText = v => exactLabel(v).toLowerCase();

function isValidRect(rect) {
  if (!Array.isArray(rect) || rect.length !== 4) return false;
  const [x, y, w, h] = rect;
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w >= 0 &&
    h >= 0 &&
    Number.isFinite(x + w) &&
    Number.isFinite(y + h)
  );
}

function isValidControl(c) {
  return (
    isObject(c) &&
    isOpaque(c.id) &&
    typeof c.role === 'string' &&
    typeof c.label === 'string' &&
    isOpaque(c.surface) &&
    typeof c.visible === 'boolean' &&
    typeof c.enabled === 'boolean' &&
    typeof c.protected === 'boolean' &&
    isValidRect(c.rect)
  );
}

function containsPoint(rect, px, py) {
  const [x, y, w, h] = rect;
  return w > 0 && h > 0 && px >= x && px <= x + w && py >= y && py <= y + h;
}

/**
 * Resolves a single unobstructed target control id from a current UI scene.
 * Pure, order-independent, and fail-closed: returns the target id string or null.
 *
 * @param {object} scene
 * @param {object} intent
 * @returns {string | null}
 */
export function resolveControl(scene, intent) {
  if (!isObject(scene) || !isObject(intent)) return null;
  if (!isPosInt(scene.generation) || !isPosInt(scene.frame) || !isOpaque(scene.surface)) return null;
  if (!isPosInt(intent.generation) || !isPosInt(intent.frame) || !isOpaque(intent.surface)) return null;

  const { controls } = scene;
  if (!Array.isArray(controls)) return null;

  if (
    scene.generation !== intent.generation ||
    scene.frame !== intent.frame ||
    scene.surface !== intent.surface
  ) {
    return null;
  }

  const targetRole = normalizeText(intent.role);
  const targetLabel = normalizeText(intent.label);
  if (!targetRole || !targetLabel) return null;

  const seenIds = new Set();
  let match = null;

  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    if (!isValidControl(c)) return null;
    if (seenIds.has(c.id)) return null;
    seenIds.add(c.id);

    if (
      c.surface === scene.surface &&
      c.visible &&
      c.enabled &&
      !c.protected &&
      normalizeText(c.role) === targetRole &&
      normalizeText(c.label) === targetLabel
    ) {
      if (match !== null) return null;
      match = c;
    }
  }

  // Case-folding can reveal confusable neighbors, never authorize a different label.
  if (match === null || exactLabel(match.label) !== exactLabel(intent.label)) return null;

  const [mx, my, mw, mh] = match.rect;
  if (mw <= 0 || mh <= 0) return null;
  const cx = mx + mw / 2;
  const cy = my + mh / 2;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;

  for (let i = 0; i < controls.length; i++) {
    const other = controls[i];
    if (other !== match && other.visible && containsPoint(other.rect, cx, cy)) {
      return null;
    }
  }

  return match.id;
}
