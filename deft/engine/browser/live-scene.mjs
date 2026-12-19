const ROLES = new Set(['button', 'slider', 'menuitem']);
const SELECTOR = 'button,[role~="button"],[role~="slider"],[role~="menuitem"],input[type="range"],input[type="button"],input[type="submit"],input[type="reset"]';
const IGNORED = new Set(['input', 'textarea', 'select', 'option', 'script', 'style', 'noscript', 'template']);
const ids = new WeakMap(), byId = new Map();

const clean = (s) => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
const num = (v) => (Number.isFinite(v) ? v : 0);
const tagOf = (el) => el?.tagName?.toLowerCase() || '';
const parentEl = (el) => el?.parentElement ?? (el?.parentNode?.getAttribute ? el.parentNode : null);
const hasFlag = (el, a) => { const v = el?.getAttribute?.(a); return v != null && v.toLowerCase() !== 'false'; };
const isConfidential = (el) => hasFlag(el, 'data-confidential') || hasFlag(el, 'data-cu-confidential')
  || hasFlag(el, 'data-cu-annotation') || (tagOf(el) === 'form' && Boolean(el.querySelector?.('input[type="password"]')));
const isProtected = el => hasFlag(el,'data-protected') || hasFlag(el,'data-cu-protected') ||
  el.getAttribute?.('data-locked') === 'true';

function idFor(el) {
  if (ids.has(el)) return ids.get(el);
  let id;
  do id = 'c_' + Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join(''); while (byId.has(id));
  ids.set(el, id); byId.set(id, new WeakRef(el));
  return id;
}
function roleOf(el) {
  const explicit = el?.getAttribute?.('role')?.trim().toLowerCase().split(/\s+/)[0];
  if (explicit) return ROLES.has(explicit) ? explicit : null;
  const tag = tagOf(el);
  if (tag === 'button') return 'button';
  const t = tag === 'input' ? (el.getAttribute?.('type') || el.type || '').toLowerCase() : '';
  return t === 'range' ? 'slider' : (t === 'button' || t === 'submit' || t === 'reset' ? 'button' : null);
}
function isSkipped(el) {
  for (let c = el; c; c = parentEl(c)) if (c.inert === true || c.hasAttribute?.('inert') || isConfidential(c)) return true;
  return false;
}
function isHidden(el, win, checkVis = false) {
  if (el.hidden === true || el.hasAttribute?.('hidden')) return true;
  const cs = win?.getComputedStyle?.(el);
  return Boolean(cs && (cs.display === 'none' || Number.parseFloat(cs.opacity) === 0 || (checkVis && (cs.visibility === 'hidden' || cs.visibility === 'collapse'))));
}
function visibleText(node, win, isRoot = false) {
  if (!node || node.nodeType === 3) return node?.nodeValue || '';
  if ((node.nodeType !== undefined && node.nodeType !== 1) || IGNORED.has(tagOf(node)) || isConfidential(node)) return '';
  if (isProtected(node) || node.inert || node.hasAttribute?.('inert') ||
      node.getAttribute?.('aria-hidden') === 'true' || (!isRoot && isHidden(node, win, true))) return '';
  return node.childNodes?.length ? Array.from(node.childNodes, (c) => visibleText(c, win)).join(' ') : (node.textContent || '');
}
function labelOf(el, root, win) {
  const aria = clean(el.getAttribute?.('aria-label'));
  if (aria) return aria;
  // Never derive a partial action name from a mix of allowed and forbidden text.
  const textFrom = ns => {
    const parts = [];
    for (const node of ns) {
      if (!node || !root.contains(node) || isSkipped(node)) return '';
      for (let cur=node; cur; cur=parentEl(cur)) {
        if (isHidden(cur,win,true) || isProtected(cur) ||
            cur.getAttribute?.('aria-hidden') === 'true') return '';
      }
      const part = clean(visibleText(node,win));
      if (!part) return '';
      parts.push(part);
    }
    return parts.join(' ');
  };
  const refs = clean(el.getAttribute?.('aria-labelledby'));
  if (refs) {
    const sources=Array.from(root.querySelectorAll('[id]'));
    return textFrom(refs.split(' ').map(ref=>{
      const matches=sources.filter(n=>n.id===ref);
      return matches.length===1 ? matches[0] : null;
    }));
  }
  if (el.labels?.length) return textFrom(el.labels);
  return clean(visibleText(el, win, true));
}
function hitVisible(el, [x, y, w, h], root, doc, win) {
  if (w <= 0 || h <= 0) return false;
  const [vw, vh] = [win?.innerWidth || doc?.documentElement?.clientWidth || Infinity, win?.innerHeight || doc?.documentElement?.clientHeight || Infinity];
  const [l, t, r, b] = [Math.max(0, x), Math.max(0, y), Math.min(vw, x + w), Math.min(vh, y + h)];
  if (r <= l || b <= t) return false;
  const hitRoot = typeof root.elementFromPoint === 'function' ? root : doc;
  if (typeof hitRoot?.elementFromPoint !== 'function') return false;
  const hit = hitRoot.elementFromPoint((l + r) / 2, (t + b) / 2);
  return Boolean(hit && (hit === el || el.contains?.(hit)));
}

