const TIMEOUT_MS = 5000;

function normalizeCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

function normalizeRevision(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().toUpperCase();
  if (!clean) return '';
  const m = /^R?0?([1-9])$/.exec(clean);
  return m ? `R0${m[1]}` : clean;
}

function validateSeed(raw) {
  if (raw === undefined) return 1;
  const n = typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw;
  if (!Number.isSafeInteger(n) || n < 1 || n > 1000) {
    throw new Error(`Invalid seed: ${raw}`);
  }
  return n;
}

async function waitUntil(read, fn, label, timeoutMs = TIMEOUT_MS) {
  const deadline = performance.now() + timeoutMs;
  while (true) {
    const value = await fn();
    if (value) return value;
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    // Wake on a catalog transition. A bounded wakeup only rechecks the
    // predicate if an event raced the subscription, never implies success.
    await read(`new Promise(resolve => {
      const events = ['catalog:ready','catalog:results','catalog:select']
      const done = () => {
        clearTimeout(timer)
        for(const event of events) document.removeEventListener(event,done)
        resolve(true)
      }
      const timer=setTimeout(done,250)
      for(const event of events) document.addEventListener(event,done)
    })`);
  }
}

async function clickPoint(call, x, y, clickCount = 1) {
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount,
  });
  await call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount,
  });
}

async function pressKey(call, key, code, keyCode) {
  await call('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
  });
  await call('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
  });
}

async function readLabeledInput(read, labelText) {
  return read(`(() => {
    const target = ${JSON.stringify(labelText)}.trim().toLowerCase();
    const matches = [];
    for (const label of document.querySelectorAll('form[role="search"] label')) {
      if ((label.textContent || '').trim().toLowerCase() !== target) continue;
      const el = label.control;
      if (!el || el.disabled || el.type !== 'search' || el.readOnly) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (hit && (hit === el || el.contains(hit))) {
        matches.push({ x: cx, y: cy, value: el.value, focused: document.activeElement === el });
      }
    }
    return matches.length === 1 ? matches[0] : null;
  })()`);
}

async function readSearchButton(read) {
  return read(`(() => {
    const matches = [];
    for (const btn of document.querySelectorAll('form[role="search"] button[type="submit"]')) {
      if (btn.disabled) continue;
      if ((btn.textContent || '').trim().toLowerCase() !== 'search') continue;
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (hit && (hit === btn || btn.contains(hit))) {
        matches.push({ x: cx, y: cy });
      }
    }
    return matches.length === 1 ? matches[0] : null;
  })()`);
}

async function fillObservedInput(read, call, labelText, text) {
  let info = await readLabeledInput(read, labelText);
  if (!info) throw new Error(`Observed input unavailable: ${labelText}`);

  await clickPoint(call, info.x, info.y, 1);

  if (info.value.length > 0) {
    await clickPoint(call, info.x, info.y, 3);
    await pressKey(call, 'Backspace', 'Backspace', 8);
    info = await readLabeledInput(read, labelText);
    if (!info) throw new Error(`Observed input lost after clear: ${labelText}`);

    if (info.value.length > 0) {
      const remaining = info.value.length;
      for (let i = 0; i < remaining; i++) {
        await pressKey(call, 'ArrowRight', 'ArrowRight', 39);
      }
      for (let i = 0; i < remaining; i++) {
        await pressKey(call, 'Backspace', 'Backspace', 8);
      }
      info = await readLabeledInput(read, labelText);
      if (!info || info.value.length > 0) {
        throw new Error(`Could not clear input via Input events: ${labelText}`);
      }
    }
  }

  info = await readLabeledInput(read, labelText);
  if (!info || !info.focused) {
    throw new Error(`Input not focused before typing: ${labelText}`);
  }

  await call('Input.insertText', { text });

  const after = await readLabeledInput(read, labelText);
  if (!after || after.value !== text) {
    throw new Error(`Input readback mismatch for ${labelText}`);
  }
}

async function readPageIdentity(read) {
  return read(`(() => {
    const app = document.getElementById('catalog-app');
    const badge = document.getElementById('seed-badge');
    const results = document.getElementById('results-list');
    const status = document.getElementById('search-status');
    const u = new URL(location.href);
    return {
      href: location.href,
      visible: document.visibilityState === 'visible',
      host: u.hostname,
      pathname: u.pathname,
      hasApp: Boolean(app),
      seedText: badge ? (badge.textContent || '').trim() : '',
      busy: results ? results.getAttribute('aria-busy') === 'true' : true,
      state: results ? results.dataset.state || '' : '',
      statusText: status ? (status.textContent || '').trim() : '',
    };
  })()`);
}

