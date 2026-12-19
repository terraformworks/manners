import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { annotate } from '../browser/annotation.mjs';

function normalizeCapture(options) {
  if (typeof options === 'boolean') return options;
  return Boolean(options && options.capture);
}

class FakeEventTarget {
  constructor() {
    this._listeners = [];
  }

  addEventListener(type, listener, options) {
    if (typeof listener !== 'function') return;
    const capture = normalizeCapture(options);
    const exists = this._listeners.some(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (!exists) {
      this._listeners.push({ type, listener, capture });
    }
  }

  removeEventListener(type, listener, options) {
    const capture = normalizeCapture(options);
    this._listeners = this._listeners.filter(
      (entry) => !(entry.type === type && entry.listener === listener && entry.capture === capture),
    );
  }

  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : event;
    let stopped = false;
    evt.stopPropagation ??= () => {
      stopped = true;
    };
    for (const entry of [...this._listeners]) {
      if (entry.type === evt.type) {
        entry.listener(evt);
        if (stopped) break;
      }
    }
  }

  listenerCount(type) {
    if (type === undefined) return this._listeners.length;
    return this._listeners.filter((entry) => entry.type === type).length;
  }
}

class FakeShadowRoot {
  constructor(mode, host) {
    this.mode = mode;
    this.host = host;
    this.children = [];
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName, ownerDocument, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    super();
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.style = {};
    this.shadowRoot = null;
    this._textContent = '';
    this._rect = { left: 0, top: 0, width: 0, height: 0 };
    this._computedStyle = { borderTopLeftRadius: '0px' };

    if (ownerDocument._enableShadowDom !== false) {
      this.attachShadow = ({ mode }) => {
        this.shadowRoot = new FakeShadowRoot(mode, this);
        return this.shadowRoot;
      };
    }
  }

  get textContent() {
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value);
  }

  get innerHTML() {
    throw new Error('innerHTML getter must not be used');
  }

  set innerHTML(_value) {
    throw new Error('innerHTML setter must not be used');
  }

  get isConnected() {
    const root = this.ownerDocument?.documentElement;
    let cursor = this;
    while (cursor) {
      if (cursor === root) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  appendChild(child) {
    if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
      this.parentNode.removeChild(this);
    }
  }

  setRect({ left, top, width, height }) {
    this._rect = { left, top, width, height };
  }

  getBoundingClientRect() {
    const { left, top, width, height } = this._rect;
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    };
  }

  click() {
    this.dispatchEvent({ type: 'click' });
  }
}

class FakeMediaQueryList extends FakeEventTarget {
  constructor(media, matches = false) {
    super();
    this.media = media;
    this.matches = matches;
  }

  setMatches(next) {
    this.matches = Boolean(next);
    this.dispatchEvent({ type: 'change', matches: this.matches, media: this.media });
  }
}

class FakeDocument extends FakeEventTarget {
  constructor(defaultView, { enableShadowDom = true } = {}) {
    super();
    this.defaultView = defaultView;
    this._enableShadowDom = enableShadowDom;
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag) {
    return new FakeElement(tag, this);
  }

  createElementNS(ns, tag) {
    return new FakeElement(tag, this, ns);
  }

  contains(node) {
    return Boolean(node && node.isConnected);
  }
}

