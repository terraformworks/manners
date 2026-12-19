const SVG_NS = 'http://www.w3.org/2000/svg';
const HOST_ATTR = 'data-cu-annotation';
const PAD = 4;
const CARD_GAP = 28;
const VIEWPORT_MARGIN = 12;
const DEFAULT_CARD_WIDTH = 240;
const HALO_STROKE = 'rgba(11, 15, 23, 0.78)';

const THEMES = Object.freeze({
  explain: Object.freeze({ kind: 'explain', label: 'Explain', accent: '#38BDF8', rgb: '56, 189, 248', badgeText: '#7DD3FC' }),
  plan: Object.freeze({ kind: 'plan', label: 'Plan', accent: '#FBBF24', rgb: '251, 191, 36', badgeText: '#FDE68A' }),
  review: Object.freeze({ kind: 'review', label: 'Review', accent: '#34D399', rgb: '52, 211, 153', badgeText: '#A7F3D0' }),
});

let instanceCounter = 0;

const round1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, min, max) => (min > max ? (min + max) / 2 : Math.min(max, Math.max(min, v)));
const cleanText = (v) => (v == null ? '' : String(v).trim());
const isConnected = (el, doc) => (typeof el.isConnected === 'boolean' ? el.isConnected : (doc?.contains?.(el) ?? true));
const setAttrIf = (el, k, v) => (v == null ? el.removeAttribute(k) : el.setAttribute(k, v));
const makeRect = (left, top, width, height) => ({
  left, top, width, height, right: left + width, bottom: top + height, cx: left + width / 2, cy: top + height / 2,
});
const overlapArea = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function make(doc, tag, attrs, opts = {}) {
  const el = opts.svg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
  if (attrs) setAttrs(el, attrs);
  if (opts.text !== undefined) el.textContent = opts.text;
  if (opts.style) Object.assign(el.style, opts.style);
  if (opts.children) for (const child of opts.children) if (child) el.appendChild(child);
  return el;
}

function getViewport(win, doc) {
  const layoutWidth = Math.max(1, doc?.documentElement?.clientWidth || win?.innerWidth || 1024);
  const layoutHeight = Math.max(1, doc?.documentElement?.clientHeight || win?.innerHeight || 768);
  const vv = win?.visualViewport;
  const left = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const top = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const width = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : layoutWidth;
  const height = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : layoutHeight;
  return { left, top, right: left + width, bottom: top + height, width, height, layoutWidth, layoutHeight };
}

function getTargetRadius(el, win, hw, hh) {
  const parsed = Number.parseFloat(win?.getComputedStyle?.(el)?.borderTopLeftRadius ?? '');
  const base = Number.isFinite(parsed) && parsed > 0 ? clamp(parsed + PAD, 6, 20) : 8;
  return round1(Math.max(0, Math.min(base, hw / 2, hh / 2)));
}

function placeCard(hl, w, h, vp, preferredSide) {
  const minX = vp.left + VIEWPORT_MARGIN;
  const maxX = Math.max(minX, vp.right - VIEWPORT_MARGIN - w);
  const minY = vp.top + VIEWPORT_MARGIN;
  const maxY = Math.max(minY, vp.bottom - VIEWPORT_MARGIN - h);
  const ideal = [
    { side: 'right', x: hl.right + CARD_GAP, y: clamp(hl.cy - h / 2, minY, maxY) },
    { side: 'bottom', x: clamp(hl.cx - w / 2, minX, maxX), y: hl.bottom + CARD_GAP },
    { side: 'top', x: clamp(hl.cx - w / 2, minX, maxX), y: hl.top - CARD_GAP - h },
    { side: 'left', x: hl.left - CARD_GAP - w, y: clamp(hl.cy - h / 2, minY, maxY) },
  ];

  const preferred = ideal.findIndex(c => c.side === preferredSide);
  if (preferred > 0) ideal.unshift(...ideal.splice(preferred, 1));
  for (const c of ideal) {
    if (c.x >= minX && c.x + w <= vp.right - VIEWPORT_MARGIN && c.y >= minY && c.y + h <= vp.bottom - VIEWPORT_MARGIN) {
      const box = makeRect(round1(c.x), round1(c.y), w, h);
      if (overlapArea(box, hl) === 0) return { side: c.side, box };
    }
  }

  const candidates = [
    ...ideal.map((c) => ({ side: c.side, x: clamp(c.x, minX, maxX), y: clamp(c.y, minY, maxY) })),
    { side: 'right', x: maxX, y: minY }, { side: 'right', x: maxX, y: maxY },
    { side: 'left', x: minX, y: minY }, { side: 'left', x: minX, y: maxY },
  ];

  let best = null;
  for (const c of candidates) {
    const box = makeRect(round1(c.x), round1(c.y), w, h);
    const overlap = overlapArea(box, hl);
    const distSq = (box.cx - hl.cx) ** 2 + (box.cy - hl.cy) ** 2;
    if (!best || overlap < best.overlap || (overlap === best.overlap && distSq > best.distSq)) {
      best = { side: c.side, box, overlap, distSq };
    }
  }
  return { side: best.side, box: best.box };
}