async function readView(read) {
  return read(`(() => {
    const list = document.getElementById('results-list');
    const app = document.getElementById('catalog-app');
    const pane = document.getElementById('detail-pane');
    if (!list || !app || !pane) return null;
    const lr = list.getBoundingClientRect();
    const rows = [];
    for (const btn of list.querySelectorAll('button.row-btn')) {
      if (btn.disabled) continue;
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.bottom <= lr.top || r.top >= lr.bottom) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < lr.left || cx >= lr.right || cy < lr.top || cy >= lr.bottom ||
          !btn.checkVisibility({opacityProperty:true, visibilityProperty:true})) continue;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || (hit !== btn && !btn.contains(hit))) continue;
      rows.push({
        code: (btn.querySelector('.cell-code')?.textContent || '').trim(),
        revision: (btn.querySelector('.cell-rev')?.textContent || '').trim(),
        title: (btn.querySelector('.cell-title')?.textContent || '').trim(),
        key: btn.dataset.recordKey,
        pressed: btn.getAttribute('aria-pressed') === 'true',
        rect: [r.left,r.top,r.width,r.height],
        x: cx,
        y: cy,
      });
    }
    const textOf = id => {
      const el = document.getElementById(id);
      if (!el || !el.checkVisibility({opacityProperty:true, visibilityProperty:true})) return null;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return hit && (el===hit || el.contains(hit)) ? el.textContent : null;
    };
    const meta = list.dataset;
    return {
      href: location.href,
      visible: document.visibilityState==='visible' && !document.querySelector(':modal'),
      seedText: textOf('seed-badge'),
      pending: Number(meta.pendingSeq),
      committed: Number(meta.searchSeq),
      committedCode: meta.committedCode,
      committedRevision: meta.committedRevision,
      ready: !list.inert && list.getAttribute('aria-busy')==='false' && meta.state==='ready',
      code: document.getElementById('code-input')?.value,
      revision: document.getElementById('rev-input')?.value,
      count: list.querySelectorAll('button.row-btn').length,
      active: list.querySelector('button.row-btn')?.matches(':active') === true,
      rows,
      detail: document.getElementById('detail-content')?.hidden === false ? {
        seq: Number(pane.dataset.detailSeq),
        appKey: app.dataset.selectedKey,
        paneKey: pane.dataset.selectedKey,
        selectedKey: textOf('selected-key'),
        heading: textOf('detail-heading'),
        title: textOf('detail-title'),
        code: textOf('detail-code'),
        revision: textOf('detail-revision'),
        quantityText: textOf('detail-quantity'),
        sourceRevision: textOf('detail-source-revision'),
        selectedRowCount: list.querySelectorAll('button.row-btn[aria-pressed="true"]').length,
      } : null,
    };
  })()`);
}

/**
 * Looks up a catalog record through the live synthetic catalog.html UI using
 * visible DOM reads and real CDP Input events only.
 *
 * @param {{ read: (expr: string) => Promise<any>, call: (method: string, params?: object) => Promise<any>, seed?: number, code: string, revision: string }} args
 * @returns {Promise<{ code: string, revision: string, title: string, quantity: number }>}
 */