export function capture(root, { frame, generation, surface } = {}) {
  const controls = [];
  if (!root || typeof root.querySelectorAll !== 'function') return { frame, generation, surface, controls };
  const doc = root.ownerDocument || (typeof root.elementFromPoint === 'function' ? root : globalThis.document);
  const win = doc?.defaultView || globalThis;
  for (const el of root.querySelectorAll(SELECTOR)) {
    const role = roleOf(el);
    if (!role) continue;
    let ctrlSurface = null, isProt = false, inRoot = true, hidden = isHidden(el, win, true);
    let enabled = !(el.disabled === true || el.hasAttribute?.('disabled') || el.getAttribute?.('aria-disabled') === 'true');
    for (let cur = el; cur; cur = parentEl(cur)) {
      if (cur.inert === true || cur.hasAttribute?.('inert') || isConfidential(cur)) { enabled = null; break; }
      if ((cur !== el && isHidden(cur, win)) || cur.getAttribute?.('aria-hidden')==='true') hidden = true;
      if (inRoot && (cur === root || cur === doc?.documentElement)) inRoot = false;
      if (inRoot && ctrlSurface == null) ctrlSurface = clean(cur.getAttribute?.('data-surface')) || null;
      if (isProtected(cur)) isProt = true;
      if (cur !== el && enabled && tagOf(cur) === 'fieldset' && (cur.disabled === true || cur.hasAttribute?.('disabled'))
        && !Array.from(cur.children || []).find((c) => tagOf(c) === 'legend')?.contains?.(el)) enabled = false;
    }
    if (enabled === null) continue;
    const r = el.getBoundingClientRect?.() || {};
    const rect = [num(r.left ?? r.x), num(r.top ?? r.y), num(r.width), num(r.height)];
    const visible = !hidden && hitVisible(el, rect, root, doc, win);
    const label = visible && !isProt && (ctrlSurface ?? surface) === surface ? labelOf(el, root, win) : '';
    controls.push({ id: idFor(el), role, label, rect, surface: ctrlSurface ?? surface,
      visible, enabled, protected: isProt });
  }
  return { frame, generation, surface, controls };
}

export function lookup(id, root = globalThis.document) {
  if (typeof id !== 'string' || !id || !root) return null;
  const ref = byId.get(id), el = ref?.deref();
  if (!el) { if (ref) byId.delete(id); return null; }
  return el.isConnected !== false && (typeof root.contains !== 'function' || root.contains(el)) && !isSkipped(el) && roleOf(el) ? el : null;
}
