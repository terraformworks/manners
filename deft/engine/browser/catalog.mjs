const PREFIXES = Object.freeze([
  'BRM', 'CRD', 'DLM', 'FVN', 'GRX', 'HLP',
  'KLV', 'MRN', 'NXR', 'PLQ', 'TQN', 'VLT',
]);

const REVISIONS = Object.freeze([
  'R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R09',
]);

const MATERIALS = Object.freeze([
  'Anodized', 'Ceramic', 'Composite', 'Hardened',
  'Milled', 'Sintered', 'Tempered', 'Titanium',
]);

const ASSEMBLIES = Object.freeze([
  'Bearing Housing', 'Bellows Coupler', 'Busbar Clamp', 'Check Valve',
  'Encoder Mount', 'Flow Manifold', 'Gasket Carrier', 'Heat Spreader',
  'Latch Actuator', 'Optical Baffle', 'Relay Bracket', 'Torque Collar',
]);

const VARIANTS = Object.freeze([
  'Standard', 'High-Temp', 'Low-Mass', 'Sealed', 'Reinforced', 'Precision',
]);

const CATEGORIES = Object.freeze([
  'Actuators', 'Avionics', 'Fasteners', 'Hydraulics', 'Optics', 'Thermal',
]);

const AISLES = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']);
const STATUSES = Object.freeze(['Active', 'Active', 'Active', 'Low Stock', 'Audit Hold']);