function createSyntheticEnv({
  width = 1200,
  height = 800,
  reducedMotion = false,
  enableShadowDom = true,
} = {}) {
  const rafQueue = new Map();
  let nextRafId = 1;
  const resizeObservers = [];
  const mutationObservers = [];

  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      this.disconnected = false;
      resizeObservers.push(this);
    }

    observe(target) {
      this.targets.add(target);
    }

    unobserve(target) {
      this.targets.delete(target);
    }

    disconnect() {
      this.disconnected = true;
      this.targets.clear();
    }

    trigger() {
      if (!this.disconnected) {
        this.callback([], this);
      }
    }
  }

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnected = false;
      mutationObservers.push(this);
    }

    observe(target, options) {
      this.observed.push({ target, options });
    }

    disconnect() {
      this.disconnected = true;
    }

    trigger(records = []) {
      if (!this.disconnected) {
        this.callback(records, this);
      }
    }
  }

  const visualViewport = new FakeEventTarget();
  visualViewport.width = width;
  visualViewport.height = height;
  visualViewport.offsetLeft = 0;
  visualViewport.offsetTop = 0;

  const mediaQueries = new Map();

  const win = new FakeEventTarget();
  win.innerWidth = width;
  win.innerHeight = height;
  win.visualViewport = visualViewport;
  win.ResizeObserver = FakeResizeObserver;
  win.MutationObserver = FakeMutationObserver;
  win.resizeObservers = resizeObservers;
  win.mutationObservers = mutationObservers;

  win.getComputedStyle = (el) => el._computedStyle || { borderTopLeftRadius: '0px' };
  win.matchMedia = (query) => {
    if (!mediaQueries.has(query)) {
      const matches = query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false;
      mediaQueries.set(query, new FakeMediaQueryList(query, matches));
    }
    return mediaQueries.get(query);
  };
  win.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };
  win.flushAnimationFrames = () => {
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of pending) {
      cb(16);
    }
  };
  win.pendingRafCount = () => rafQueue.size;

  const doc = new FakeDocument(win, { enableShadowDom });
  doc.documentElement.clientWidth = width;
  doc.documentElement.clientHeight = height;

  function setViewportSize(nextWidth, nextHeight) {
    win.innerWidth = nextWidth;
    win.innerHeight = nextHeight;
    doc.documentElement.clientWidth = nextWidth;
    doc.documentElement.clientHeight = nextHeight;
    visualViewport.width = nextWidth;
    visualViewport.height = nextHeight;
  }

  function createTarget(rect, { borderRadius = '6px' } = {}) {
    const el = doc.createElement('button');
    el.setRect(rect);
    el._computedStyle = { borderTopLeftRadius: borderRadius };
    doc.body.appendChild(el);
    return el;
  }

  return { win, doc, visualViewport, mediaQueries, setViewportSize, createTarget };
}

function collectNodes(root, out = []) {
  if (!root) return out;
  for (const child of root.children || []) {
    out.push(child);
    collectNodes(child, out);
  }
  return out;
}

function getOverlayParts(doc) {
  const host = doc.body.children.find((el) => el.getAttribute('data-cu-annotation') === 'true');
  assert.ok(host, 'expected annotation host mounted in document.body');
  const root = host.shadowRoot || host;
  const nodes = collectNodes(root);
  const byClass = (cls) =>
    nodes.find((n) => (n.getAttribute('class') || '').split(/\s+/).includes(cls));
  return {
    host,
    root,
    nodes,
    style: nodes.find((n) => n.tagName === 'STYLE'),
    layer: byClass('cu-layer'),
    svg: byClass('cu-svg'),
    highlightHalo: byClass('cu-highlight-halo'),
    highlight: byClass('cu-highlight'),
    leaderHalo: byClass('cu-leader-halo'),
    leader: byClass('cu-leader'),
    anchor: byClass('cu-anchor'),
    card: byClass('cu-card'),
    badge: byClass('cu-badge'),
    closeBtn: byClass('cu-close'),
    title: byClass('cu-title'),
    text: byClass('cu-text'),
    liveRegion: byClass('cu-sr-only'),
  };
}

function rectsOverlap(a, b) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 0 && y > 0;
}