function computeLeader(hl, card, radius) {
  const [right, left, bottom, top] = [card.left - hl.right, hl.left - card.right, card.top - hl.bottom, hl.top - card.bottom];
  const maxGap = Math.max(right, left, bottom, top);
  if (maxGap <= 0) return null;

  const horiz = maxGap === right || maxGap === left;
  const dir = (horiz ? maxGap === right : maxGap === bottom) ? 1 : -1;
  const hInset = Math.min(radius + 2, (horiz ? hl.height : hl.width) / 2);
  const cInset = Math.min(horiz ? 14 : 16, (horiz ? card.height : card.width) / 2);
  const sx = horiz ? (dir > 0 ? hl.right : hl.left) : clamp(card.cx, hl.left + hInset, hl.right - hInset);
  const sy = horiz ? clamp(card.cy, hl.top + hInset, hl.bottom - hInset) : (dir > 0 ? hl.bottom : hl.top);
  const ex = horiz ? (dir > 0 ? card.left : card.right) : clamp(hl.cx, card.left + cInset, card.right - cInset);
  const ey = horiz ? clamp(hl.cy, card.top + cInset, card.bottom - cInset) : (dir > 0 ? card.top : card.bottom);
  const pull = Math.abs(horiz ? ex - sx : ey - sy) * 0.5 * dir;
  const [x1, y1] = [round1(sx), round1(sy)];
  const [c1x, c1y] = [round1(sx + (horiz ? pull : 0)), round1(sy + (horiz ? 0 : pull))];
  const [c2x, c2y] = [round1(ex - (horiz ? pull : 0)), round1(ey - (horiz ? 0 : pull))];
  return { path: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${round1(ex)} ${round1(ey)}`, sx: x1, sy: y1 };
}

function buildStyles({ accent, rgb, badgeText }) {
  return `
:host { all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
.cu-layer { position: fixed; inset: 0; pointer-events: none; -webkit-font-smoothing: antialiased; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.cu-svg { position: fixed; top: 0; left: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.cu-card { position: fixed; top: 0; left: 0; box-sizing: border-box; min-width: 176px; max-width: 280px; padding: 10px 12px 11px; border-radius: 10px; background: rgba(11, 15, 23, 0.96); color: #F8FAFC; border: 1px solid rgba(${rgb}, 0.55); pointer-events: none; animation: cu-enter 140ms cubic-bezier(0.2, 0.8, 0.2, 1) both; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.06) inset, 0 10px 28px rgba(0, 0, 0, 0.48), 0 2px 6px rgba(0, 0, 0, 0.32); }
.cu-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cu-header[data-has-body="true"] { margin-bottom: 6px; }
.cu-badge { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; line-height: 1; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: ${badgeText}; background: rgba(${rgb}, 0.16); border: 1px solid rgba(${rgb}, 0.45); padding: 3px 7px; border-radius: 999px; }
.cu-dot { width: 6px; height: 6px; border-radius: 999px; background: ${accent}; flex-shrink: 0; }
.cu-close { pointer-events: auto; appearance: none; border: 1px solid transparent; background: transparent; color: #CBD5E1; width: 24px; height: 24px; padding: 0; margin: -2px -4px -2px 0; border-radius: 6px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }
.cu-close:hover { background: rgba(255, 255, 255, 0.14); color: #FFFFFF; }
.cu-close:focus-visible { outline: 2px solid ${accent}; outline-offset: 2px; color: #FFFFFF; }
.cu-title { margin: 0; font-size: 13px; line-height: 1.35; font-weight: 600; color: #F8FAFC; overflow-wrap: anywhere; }
.cu-text { margin: 0; font-size: 12px; line-height: 1.45; font-weight: 400; color: #CBD5E1; overflow-wrap: anywhere; }
.cu-title + .cu-text { margin-top: 3px; }
.cu-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@keyframes cu-enter { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
.cu-layer[data-reduced-motion="true"] .cu-card, .cu-layer[data-reduced-motion="true"] .cu-close { animation: none; transition: none; }
@media (prefers-reduced-motion: reduce) { .cu-card, .cu-close { animation: none !important; transition: none !important; } }
@media (forced-colors: active) {
  .cu-card { background: Canvas; color: CanvasText; border: 2px solid CanvasText; box-shadow: none; }
  .cu-title, .cu-text, .cu-close { color: CanvasText; }
  .cu-highlight, .cu-leader { stroke: Highlight; }
  .cu-anchor { fill: Highlight; stroke: Canvas; }
}`;
}

/**
 * Mounts an accessible, non-blocking visual annotation overlay bound to a live DOM element.
 * @param {Element} element Target DOM element.
 * @param {{ title?: string, text?: string, kind?: 'explain'|'plan'|'review', preferredSide?: 'top'|'bottom'|'left'|'right', onDismiss?: (reason: 'close'|'escape'|'detached') => void }} [options]
 * @returns {() => void} Idempotent cleanup function (does not invoke onDismiss).
 */
export function annotate(element, { title, text, kind = 'explain', preferredSide, onDismiss } = {}) {
  if (!element || typeof element.getBoundingClientRect !== 'function') {
    throw new TypeError('annotate requires a DOM element with getBoundingClientRect()');
  }
  const doc = element.ownerDocument || globalThis.document;
  if (!doc || typeof doc.createElement !== 'function' || typeof doc.createElementNS !== 'function') {
    throw new TypeError('annotate requires a DOM element attached to a document');
  }
  const win = doc.defaultView || globalThis;
  const dismissCallback = typeof onDismiss === 'function' ? onDismiss : null;
  if (!isConnected(element, doc)) {
    dismissCallback?.('detached');
    return () => {};
  }
  const mountTarget = doc.body || doc.documentElement;
  if (!mountTarget || typeof mountTarget.appendChild !== 'function') {
    throw new TypeError('annotate requires a document with a mountable body or documentElement');
  }

  const theme = typeof kind === 'string' && Object.hasOwn(THEMES, kind) ? THEMES[kind] : THEMES.explain;
  const titleText = cleanText(title);
  const bodyText = cleanText(text);
  const idPrefix = `cu-ann-${++instanceCounter}`;
  const el = (tag, attrs, opts) => make(doc, tag, attrs, opts);
  const svgEl = (tag, attrs, opts) => make(doc, tag, attrs, { ...opts, svg: true });

  const host = el('div', { [HOST_ATTR]: 'true', 'data-cu-kind': theme.kind }, {
    style: { position: 'fixed', inset: '0', zIndex: '2147483647', pointerEvents: 'none' },
  });
  const root = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;

  const highlightHalo = svgEl('rect', { class: 'cu-highlight-halo', fill: 'none', stroke: HALO_STROKE, 'stroke-width': '5' });
  const highlightRect = svgEl('rect', { class: 'cu-highlight', fill: `rgba(${theme.rgb}, 0.12)`, stroke: theme.accent, 'stroke-width': '2.25' });
  const leaderHalo = svgEl('path', { class: 'cu-leader-halo', fill: 'none', stroke: HALO_STROKE, 'stroke-width': '5', 'stroke-linecap': 'round' });
  const leaderPath = svgEl('path', { class: 'cu-leader', fill: 'none', stroke: theme.accent, 'stroke-width': '2', 'stroke-linecap': 'round' });
  const anchorDot = svgEl('circle', { class: 'cu-anchor', r: '3.5', fill: theme.accent, stroke: '#0B0F17', 'stroke-width': '1.5' });
  const svg = svgEl('svg', { class: 'cu-svg', 'aria-hidden': 'true', focusable: 'false' }, {
    style: { position: 'fixed', top: '0', left: '0', pointerEvents: 'none' },
    children: [highlightHalo, highlightRect, leaderHalo, leaderPath, anchorDot],
  });

  const badge = el('span', { class: 'cu-badge' }, {
    children: [el('span', { class: 'cu-dot', 'aria-hidden': 'true' }), el('span', null, { text: theme.label })],
  });
  const closeIcon = svgEl('svg', { width: '12', height: '12', viewBox: '0 0 12 12', 'aria-hidden': 'true', focusable: 'false' }, {
    children: [svgEl('path', { d: 'M2.75 2.75 L9.25 9.25 M9.25 2.75 L2.75 9.25', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' })],
  });
  const closeBtn = el('button', { type: 'button', class: 'cu-close', 'aria-label': 'Dismiss annotation' }, {
    style: { pointerEvents: 'auto' }, children: [closeIcon],
  });
  const header = el('div', { class: 'cu-header', 'data-has-body': Boolean(titleText || bodyText) }, { children: [badge, closeBtn] });
  const titleEl = titleText ? el('div', { id: `${idPrefix}-title`, class: 'cu-title' }, { text: titleText }) : null;
  const textEl = bodyText ? el('p', { id: `${idPrefix}-text`, class: 'cu-text' }, { text: bodyText }) : null;
  const liveRegion = el('span', { class: 'cu-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, {
    text: [`${theme.label} annotation`, titleText, bodyText].filter(Boolean).join(': '),
  });
  const card = el('div', {
    class: 'cu-card', role: 'region', 'data-cu-kind': theme.kind,
    ...(titleEl ? { 'aria-labelledby': `${idPrefix}-title` } : { 'aria-label': `${theme.label} annotation` }),
    ...(textEl ? { 'aria-describedby': `${idPrefix}-text` } : {}),
  }, { style: { position: 'fixed', pointerEvents: 'none' }, children: [header, titleEl, textEl, liveRegion] });

  const layer = el('div', { class: 'cu-layer', 'data-cu-kind': theme.kind }, {
    style: { position: 'fixed', inset: '0', pointerEvents: 'none' },
    children: [svg, card],
  });
  root.appendChild(el('style', null, { text: buildStyles(theme) }));
  card.style.maxWidth = 'var(--cu-card-width, 280px)';
  root.appendChild(layer);

  const motionQuery = typeof win?.matchMedia === 'function' ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const applyReducedMotion = (m) => setAttrIf(layer, 'data-reduced-motion', m ? 'true' : null);
  applyReducedMotion(Boolean(motionQuery?.matches));

  let disposed = false;
  let rafId = null;
  let lastLayoutKey = null;
  const cleanups = [];

  const setVisible = (v) => {
    Object.assign(layer.style, { visibility: v ? 'visible' : 'hidden', opacity: v ? '1' : '0' });
    closeBtn.style.pointerEvents = v ? 'auto' : 'none';
    setAttrIf(layer, 'data-cu-offscreen', v ? null : 'true');
    setAttrIf(closeBtn, 'tabindex', v ? null : '-1');
  };

  function dispose(reason) {
    if (disposed) return;
    disposed = true;
    if (rafId !== null) { win?.cancelAnimationFrame?.(rafId); rafId = null; }
    for (const fn of cleanups.splice(0)) fn();
    if (typeof host.remove === 'function') host.remove();
    else host.parentNode?.removeChild?.(host);
    if (reason) dismissCallback?.(reason);
  }

  function update() {
    if (disposed) return;
    if (!isConnected(element, doc)) return dispose('detached');

    const rect = element.getBoundingClientRect();
    const vp = getViewport(win, doc);
    const rectRight = rect ? (rect.right ?? rect.left + rect.width) : 0;
    const rectBottom = rect ? (rect.bottom ?? rect.top + rect.height) : 0;
    const offscreen = !rect || (rect.width <= 0 && rect.height <= 0)
      || rectRight <= vp.left || rect.left >= vp.right || rectBottom <= vp.top || rect.top >= vp.bottom;
    if (offscreen) {
      if (lastLayoutKey !== 'offscreen') { lastLayoutKey = 'offscreen'; setVisible(false); }
      return;
    }

    const measured = card.getBoundingClientRect?.();
    const cardW = measured?.width > 0 ? Math.ceil(measured.width) : DEFAULT_CARD_WIDTH;
    const cardH = measured?.height > 0 ? Math.ceil(measured.height) : 44 + (titleText ? 20 : 0) + (bodyText ? 28 : 0);
    const hlW = Math.max(0, rect.width + PAD * 2);
    const hlH = Math.max(0, rect.height + PAD * 2);
    const radius = getTargetRadius(element, win, hlW, hlH);

    const key = [
      round1(rect.left), round1(rect.top), round1(rect.width), round1(rect.height),
      vp.left, vp.top, vp.width, vp.height, vp.layoutWidth, vp.layoutHeight, cardW, cardH, radius,
    ].join('|');
    if (key === lastLayoutKey) return;
    lastLayoutKey = key;

    setVisible(true);
    const hl = makeRect(round1(rect.left - PAD), round1(rect.top - PAD), round1(hlW), round1(hlH));
    setAttrs(svg, { width: vp.layoutWidth, height: vp.layoutHeight, viewBox: `0 0 ${vp.layoutWidth} ${vp.layoutHeight}` });
    for (const node of [highlightHalo, highlightRect]) {
      setAttrs(node, { x: hl.left, y: hl.top, width: hl.width, height: hl.height, rx: radius, ry: radius });
    }

    const placement = placeCard(hl, cardW, cardH, vp, preferredSide);
    Object.assign(card.style, { left: `${placement.box.left}px`, top: `${placement.box.top}px` });
    card.setAttribute('data-cu-placement', placement.side);

    const leader = computeLeader(hl, placement.box, radius);
    const vis = leader ? 'visible' : 'hidden';
    for (const node of [leaderHalo, leaderPath]) {
      node.setAttribute('d', leader ? leader.path : '');
      node.style.visibility = vis;
    }
    if (leader) setAttrs(anchorDot, { cx: leader.sx, cy: leader.sy });
    anchorDot.style.visibility = vis;
  }

  function scheduleUpdate() {
    if (disposed || rafId !== null) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => { rafId = null; update(); });
    } else update();
  }

  const cleanup = () => dispose(null);
  mountTarget.appendChild(host);
  update();
  if (disposed) return cleanup;

  const listen = (target, type, fn, opts) => {
    if (!target?.addEventListener) return;
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener?.(type, fn, opts));
  };
  const [capPassive, capOnly, passiveOnly] = [{ capture: true, passive: true }, { capture: true }, { passive: true }];
  const onKeyDown = (e) => { if (!disposed && e && !e.isComposing && (e.key === 'Escape' || e.key === 'Esc')) dispose('escape'); };

  listen(closeBtn, 'click', (e) => { e?.stopPropagation?.(); dispose('close'); });
  listen(win, 'scroll', scheduleUpdate, capPassive);
  listen(win, 'resize', scheduleUpdate, passiveOnly);
  listen(win, 'keydown', onKeyDown, capOnly);
  if (doc !== win) { listen(doc, 'scroll', scheduleUpdate, capPassive); listen(doc, 'keydown', onKeyDown, capOnly); }
  listen(win?.visualViewport, 'resize', scheduleUpdate, passiveOnly);
  listen(win?.visualViewport, 'scroll', scheduleUpdate, passiveOnly);
  listen(motionQuery, 'change', (e) => applyReducedMotion(Boolean(e?.matches ?? motionQuery?.matches)));

  if (typeof win?.ResizeObserver === 'function') {
    const ro = new win.ResizeObserver(scheduleUpdate);
    for (const target of [element, card, doc.documentElement]) if (target) ro.observe(target);
    cleanups.push(() => ro.disconnect());
  }

  const observeRoot = doc.documentElement || doc.body || doc;
  if (typeof win?.MutationObserver === 'function' && observeRoot) {
    const mo = new win.MutationObserver(() => {
      if (disposed) return;
      if (!isConnected(element, doc)) dispose('detached');
      else scheduleUpdate();
    });
    mo.observe(observeRoot, { childList: true, subtree: true });
    cleanups.push(() => mo.disconnect());
  }

  return cleanup;
}