function mulberry32(seed) {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function shuffle(rng, list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Parses URL query parameter 'seed' as a decimal integer 1..1000 (default 1).
 *
 * @param {string} [search='']
 * @returns {number}
 */
export function parseSeed(search = '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const raw = params.get('seed');
  if (!raw || !/^[0-9]+$/.test(raw)) return 1;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 && n <= 1000 ? n : 1;
}

/**
 * Generates deterministic fictional catalog data for a given seed (1..1000).
 * Produces 12 unique item codes x 3 distinct revisions = 36 records so every item
 * has 2 same-code different-revision decoys, plus a canonical target record.
 *
 * @param {number} [rawSeed=1]
 * @returns {{ seed: number, target: object, decoys: object[], records: object[] }}
 */
export function generateCatalog(rawSeed = 1) {
  const seed = Number.isSafeInteger(rawSeed) && rawSeed >= 1 && rawSeed <= 1000 ? rawSeed : 1;
  const rng = mulberry32(seed);
  const assemblies = shuffle(rng, ASSEMBLIES);
  const targetFamilyIndex = nextInt(rng, 0, PREFIXES.length - 1);
  const targetSlot = nextInt(rng, 0, 2);

  const rawRecords = [];
  let targetKey = '';

  for (let i = 0; i < PREFIXES.length; i++) {
    const prefix = PREFIXES[i];
    const num = nextInt(rng, 1000, 9999);
    const code = `${prefix}-${num}`;
    const material = MATERIALS[nextInt(rng, 0, MATERIALS.length - 1)];
    const assembly = assemblies[i];
    const category = CATEGORIES[nextInt(rng, 0, CATEGORIES.length - 1)];
    const familyRevs = shuffle(rng, REVISIONS).slice(0, 3);
    const familyVariants = shuffle(rng, VARIANTS).slice(0, 3);
    const baseQty = nextInt(rng, 20, 240);
    const qtySet = shuffle(rng, [
      baseQty,
      baseQty + nextInt(rng, 19, 175),
      baseQty + nextInt(rng, 210, 420),
    ]);

    for (let r = 0; r < 3; r++) {
      const revision = familyRevs[r];
      const key = `${code}@${revision}`;
      const patch = nextInt(rng, 1, 9);
      const isTarget = i === targetFamilyIndex && r === targetSlot;
      const status = isTarget ? 'Active' : STATUSES[nextInt(rng, 0, STATUSES.length - 1)];
      const bin = `${AISLES[nextInt(rng, 0, AISLES.length - 1)]}${nextInt(rng, 1, 9)}-${nextInt(rng, 1, 4)}`;

      const record = Object.freeze({
        key,
        code,
        revision,
        heading: `${code} · ${revision}`,
        title: `${material} ${assembly} (${familyVariants[r]})`,
        quantity: qtySet[r],
        sourceRevision: `SRC-${prefix}${num}-${revision}.${patch}`,
        bin,
        category,
        status,
      });

      if (isTarget) targetKey = key;
      rawRecords.push(record);
    }
  }

  const records = Object.freeze(shuffle(rng, rawRecords));
  const target = records.find((r) => r.key === targetKey);
  const decoys = Object.freeze(records.filter((r) => r.code === target.code && r.key !== target.key));
  return { seed, target, decoys, records };
}

function normalizeRevisionQuery(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  if (!clean) return '';
  const m = /^R?0?([1-9])$/.exec(clean);
  return m ? `R0${m[1]}` : clean;
}

/**
 * Filters catalog records by item code and optional revision.
 * Supports combined "CODE REV" or "CODE@REV" in code when revision is blank.
 *
 * @param {readonly object[]} records
 * @param {{ code?: string, revision?: string }} [query]
 * @returns {object[]}
 */
export function searchCatalog(records, { code = '', revision = '' } = {}) {
  let qCode = String(code || '').trim().toUpperCase();
  let qRev = normalizeRevisionQuery(revision);

  if (qCode && !qRev) {
    const combined = /^([A-Z0-9-]+)[\s@]+(R?0?[1-9])$/.exec(qCode);
    if (combined) {
      qCode = combined[1];
      qRev = normalizeRevisionQuery(combined[2]);
    }
  }

  return records.filter((rec) => {
    if (qCode && !rec.code.includes(qCode)) return false;
    if (qRev && rec.revision !== qRev) return false;
    return true;
  });
}

function initCatalogApp(doc = globalThis.document, win = globalThis.window) {
  const app = doc?.getElementById?.('catalog-app');
  if (!app) return null;

  const seed = parseSeed(win?.location?.search || '');
  const { records } = generateCatalog(seed);

  const seedBadge = doc.getElementById('seed-badge');
  const totalBadge = doc.getElementById('total-badge');
  const form = doc.getElementById('search-form');
  const codeInput = doc.getElementById('code-input');
  const revInput = doc.getElementById('rev-input');
  const clearBtn = doc.getElementById('search-clear');
  const statusEl = doc.getElementById('search-status');
  const resultsEl = doc.getElementById('results-list');
  const detailPane = doc.getElementById('detail-pane');
  const detailEmpty = doc.getElementById('detail-empty');
  const detailContent = doc.getElementById('detail-content');
  const detailStatus = doc.getElementById('detail-status');
  const selectedKeyEl = doc.getElementById('selected-key');
  const detailHeading = doc.getElementById('detail-heading');
  const detailTitle = doc.getElementById('detail-title');
  const detailCode = doc.getElementById('detail-code');
  const detailRevision = doc.getElementById('detail-revision');
  const detailQuantity = doc.getElementById('detail-quantity');
  const detailSourceRev = doc.getElementById('detail-source-revision');
  const detailBin = doc.getElementById('detail-bin');
  const detailCategory = doc.getElementById('detail-category');

  app.dataset.seed = String(seed);
  app.dataset.selectedKey = '';
  detailPane.dataset.selectedKey = '';
  seedBadge.textContent = `Seed ${String(seed).padStart(4, '0')}`;
  totalBadge.textContent = `${records.length} items`;

  let selectedKey = '';
  let activeSeq = 0;
  let debounceTimer = null;
  let resultTimer = null;
  let visibleRecords = records;
  Object.assign(resultsEl.dataset, {
    pendingSeq: '0', searchSeq: '0', committedCode: '', committedRevision: '',
  });

  function emit(name, detail) {
    app.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  }

  function selectRecord(record, renderedSeq, button) {
    const state = resultsEl.dataset;
    if (renderedSeq !== activeSeq || state.searchSeq !== String(renderedSeq) ||
        state.pendingSeq !== state.searchSeq || debounceTimer !== null || resultTimer !== null ||
        resultsEl.inert || state.state !== 'ready' || resultsEl.getAttribute('aria-busy') !== 'false' ||
        state.committedCode !== codeInput.value || state.committedRevision !== revInput.value ||
        !resultsEl.contains(button) || button.disabled || button.dataset.recordKey !== record.key ||
        !visibleRecords.includes(record)) return;
    selectedKey = record.key;
    app.dataset.selectedKey = record.key;
    detailPane.dataset.selectedKey = record.key;
    detailPane.dataset.detailSeq = String(renderedSeq);

    for (const btn of resultsEl.querySelectorAll('.row-btn')) {
      const isSelected = btn.dataset.recordKey === record.key;
      btn.dataset.selected = isSelected ? 'true' : 'false';
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }

    detailEmpty.hidden = true;
    detailContent.hidden = false;
    detailStatus.textContent = record.status;
    detailStatus.dataset.status = record.status;
    selectedKeyEl.textContent = record.key;
    detailHeading.textContent = record.heading;
    detailTitle.textContent = record.title;
    detailCode.textContent = record.code;
    detailRevision.textContent = record.revision;
    detailQuantity.textContent = String(record.quantity);
    detailSourceRev.textContent = record.sourceRevision;
    detailBin.textContent = record.bin;
    detailCategory.textContent = record.category;

    emit('catalog:select', {
      seed,
      key: record.key,
      code: record.code,
      revision: record.revision,
      heading: record.heading,
      title: record.title,
      quantity: record.quantity,
      sourceRevision: record.sourceRevision,
    });
  }

  function renderRows(matches, renderedSeq) {
    visibleRecords = matches;
    const frag = doc.createDocumentFragment();

    if (matches.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No records match the current item code and revision.';
      frag.appendChild(empty);
    } else {
      for (const rec of matches) {
        const isSelected = rec.key === selectedKey;
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'row-btn';
        btn.dataset.recordKey = rec.key;
        btn.dataset.code = rec.code;
        btn.dataset.revision = rec.revision;
        btn.dataset.selected = isSelected ? 'true' : 'false';
        btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        btn.setAttribute('aria-label', `${rec.code} ${rec.revision} — ${rec.title}`);

        const codeCell = doc.createElement('span');
        codeCell.className = 'cell-code';
        codeCell.textContent = rec.code;

        const revCell = doc.createElement('span');
        revCell.className = 'cell-rev';
        revCell.textContent = rec.revision;

        const titleCell = doc.createElement('span');
        titleCell.className = 'cell-title';
        titleCell.textContent = rec.title;

        const binCell = doc.createElement('span');
        binCell.className = 'cell-bin';
        binCell.textContent = rec.bin;

        const statusCell = doc.createElement('span');
        statusCell.className = 'cell-status';
        statusCell.dataset.status = rec.status;
        statusCell.textContent = rec.status;

        btn.append(codeCell, revCell, titleCell, binCell, statusCell);
        btn.addEventListener('click', () => selectRecord(rec, renderedSeq, btn));
        frag.appendChild(btn);
      }
    }

    resultsEl.replaceChildren(frag);
  }

  function queueSearch(debounce = false) {
    clearTimeout(debounceTimer);
    clearTimeout(resultTimer);
    debounceTimer = resultTimer = null;
    const seq = ++activeSeq;
    const code = codeInput.value;
    const revision = revInput.value;
    resultsEl.dataset.pendingSeq = String(seq);
    resultsEl.inert = true;
    resultsEl.setAttribute('aria-busy', 'true');
    resultsEl.dataset.state = 'loading';
    visibleRecords = [];
    resultsEl.replaceChildren();
    selectedKey = app.dataset.selectedKey = detailPane.dataset.selectedKey = '';
    delete detailPane.dataset.detailSeq;
    selectedKeyEl.textContent = '';
    detailContent.hidden = true;
    detailEmpty.hidden = false;
    statusEl.textContent = 'Searching catalog…';

    // Allocate the sequence when input changes. The later debounce callback
    // must never look like a newly submitted search.
    if (debounce) debounceTimer = setTimeout(() => startSearch(seq, code, revision), 90);
    else startSearch(seq, code, revision);
  }

  function startSearch(seq, code, revision) {
    if (seq !== activeSeq) return;
    debounceTimer = null;
    const delayMs = 120 + ((seed * 31 + seq * 47) % 140);
    resultTimer = setTimeout(() => {
      if (seq !== activeSeq) return;
      resultTimer = null;
      if (codeInput.value !== code || revInput.value !== revision) return;

      const matches = searchCatalog(records, { code, revision });
      renderRows(matches, seq);
      Object.assign(resultsEl.dataset, {
        searchSeq: String(seq), committedCode: code, committedRevision: revision,
      });
      resultsEl.inert = false;
      resultsEl.setAttribute('aria-busy', 'false');
      resultsEl.dataset.state = 'ready';
      statusEl.textContent =
        matches.length === 1 ? '1 matching record' : `${matches.length} matching records`;

      emit('catalog:results', {
        seq,
        seed,
        code,
        revision,
        count: matches.length,
        keys: matches.map((r) => r.key),
      });
    }, delayMs);
    emit('catalog:search-start', { seq, seed, code, revision, delayMs });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    queueSearch();
  });

  codeInput.addEventListener('input', () => queueSearch(true));
  revInput.addEventListener('input', () => queueSearch(true));

  clearBtn.addEventListener('click', () => {
    codeInput.value = '';
    revInput.value = '';
    queueSearch();
    codeInput.focus();
  });

  function focusFirstResult(event) {
    if (event.key !== 'ArrowDown') return;
    const first = resultsEl.querySelector('.row-btn');
    if (first) {
      event.preventDefault();
      first.focus();
    }
  }

  codeInput.addEventListener('keydown', focusFirstResult);
  revInput.addEventListener('keydown', focusFirstResult);

  resultsEl.addEventListener('keydown', (event) => {
    const rows = Array.from(resultsEl.querySelectorAll('.row-btn'));
    if (rows.length === 0) return;
    const idx = rows.indexOf(doc.activeElement);
    if (idx === -1) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      rows[Math.min(rows.length - 1, idx + 1)].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (idx === 0) codeInput.focus();
      else rows[idx - 1].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      rows[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      rows[rows.length - 1].focus();
    }
  });

  doc.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    const tag = doc.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    event.preventDefault();
    codeInput.focus();
    codeInput.select();
  });

  renderRows(records, activeSeq);
  statusEl.textContent = `${records.length} records loaded`;
  emit('catalog:ready', { seed, total: records.length });

  return { seed, getVisibleRecords: () => visibleRecords };
}

if (typeof document !== 'undefined' && document.getElementById?.('catalog-app')) {
  initCatalogApp(document, window);
}