describe('browser/annotation.mjs', () => {
  it('throws TypeError for missing or invalid element', () => {
    assert.throws(() => annotate(null), TypeError);
    assert.throws(() => annotate(undefined), TypeError);
    assert.throws(() => annotate({}), TypeError);
  });

  it('auto-dismisses immediately without mounting if element is already detached', () => {
    const { doc } = createSyntheticEnv();
    const detached = doc.createElement('div');
    detached.setRect({ left: 40, top: 40, width: 100, height: 40 });

    const reasons = [];
    const cleanup = annotate(detached, {
      title: 'Detached target',
      onDismiss: (reason) => reasons.push(reason),
    });

    assert.equal(typeof cleanup, 'function');
    assert.deepEqual(reasons, ['detached']);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
    cleanup();
    assert.deepEqual(reasons, ['detached']);
  });

  it('supports explain (cyan), plan (amber), and review (mint) kinds with safe fallback', () => {
    const cases = [
      { kind: 'explain', expectedKind: 'explain', stroke: '#38BDF8', label: 'Explain' },
      { kind: 'plan', expectedKind: 'plan', stroke: '#FBBF24', label: 'Plan' },
      { kind: 'review', expectedKind: 'review', stroke: '#34D399', label: 'Review' },
      { kind: undefined, expectedKind: 'explain', stroke: '#38BDF8', label: 'Explain' },
      { kind: 'unknown-kind', expectedKind: 'explain', stroke: '#38BDF8', label: 'Explain' },
    ];

    for (const c of cases) {
      const { doc, createTarget } = createSyntheticEnv();
      const target = createTarget({ left: 100, top: 200, width: 120, height: 40 });
      const cleanup = annotate(target, { title: 'Step', text: 'Details', kind: c.kind });
      const parts = getOverlayParts(doc);

      assert.equal(parts.host.getAttribute('data-cu-kind'), c.expectedKind);
      assert.equal(parts.layer.getAttribute('data-cu-kind'), c.expectedKind);
      assert.equal(parts.highlight.getAttribute('stroke'), c.stroke);
      assert.equal(parts.leader.getAttribute('stroke'), c.stroke);
      assert.equal(parts.anchor.getAttribute('fill'), c.stroke);
      assert.equal(parts.badge.children[1].textContent, c.label);

      cleanup();
    }
  });

  it('renders accessible structure, Shadow DOM isolation, and click-through except close button', () => {
    const { doc, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 120, top: 180, width: 140, height: 44 });

    const cleanup = annotate(target, {
      title: 'Submit order',
      text: 'This confirms payment and submits the form.',
      kind: 'review',
    });

    const parts = getOverlayParts(doc);
    assert.ok(parts.host.shadowRoot, 'expected open ShadowRoot');
    assert.equal(parts.host.shadowRoot.mode, 'open');

    // Click-through everywhere except close button
    assert.equal(parts.host.style.pointerEvents, 'none');
    assert.equal(parts.layer.style.pointerEvents, 'none');
    assert.equal(parts.svg.style.pointerEvents, 'none');
    assert.equal(parts.card.style.pointerEvents, 'none');
    assert.equal(parts.closeBtn.style.pointerEvents, 'auto');

    // ARIA attributes
    assert.equal(parts.svg.getAttribute('aria-hidden'), 'true');
    assert.equal(parts.card.getAttribute('role'), 'region');
    assert.equal(parts.card.getAttribute('aria-labelledby'), parts.title.getAttribute('id'));
    assert.equal(parts.card.getAttribute('aria-describedby'), parts.text.getAttribute('id'));
    assert.equal(parts.closeBtn.getAttribute('type'), 'button');
    assert.equal(parts.closeBtn.getAttribute('aria-label'), 'Dismiss annotation');
    assert.equal(parts.liveRegion.getAttribute('role'), 'status');
    assert.equal(parts.liveRegion.getAttribute('aria-live'), 'polite');
    assert.match(parts.liveRegion.textContent, /Review annotation/);
    assert.match(parts.liveRegion.textContent, /Submit order/);

    cleanup();
  });

  it('never uses innerHTML and preserves untrusted strings as plain text with no external assets', () => {
    const { doc, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 100, top: 100, width: 120, height: 40 });
    const xssTitle = '<img src=x onerror="alert(1)">';
    const xssText = '<script>window.pwned = true</script> & <b>bold</b>';

    const cleanup = annotate(target, {
      title: xssTitle,
      text: xssText,
      kind: 'explain',
    });

    const parts = getOverlayParts(doc);
    assert.equal(parts.title.textContent, xssTitle);
    assert.equal(parts.title.children.length, 0);
    assert.equal(parts.text.textContent, xssText);
    assert.equal(parts.text.children.length, 0);

    // Verify no external asset URLs in styles or attributes
    assert.doesNotMatch(parts.style.textContent, /https?:\/\//i);
    assert.doesNotMatch(parts.style.textContent, /url\(/i);
    for (const node of parts.nodes) {
      for (const value of node.attributes.values()) {
        assert.doesNotMatch(value, /https?:\/\//i);
      }
    }

    cleanup();
  });

  it('places card away from target with rounded highlight and smooth SVG cubic leader', () => {
    const { doc, createTarget } = createSyntheticEnv({ width: 1200, height: 800 });
    const target = createTarget({ left: 100, top: 200, width: 120, height: 40 }, { borderRadius: '6px' });

    const cleanup = annotate(target, {
      title: 'Primary action',
      text: 'Click to continue.',
      kind: 'plan',
    });

    const parts = getOverlayParts(doc);

    // Highlight outsets target by 4px with rounded corners
    const hx = Number(parts.highlight.getAttribute('x'));
    const hy = Number(parts.highlight.getAttribute('y'));
    const hw = Number(parts.highlight.getAttribute('width'));
    const hh = Number(parts.highlight.getAttribute('height'));
    const rx = Number(parts.highlight.getAttribute('rx'));
    assert.equal(hx, 96);
    assert.equal(hy, 196);
    assert.equal(hw, 128);
    assert.equal(hh, 48);
    assert.equal(rx, 10);

    // Card placed away from highlight without overlap
    const cardLeft = Number.parseFloat(parts.card.style.left);
    const cardTop = Number.parseFloat(parts.card.style.top);
    assert.equal(parts.card.getAttribute('data-cu-placement'), 'right');
    assert.ok(cardLeft > hx + hw, 'expected card placed to the right of highlight');
    assert.equal(
      rectsOverlap(
        { left: hx, top: hy, right: hx + hw, bottom: hy + hh },
        { left: cardLeft, top: cardTop, right: cardLeft + 240, bottom: cardTop + 92 },
      ),
      false,
    );

    // Smooth cubic Bézier SVG leader connects highlight edge to card edge
    const d = parts.leader.getAttribute('d');
    assert.match(d, /^M\s+[\d.-]+\s+[\d.-]+\s+C\s+[\d.-]+\s+[\d.-]+,\s+[\d.-]+\s+[\d.-]+,\s+[\d.-]+\s+[\d.-]+$/);
    assert.equal(parts.leaderHalo.getAttribute('d'), d);
    assert.equal(Number(parts.anchor.getAttribute('cx')), hx + hw);

    cleanup();
  });

  it('prefers the requested side only when the card fits', () => {
    const { doc, createTarget } = createSyntheticEnv({ width: 1200, height: 800 });
    for (const [left, expected] of [[600, 'left'], [100, 'right']]) {
      const target = createTarget({ left, top: 200, width: 120, height: 40 });
      const cleanup = annotate(target, { text: 'Preview', preferredSide: 'left' });
      assert.equal(getOverlayParts(doc).card.getAttribute('data-cu-placement'), expected);
      cleanup();
    }
  });

  it('flips card away from viewport edges when target is near right or bottom corner', () => {
    const { doc, createTarget } = createSyntheticEnv({ width: 900, height: 600 });
    const target = createTarget({ left: 740, top: 500, width: 130, height: 50 });

    const cleanup = annotate(target, {
      title: 'Corner control',
      text: 'Stays within viewport bounds.',
      kind: 'explain',
    });

    const parts = getOverlayParts(doc);
    const placement = parts.card.getAttribute('data-cu-placement');
    assert.ok(placement === 'top' || placement === 'left', `unexpected placement: ${placement}`);

    const cardLeft = Number.parseFloat(parts.card.style.left);
    const cardTop = Number.parseFloat(parts.card.style.top);
    assert.ok(cardLeft >= 12 && cardLeft + 240 <= 900 - 12);
    assert.ok(cardTop >= 12 && cardTop + 92 <= 600 - 12);

    const hl = {
      left: Number(parts.highlight.getAttribute('x')),
      top: Number(parts.highlight.getAttribute('y')),
      right: Number(parts.highlight.getAttribute('x')) + Number(parts.highlight.getAttribute('width')),
      bottom: Number(parts.highlight.getAttribute('y')) + Number(parts.highlight.getAttribute('height')),
    };
    assert.equal(
      rectsOverlap(hl, { left: cardLeft, top: cardTop, right: cardLeft + 240, bottom: cardTop + 92 }),
      false,
    );

    cleanup();
  });

  it('repositions on scroll, viewport resize, visualViewport change, and ResizeObserver', () => {
    const { win, doc, visualViewport, setViewportSize, createTarget } = createSyntheticEnv({
      width: 1200,
      height: 800,
    });
    const target = createTarget({ left: 100, top: 200, width: 120, height: 40 });
    const cleanup = annotate(target, { title: 'Live target', text: 'Tracks geometry.' });
    const parts = getOverlayParts(doc);

    // Move target on scroll
    target.setRect({ left: 100, top: 340, width: 120, height: 40 });
    win.dispatchEvent({ type: 'scroll' });
    win.flushAnimationFrames();
    assert.equal(Number(parts.highlight.getAttribute('y')), 336);

    // Move target near right edge and shrink viewport
    target.setRect({ left: 420, top: 120, width: 140, height: 40 });
    setViewportSize(600, 500);
    win.dispatchEvent({ type: 'resize' });
    win.flushAnimationFrames();
    assert.equal(parts.svg.getAttribute('viewBox'), '0 0 600 500');
    assert.notEqual(parts.card.getAttribute('data-cu-placement'), 'right');

    // VisualViewport offset shift
    visualViewport.offsetTop = 80;
    visualViewport.height = 420;
    visualViewport.dispatchEvent({ type: 'scroll' });
    win.flushAnimationFrames();
    const cardTopAfterVV = Number.parseFloat(parts.card.style.top);
    assert.ok(cardTopAfterVV >= 80 + 12);

    // ResizeObserver triggers update when target grows
    target.setRect({ left: 100, top: 160, width: 200, height: 60 });
    assert.equal(win.resizeObservers.length, 1);
    win.resizeObservers[0].trigger();
    win.flushAnimationFrames();
    assert.equal(Number(parts.highlight.getAttribute('width')), 208);
    assert.equal(Number(parts.highlight.getAttribute('height')), 68);

    cleanup();
  });

  it('hides overlay when target scrolls offscreen and reveals it when back in view', () => {
    const { win, doc, createTarget } = createSyntheticEnv({ width: 1000, height: 700 });
    const target = createTarget({ left: 100, top: 100, width: 120, height: 40 });
    const dismissed = [];

    const cleanup = annotate(target, {
      title: 'Scrollable item',
      onDismiss: (r) => dismissed.push(r),
    });
    const parts = getOverlayParts(doc);
    assert.equal(parts.layer.style.visibility, 'visible');

    // Scroll target above viewport
    target.setRect({ left: 100, top: -120, width: 120, height: 40 });
    win.dispatchEvent({ type: 'scroll' });
    win.flushAnimationFrames();
    assert.equal(parts.layer.style.visibility, 'hidden');
    assert.equal(parts.layer.getAttribute('data-cu-offscreen'), 'true');
    assert.equal(parts.closeBtn.style.pointerEvents, 'none');
    assert.deepEqual(dismissed, []);

    // Scroll back into viewport
    target.setRect({ left: 100, top: 220, width: 120, height: 40 });
    win.dispatchEvent({ type: 'scroll' });
    win.flushAnimationFrames();
    assert.equal(parts.layer.style.visibility, 'visible');
    assert.equal(parts.layer.getAttribute('data-cu-offscreen'), null);
    assert.equal(parts.closeBtn.style.pointerEvents, 'auto');
    assert.equal(Number(parts.highlight.getAttribute('y')), 216);

    cleanup();
  });

  it('auto-dismisses when target detaches from DOM and cleans up observers/listeners', () => {
    const { win, doc, visualViewport, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 100, top: 100, width: 100, height: 40 });
    const reasons = [];

    const cleanup = annotate(target, {
      title: 'Ephemeral button',
      onDismiss: (reason) => reasons.push(reason),
    });

    assert.equal(win.mutationObservers.length, 1);
    target.remove();
    win.mutationObservers[0].trigger();

    assert.deepEqual(reasons, ['detached']);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
    assert.equal(win.mutationObservers[0].disconnected, true);
    assert.equal(win.resizeObservers[0].disconnected, true);
    assert.equal(win.listenerCount(), 0);
    assert.equal(doc.listenerCount(), 0);
    assert.equal(visualViewport.listenerCount(), 0);

    // Idempotent cleanup after auto-dismiss
    cleanup();
    assert.deepEqual(reasons, ['detached']);
  });

  it('dismisses once on close button click and ignores subsequent cleanup', () => {
    const { win, doc, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 100, top: 100, width: 100, height: 40 });
    const reasons = [];

    const cleanup = annotate(target, {
      title: 'Closable',
      onDismiss: (reason) => reasons.push(reason),
    });
    const parts = getOverlayParts(doc);

    parts.closeBtn.click();
    assert.deepEqual(reasons, ['close']);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
    assert.equal(win.listenerCount(), 0);
    assert.equal(doc.listenerCount(), 0);

    cleanup();
    assert.deepEqual(reasons, ['close']);
  });

  it('dismisses on Escape key but ignores other keys and composing Escape', () => {
    const { win, doc, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 100, top: 100, width: 100, height: 40 });
    const reasons = [];

    annotate(target, {
      title: 'Keyboard dismiss',
      onDismiss: (reason) => reasons.push(reason),
    });

    win.dispatchEvent({ type: 'keydown', key: 'Enter' });
    win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true });
    assert.deepEqual(reasons, []);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      true,
    );

    win.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.deepEqual(reasons, ['escape']);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
  });

  it('cleanup removes overlay, cancels pending rAF, and does not invoke onDismiss', () => {
    const { win, doc, visualViewport, mediaQueries, createTarget } = createSyntheticEnv();
    const target = createTarget({ left: 100, top: 100, width: 100, height: 40 });
    const reasons = [];

    const cleanup = annotate(target, {
      title: 'Programmatic cleanup',
      onDismiss: (reason) => reasons.push(reason),
    });

    // Queue a rAF via scroll before cleaning up
    win.dispatchEvent({ type: 'scroll' });
    assert.equal(win.pendingRafCount(), 1);

    cleanup();
    cleanup(); // idempotent

    assert.deepEqual(reasons, []);
    assert.equal(win.pendingRafCount(), 0);
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
    assert.equal(win.listenerCount(), 0);
    assert.equal(doc.listenerCount(), 0);
    assert.equal(visualViewport.listenerCount(), 0);
    assert.equal(win.resizeObservers[0].disconnected, true);
    assert.equal(win.mutationObservers[0].disconnected, true);
    const mql = mediaQueries.get('(prefers-reduced-motion: reduce)');
    assert.equal(mql.listenerCount('change'), 0);
  });

  it('supports prefers-reduced-motion via CSS media query and live matchMedia updates', () => {
    const { doc, mediaQueries, createTarget } = createSyntheticEnv({ reducedMotion: true });
    const target = createTarget({ left: 100, top: 100, width: 100, height: 40 });

    const cleanup = annotate(target, { title: 'Reduced motion' });
    const parts = getOverlayParts(doc);

    assert.equal(parts.layer.getAttribute('data-reduced-motion'), 'true');
    assert.match(parts.style.textContent, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    const mql = mediaQueries.get('(prefers-reduced-motion: reduce)');
    mql.setMatches(false);
    assert.equal(parts.layer.getAttribute('data-reduced-motion'), null);

    mql.setMatches(true);
    assert.equal(parts.layer.getAttribute('data-reduced-motion'), 'true');

    cleanup();
  });

  it('falls back cleanly when attachShadow is unavailable', () => {
    const { doc, createTarget } = createSyntheticEnv({ enableShadowDom: false });
    const target = createTarget({ left: 100, top: 100, width: 120, height: 40 });

    const cleanup = annotate(target, {
      title: 'No shadow DOM',
      text: 'Still renders and cleans up.',
      kind: 'explain',
    });

    const parts = getOverlayParts(doc);
    assert.equal(parts.host.shadowRoot, null);
    assert.equal(parts.title.textContent, 'No shadow DOM');
    assert.equal(parts.text.textContent, 'Still renders and cleans up.');

    cleanup();
    assert.equal(
      doc.body.children.some((el) => el.getAttribute('data-cu-annotation') === 'true'),
      false,
    );
  });
});