export async function lookupCatalog({ read, call, seed, code, revision } = {}) {
  if (typeof read !== 'function' || typeof call !== 'function') {
    throw new TypeError('lookupCatalog requires read and call functions');
  }
  const expectedSeed = validateSeed(seed);
  const targetCode = normalizeCode(code);
  const targetRev = normalizeRevision(revision);
  if (!/^[A-Z]{3}-[0-9]{4}$/.test(targetCode) || !/^R0[1-9]$/.test(targetRev)) {
    throw new Error('Expected an exact synthetic item code and revision');
  }

  const expectedSeedBadge = `Seed ${String(expectedSeed).padStart(4, '0')}`;
  let href;

  await waitUntil(read, async () => {
    const id = await readPageIdentity(read);
    if (!id || !id.visible || id.href === 'about:blank' || !id.hasApp) return false;
    if (id.host !== '127.0.0.1' && id.host !== 'localhost') {
      throw new Error(`Unexpected catalog host: ${id.host}`);
    }
    const page = new URL(id.href);
    if (id.pathname !== '/catalog.html' || page.protocol !== 'http:' ||
        page.username || page.password || page.searchParams.getAll('seed').length !== 1 ||
        Number(page.searchParams.get('seed')) !== expectedSeed) {
      throw new Error(`Unexpected catalog path: ${id.pathname}`);
    }
    href = id.href;
    if (!id.statusText || id.statusText === 'Ready') return false;
    if (id.seedText !== expectedSeedBadge) {
      throw new Error(`Catalog seed mismatch: expected ${expectedSeedBadge}, got ${id.seedText}`);
    }
    if (id.busy || id.state !== 'ready') return false;
    const codeInput = await readLabeledInput(read, 'Item code');
    const revInput = await readLabeledInput(read, 'Revision');
    const submitBtn = await readSearchButton(read);
    return Boolean(codeInput && revInput && submitBtn);
  }, 'catalog page readiness');

  await fillObservedInput(read, call, 'Item code', targetCode);
  await fillObservedInput(read, call, 'Revision', targetRev);

  const submitBtn = await readSearchButton(read);
  if (!submitBtn) throw new Error('Observed Search button unavailable');
  const sameQuery = view => view?.visible && view.href === href &&
    view.seedText === expectedSeedBadge && view.code === targetCode && view.revision === targetRev;
  const prior = await readView(read);
  if (!sameQuery(prior) || !Number.isSafeInteger(prior.pending) || prior.pending < 0)
    throw Error('Query changed before submission');
  await clickPoint(call, submitBtn.x, submitBtn.y);
  const submitted = await readView(read);
  if (!sameQuery(submitted) || submitted.pending !== prior.pending + 1)
    throw Error('Search submission not witnessed');

  const seq = submitted.pending;
  const expectedHeading = `${targetCode} · ${targetRev}`;
  const expectedKey = `${targetCode}@${targetRev}`;
  const compactCode = targetCode.replace(/-/g, '');
  const sameResult = view => sameQuery(view) && view.ready &&
    view.pending === seq && view.committed === seq &&
    view.committedCode === targetCode && view.committedRevision === targetRev &&
    view.count === 1 && view.rows.length === 1 &&
    view.rows[0].key === expectedKey && view.rows[0].code === targetCode &&
    view.rows[0].revision === targetRev;
  const chosen = await waitUntil(read, async () => {
    const view = await readView(read);
    if (!sameQuery(view) || view.pending !== seq) {
      const changed = !view ? 'missing' : !view.visible ? 'hidden' : view.href !== href ? 'navigation'
        : view.seedText !== expectedSeedBadge ? 'seed' : view.code !== targetCode ? 'code'
        : view.revision !== targetRev ? 'revision' : 'sequence';
      throw Error('Search was superseded (' + changed + ')');
    }
    if (!view.ready) return null;
    if (!sameResult(view) || view.rows[0].pressed || view.detail)
      throw Error('Result changed before selection');
    return view.rows[0];
  }, 'delayed catalog search results');

  const {x,y} = chosen;
  async function checkHit(pressed) {
    const live = await readView(read);
    if (!sameResult(live) || live.active !== pressed || live.detail ||
        JSON.stringify(live.rows[0]) !== JSON.stringify(chosen))
      throw Error('Result changed before selection');
  }
  await call('Input.dispatchMouseEvent', {type:'mouseMoved',x,y});
  await checkHit(false);
  await call('Input.dispatchMouseEvent', {type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  let releaseOnRow = false;
  try {
    await checkHit(true);
    releaseOnRow = true;
  } finally {
    // If the list changed while pressed, release away from the old hit point.
    await call('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',buttons:0,
      x:releaseOnRow ? x : -1, y:releaseOnRow ? y : -1, clickCount:1});
  }

  // Read identity, query, pressed row and detail together in one browser turn.
  const detail = await waitUntil(read, async () => {
    const view = await readView(read);
    if (!sameResult(view)) throw Error('Search was superseded during selection');
    if (!view.detail) return null;
    if (!view.rows[0].pressed || view.rows[0].title !== chosen.title)
      throw Error('Detail identity validation failed');
    return view.detail;
  }, 'catalog detail view update');

  if (
    detail.seq !== seq || detail.appKey !== expectedKey || detail.paneKey !== expectedKey ||
    detail.heading !== expectedHeading ||
    detail.selectedKey !== expectedKey ||
    detail.code !== targetCode ||
    detail.revision !== targetRev ||
    detail.selectedRowCount !== 1 ||
    typeof detail.title !== 'string' ||
    detail.title.length === 0 ||
    detail.title !== chosen.title ||
    typeof detail.sourceRevision !== 'string' ||
    !new RegExp('^SRC-' + compactCode + '-' + targetRev + '[.][1-9]$').test(detail.sourceRevision)
  ) {
    throw new Error(`Detail identity validation failed for ${expectedKey}`);
  }

  if (typeof detail.quantityText !== 'string' || !/^[0-9]+$/.test(detail.quantityText)) {
    throw new Error(`Invalid detail quantity text: ${detail.quantityText}`);
  }
  const quantity = Number.parseInt(detail.quantityText, 10);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error(`Invalid detail quantity integer: ${detail.quantityText}`);
  }

  return {
    code: detail.code,
    revision: detail.revision,
    title: detail.title,
    quantity,
  };
}
