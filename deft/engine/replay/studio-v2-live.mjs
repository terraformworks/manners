// Track I, 14 Dec 2026. Live headless Chrome CDP verification & walkthrough runner for Cutroom Studio v2.
// Usage: node replay/studio-v2-live.mjs [--record <dir>] [--pace] [--packed <file.html>]
// Serves local browser/ over ephemeral 127.0.0.1:0 with strict CSP, launches private headless Chrome
// via CDP pipe (no inherited profile, strict TMPDIR), runs the 4-part Studio v2 walkthrough at 1280x800,
// prints a JSON scorecard, and exits 1 on any failure.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = join(ENGINE, 'browser');

const REQUIRED_ASSETS = [
  'studio-v2.html',
  'studio-v2.mjs',
  'guide.mjs',
  'multi-intent.mjs',
  'editor.css',
  'studio.css',
];
const OPTIONAL_ASSETS = [
  'studio-v2.css',
  'editor.mjs',
  'studio.mjs',
  'intent.mjs',
  'history.mjs',
  'teach.mjs',
  'assistant.mjs',
  'annotation.mjs',
  'point.mjs',
  'gesture.mjs',
  'live-scene.mjs',
  'bind.mjs',
  'scope-check.mjs',
];
const MIME_TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
};
const CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'";

function parseArgs(argv) {
  let recordDir = null;
  let pace = false;
  let packedFile = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--pace') {
      pace = true;
    } else if (arg === '--record') {
      recordDir = argv[++i] ?? null;
      if (!recordDir || recordDir.startsWith('--')) throw new Error('--record requires a directory path');
    } else if (arg.startsWith('--record=')) {
      recordDir = arg.slice('--record='.length);
      if (!recordDir) throw new Error('--record= requires a directory path');
    } else if (arg === '--packed') {
      packedFile = argv[++i] ?? null;
      if (!packedFile || packedFile.startsWith('--')) throw new Error('--packed requires an HTML path');
    } else if (arg.startsWith('--packed=')) {
      packedFile = arg.slice('--packed='.length);
      if (!packedFile) throw new Error('--packed= requires an HTML path');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { recordDir: recordDir ? resolve(recordDir) : null, pace, packedFile: packedFile ? resolve(packedFile) : null };
}

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  if (process.platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  }
  for (const bin of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(bin)) return bin;
  }
  return 'chromium';
}

async function serveBrowser() {
  const assets = new Map();
  for (const file of REQUIRED_ASSETS) {
    const full = join(BROWSER, file);
    if (!existsSync(full)) throw new Error(`Missing required asset: browser/${file}`);
    assets.set('/' + file, readFileSync(full));
  }
  for (const file of OPTIONAL_ASSETS) {
    const full = join(BROWSER, file);
    if (existsSync(full)) assets.set('/' + file, readFileSync(full));
  }
  const layoutPath = join(ENGINE, 'layout.mjs');
  if (existsSync(layoutPath)) assets.set('/layout.mjs', readFileSync(layoutPath));

  const server = createServer((req, res) => {
    const pathname = (req.url || '/').split('?', 1)[0];
    const path = pathname === '/' ? '/studio-v2.html' : pathname;
    const data = assets.get(path);
    const addr = server.address();
    if (req.method !== 'GET' || !data || !addr || req.headers.host !== `127.0.0.1:${addr.port}`) {
      res.writeHead(404).end();
      return;
    }
    const ext = path.split('.').pop();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    }).end(data);
  });

  await new Promise((res, rej) => server.once('error', rej).listen(0, '127.0.0.1', res));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/studio-v2.html`,
    close: () => new Promise((res) => server.close(() => res())),
  };
}

function launchChrome(profileDir, profileTmp) {
  const chrome = findChrome();
  const child = spawn(
    chrome,
    [
      '--user-data-dir=' + profileDir,
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--remote-debugging-pipe',
      '--window-size=1280,800',
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, TMPDIR: profileTmp },
    },
  );

  let serial = 0;
  let buffer = '';
  let sessionId = null;
  const pending = new Map();
  const runtimeErrors = [];

  const failPending = (err) => {
    for (const resolveFn of pending.values()) resolveFn({ error: { message: err.message } });
    pending.clear();
  };

  child.once('error', failPending);
  child.once('exit', (code, sig) => failPending(new Error(`Chrome exited (${code ?? sig})`)));
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        runtimeErrors.push(d?.exception?.description || d?.text || 'Runtime exception');
      }
      const fn = pending.get(msg.id);
      if (fn) {
        pending.delete(msg.id);
        fn(msg);
      }
    }
  });

  const rawCall = (method, params = {}, sid = undefined) =>
    new Promise((res, rej) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout on ${method}`));
      }, 15_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      });
      const payload = sid ? { id, method, params, sessionId: sid } : { id, method, params };
      child.stdio[3].write(JSON.stringify(payload) + '\0');
    });

  const call = (method, params = {}) => rawCall(method, params, sessionId);

  const init = async () => {
    const { targetInfos } = await rawCall('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page') ?? targetInfos[0];
    if (!page) throw new Error('No Chrome page target found');
    const attached = await rawCall('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    sessionId = attached.sessionId;
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
  };

  const evaluate = async (expression) => {
    const res = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
    }
    return res.result?.value;
  };

  const close = async () => {
    try {
      await rawCall('Browser.close');
    } catch {
      // Ignore if already shutting down.
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await sleep(250);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  };

  return { init, call, evaluate, close, runtimeErrors };
}

// Executed inside the browser page to inspect state and locate controls semantically.
function pageInspect() {
  const shown = (el) => {
    if (!el || el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const centerOf = (el) => {
    if (!shown(el)) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      rect: [r.left, r.top, r.width, r.height],
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      text: (el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
      id: el.id || null,
    };
  };
  const findFirst = (selectors, textRe = null, tagFilter = null) => {
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (shown(el)) return el;
      }
    }
    if (textRe) {
      const re = new RegExp(textRe, 'i');
      const nodes = document.querySelectorAll(tagFilter || 'button, [role="button"], input, [role="slider"]');
      for (const el of nodes) {
        if (!shown(el)) continue;
        const label = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.replace(/\s+/g, ' ').trim();
        if (re.test(label)) return el;
      }
    }
    return null;
  };

  const briefInput = findFirst(['#v2-brief', '#brief-input', '[data-role="brief"]', 'input[type="text"]', 'textarea']);
  const previewBtn = findFirst(['[data-control="brief-preview"]', '#brief-preview', '[data-action="preview"]'], '^preview$', 'button, [role="button"]');
  const applyBtn = findFirst(['[data-control="apply"]', '#brief-apply', '[data-action="apply"]'], '^apply(?:\\b|$)', 'button, [role="button"]');
  const undoBtn = findFirst(['[data-control="undo"]', '#brief-undo', '[data-action="undo"]'], '^undo$', 'button, [role="button"]');
  const sliderEl = findFirst(['#v2-slider', '[data-control="slider"]', '#preview-slider', '#trim-slider', 'input[type="range"]', '[role="slider"]', '#trim']);
  const presetEl = findFirst(
    ['[data-control="preset-medium-later"]', '[data-control="preset-subtle-later"]', '[data-delta="15"]', '[data-delta="6"]', '[data-preset="15"]', '[data-preset="6"]', '[data-preset]', '.preset-chip'],
    '^(?:medium|subtle|bold)\\s*[+\\-−]\\d+f$',
    'button, [role="button"]',
  );
  const guideBtn = findFirst(
    ['[data-control="guide-later"]', '#guide-start', '#guide-later', '[data-action="guide"]', '[data-guide]'],
    'guide(?::|\\s*me)',
    'button, [role="button"]',
  );
  const playBtn = findFirst(['[data-control="play"]', '#play'], '^(?:▶|play)$', 'button, [role="button"]');
  const protectedBtn = findFirst(
    ['[data-control="delete-soundtrack"]', '#delete-soundtrack', '[data-action="delete-soundtrack"]', '[data-protected="true"]'],
    'delete\\s+(?:soundtrack|audio)',
    'button, [role="button"]',
  );
  const takeoverBtn = findFirst(
    ['[data-control="takeover"]', '#guide-takeover', '[data-action="takeover"]'],
    'you\\s+do\\s+the\\s+rest|take\\s+over',
    'button, [role="button"]',
  );
  const spotlightEl = findFirst([
    '#v2-overlay .ring',
    '[data-guide-overlay]',
    '[data-overlay="guide"]',
    '.guide-spotlight',
    '.guide-overlay',
    '#guide-overlay',
    '#guide-spotlight',
  ]);

  // Read live numeric split / preview split from explicit hook, dataset, slider, or position text.
  const hook =
    typeof window.__cutroomV2State === 'function'
      ? window.__cutroomV2State()
      : typeof window.__studioV2?.getState === 'function'
        ? window.__studioV2.getState()
        : null;

  const parseNum = (v) => {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  };
  let split = parseNum(hook?.split ?? hook?.timeline?.split ?? document.documentElement.dataset.split);
  if (split === null) {
    const framesNode = document.querySelector('#v2-frames');
    if (framesNode) {
      const m = /(?:Before:\s*frame|Cut at frame)\s+(\d{1,3})\b/i.exec(framesNode.textContent || '');
      if (m) split = parseNum(m[1]);
    }
  }
  if (split === null) {
    const splitNode = document.querySelector('[data-split], #position, #split-value');
    const ds = splitNode?.dataset?.split;
    split = parseNum(ds);
    if (split === null && splitNode) {
      const m = /\b(\d{2,3})\s*(?:\/\s*360|f\b|frames?\b)/i.exec(splitNode.textContent || '');
      if (m) split = parseNum(m[1]);
    }
  }

  let previewSplit = parseNum(
    hook?.previewSplit ??
      hook?.preview?.nextSplit ??
      hook?.proposedSplit ??
      document.documentElement.dataset.previewSplit,
  );
  if (previewSplit === null) {
    const framesNode = document.querySelector('#v2-frames');
    if (framesNode) {
      const m = /After:\s*frame\s+(\d{1,3})\b/i.exec(framesNode.textContent || '');
      if (m) previewSplit = parseNum(m[1]);
    }
  }
  if (previewSplit === null) {
    const pNode = document.querySelector('[data-preview-split]');
    previewSplit = parseNum(pNode?.dataset?.previewSplit);
  }
  if (previewSplit === null && sliderEl && shown(sliderEl)) {
    previewSplit = parseNum(sliderEl.value ?? sliderEl.getAttribute('aria-valuenow'));
  }

  const sliderInfo =
    sliderEl && shown(sliderEl)
      ? {
          ...centerOf(sliderEl),
          min: parseNum(sliderEl.min ?? sliderEl.getAttribute('aria-valuemin')),
          max: parseNum(sliderEl.max ?? sliderEl.getAttribute('aria-valuemax')),
          value: parseNum(sliderEl.value ?? sliderEl.getAttribute('aria-valuenow')),
        }
      : null;

  const statusNodes = Array.from(
    document.querySelectorAll(
      '#brief-status, #guide-status, #guide-warning, [role="status"], [role="alert"], .refusal-banner, .warning-banner, .guide-banner, [data-guide-state], [data-refusal]',
    ),
  ).filter(shown);
  const statusText = statusNodes
    .map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ');
  const guideState =
    hook?.guide?.status ??
    document.documentElement.dataset.guideState ??
    document.querySelector('[data-guide-state]')?.dataset?.guideState ??
    (document.querySelector('#v2-overlay .ring.recover') ? 'recovering'
      : document.querySelector('#v2-overlay .ring.guide') ? 'guiding'
      : null);

  return {
    ready: Boolean(document.documentElement.dataset.ready === 'true' || briefInput),
    split,
    previewSplit,
    guideState,
    statusText,
    spotlightVisible: Boolean(spotlightEl && shown(spotlightEl)),
    briefInput: centerOf(briefInput),
    briefValue: briefInput ? briefInput.value : null,
    previewBtn: centerOf(previewBtn),
    applyBtn: centerOf(applyBtn),
    undoBtn: centerOf(undoBtn),
    slider: sliderInfo,
    presetBtn: centerOf(presetEl),
    guideBtn: centerOf(guideBtn),
    playBtn: centerOf(playBtn),
    protectedBtn: centerOf(protectedBtn),
    takeoverBtn: centerOf(takeoverBtn),
  };
}

async function runWalkthrough({ recordDir, pace, packedFile }) {
  const startedAll = performance.now();
  const baseTmp = process.env.TMPDIR || tmpdir();
  const profileDir = mkdtempSync(join(baseTmp, 'cutroom-v2-profile-'));
  const profileTmp = join(profileDir, 'tmp');
  mkdirSync(profileTmp, { mode: 0o700 });

  if (recordDir) {
    mkdirSync(recordDir, { mode: 0o700 });
  }

  let server = null;
  let targetUrl;
  let mode = 'loopback';
  if (packedFile) {
    const info = lstatSync(packedFile);
    assert.ok(info.isFile() && info.size > 0, 'Packed HTML must be a non-empty regular file');
    targetUrl = pathToFileURL(packedFile).href;
    mode = 'packed';
  } else {
    server = await serveBrowser();
    targetUrl = server.url;
  }

  const chrome = launchChrome(profileDir, profileTmp);
  const checks = [];
  const frames = [];
  const checkTimings = {};
  let bootMs = 0;

  const paint = () =>
    chrome.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const inspect = () => chrome.evaluate(`(${pageInspect.toString()})()`);
  const linger = async (ms = 900) => {
    if (pace) await sleep(ms);
  };
  const captureFrame = async (label) => {
    if (!recordDir) return;
    await paint();
    const { data } = await chrome.call('Page.captureScreenshot', { format: 'png' });
    const index = frames.length + 1;
    const file = `${String(index).padStart(3, '0')}-${label}.png`;
    writeFileSync(join(recordDir, file), Buffer.from(data, 'base64'), { mode: 0o600 });
    frames.push({ index, file, label, elapsedMs: Math.round(performance.now() - startedAll) });
  };

  const waitUntil = async (predicate, message, timeoutMs = 6000) => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      await paint();
      const value = await predicate();
      if (value) return value;
      await sleep(25);
    }
    throw new Error(message);
  };

  const clickTarget = async (target, label) => {
    assert.ok(target && !target.disabled, `Target "${label}" is missing or disabled`);
    const { x, y } = target;
    await chrome.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await chrome.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await chrome.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await paint();
  };

  const keyTap = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await chrome.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };

  const typeBrief = async (text) => {
    const state = await inspect();
    await clickTarget(state.briefInput, 'brief-input');
    // Select all and clear via trusted key events (works identically on macOS and Linux headless Chrome).
    await keyTap('Home', 'Home', 36);
    await keyTap('End', 'End', 35, 8);
    await keyTap('Backspace', 'Backspace', 8);
    await chrome.call('Input.insertText', { text });
    await paint();
    const after = await inspect();
    assert.equal(after.briefValue, text, 'CDP brief text readback mismatch');
  };

  const recordCheck = async (id, fn) => {
    const t0 = performance.now();
    try {
      const details = await fn();
      const elapsedMs = Math.round(performance.now() - t0);
      checkTimings[id] = elapsedMs;
      checks.push({ id, passed: true, elapsedMs, details });
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      checkTimings[id] = elapsedMs;
      checks.push({ id, passed: false, elapsedMs, error: String(err?.message ?? err) });
      throw err;
    }
  };

  let fatalError = null;
  try {
    await chrome.init();
    await chrome.call('Page.navigate', { url: targetUrl });
    await waitUntil(async () => {
      const s = await inspect();
      return s.ready && s.briefInput && s.split === 180;
    }, 'Studio v2 did not become ready at initial split 180');
    bootMs = Math.round(performance.now() - startedAll);
    await captureFrame('initial');
    await linger();

    // 1. "hold Ridge 1 second longer" -> Preview -> split preview 210 (+30f) & slider bounds visible
    await recordCheck('preview-1s-longer', async () => {
      await typeBrief('hold Ridge 1 second longer');
      await clickTarget((await inspect()).previewBtn, 'Preview');
      const view = await waitUntil(async () => {
        const s = await inspect();
        return s.previewSplit === 210 && s.slider ? s : null;
      }, 'Expected preview split 210 (+30f) and visible slider bounds');
      assert.equal(view.split, 180, 'Preview must not mutate committed split');
      assert.ok(view.slider.min !== null && view.slider.min <= 180, 'Slider min bound missing or invalid');
      assert.ok(view.slider.max !== null && view.slider.max >= 210, 'Slider max bound missing or invalid');
      await captureFrame('preview-210');
      await linger();
      return { previewSplit: view.previewSplit, sliderBounds: [view.slider.min, view.slider.max] };
    });

    // 2. Preset chip / slider adjust -> Apply -> Undo restores 180
    await recordCheck('adjust-apply-undo', async () => {
      const before = await inspect();
      let adjustedTo = null;
      if (before.presetBtn && !before.presetBtn.disabled) {
        await clickTarget(before.presetBtn, 'preset-chip');
        const afterPreset = await inspect();
        adjustedTo = afterPreset.previewSplit;
      } else if (before.slider) {
        // Click 25% right of center along the slider track to adjust preview.
        const [sx, sy, sw, sh] = before.slider.rect;
        await clickTarget({ x: sx + sw * 0.6, y: sy + sh / 2, disabled: false }, 'slider-adjust');
        adjustedTo = (await inspect()).previewSplit;
      }
      assert.ok(adjustedTo !== null && adjustedTo !== 180, 'Expected adjusted preview split != 180');
      await captureFrame('adjusted-preview');
      await linger(600);

      await clickTarget((await inspect()).applyBtn, 'Apply');
      const applied = await waitUntil(async () => {
        const s = await inspect();
        return s.split === adjustedTo && s.undoBtn && !s.undoBtn.disabled ? s : null;
      }, `Expected Apply to commit split ${adjustedTo} and enable Undo`);
      await captureFrame('applied');
      await linger();

      await clickTarget(applied.undoBtn, 'Undo');
      const undone = await waitUntil(async () => {
        const s = await inspect();
        return s.split === 180 ? s : null;
      }, 'Expected Undo to restore split to 180');
      await captureFrame('undone-180');
      await linger();
      return { appliedSplit: adjustedTo, restoredSplit: undone.split };
    });

    // 3. "move the music 6 frames later" -> locked-audio refusal banner & timeline unchanged
    await recordCheck('locked-audio-refusal', async () => {
      await typeBrief('move the music 6 frames later');
      await clickTarget((await inspect()).previewBtn, 'Preview');
      const refused = await waitUntil(async () => {
        const s = await inspect();
        const mentionsAudio = /lock|audio|music|soundtrack|refus|cannot|hold|fixed/i.test(s.statusText);
        const applyBlocked = !s.applyBtn || s.applyBtn.disabled;
        return mentionsAudio && applyBlocked ? s : null;
      }, 'Expected locked-audio refusal banner with Apply disabled');
      assert.equal(refused.split, 180, 'Locked-audio refusal must leave split at 180');
      await captureFrame('audio-refused');
      await linger();
      return { statusText: refused.statusText, split: refused.split };
    });

    // 4. Guide Me (+6f) -> spotlight -> wrong click (Play) -> recovering -> protected Delete soundtrack -> refused -> "You do the rest" -> 186
    await recordCheck('guide-recover-protected-handoff', async () => {
      await clickTarget((await inspect()).guideBtn, 'Guide Me (+6f)');
      const guided = await waitUntil(async () => {
        const s = await inspect();
        return s.spotlightVisible ? s : null;
      }, 'Expected Guide Me spotlight overlay to become visible');
      assert.equal(guided.split, 180);
      await captureFrame('guide-spotlight');
      await linger();

      // Wrong click on Play -> live recovering warning banner
      await clickTarget(guided.playBtn, 'Play');
      const recovering = await waitUntil(async () => {
        const s = await inspect();
        const isRecovering =
          s.guideState === 'recovering' || /recover|wrong|not that|instead|try/i.test(s.statusText);
        return isRecovering ? s : null;
      }, 'Expected recovering warning banner after wrong Play click');
      assert.equal(recovering.split, 180, 'Wrong click must not move cut');
      await captureFrame('guide-recovering');
      await linger();

      // Protected click on Delete soundtrack -> refused & timeline unchanged
      await clickTarget(recovering.protectedBtn, 'Delete soundtrack');
      const protRefused = await waitUntil(async () => {
        const s = await inspect();
        return /protect|refus|locked|blocked/i.test(s.statusText) ? s : null;
      }, 'Expected protected control refusal after clicking Delete soundtrack');
      assert.equal(protRefused.split, 180, 'Protected control click must not move cut');
      await captureFrame('guide-protected-refused');
      await linger();

      // Click "You do the rest" -> seamless Guide -> Execute handoff completes cut to 186
      await clickTarget(protRefused.takeoverBtn, 'You do the rest');
      const completed = await waitUntil(async () => {
        const s = await inspect();
        return s.split === 186 ? s : null;
      }, 'Expected "You do the rest" handoff to complete cut to 186');
      await captureFrame('handoff-complete-186');
      await linger();
      return { finalSplit: completed.split, guideState: completed.guideState };
    });
  } catch (err) {
    fatalError = String(err?.message ?? err);
    try {
      await captureFrame('failure-state');
    } catch {
      // Ignore screenshot failure during error teardown.
    }
  } finally {
    await chrome.close();
    if (server) await server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }

  const errors = [...chrome.runtimeErrors, ...(fatalError ? [fatalError] : [])];
  const passed = checks.length === 4 && checks.every((c) => c.passed) && errors.length === 0;
  const scorecard = {
    passed,
    mode,
    url: targetUrl,
    viewport: { width: 1280, height: 800 },
    checks,
    timingsMs: {
      total: Math.round(performance.now() - startedAll),
      boot: bootMs,
      checks: checkTimings,
    },
    frames,
    errors,
  };
  if (recordDir) {
    writeFileSync(join(recordDir, 'scorecard.json'), JSON.stringify(scorecard, null, 2) + '\n', { mode: 0o600 });
  }
  return scorecard;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const scorecard = await runWalkthrough(opts);
    console.log(JSON.stringify(scorecard, null, 2));
    process.exitCode = scorecard.passed ? 0 : 1;
  } catch (err) {
    console.log(JSON.stringify({ passed: false, checks: [], timingsMs: {}, frames: [], errors: [String(err?.message ?? err)] }, null, 2));
    process.exitCode = 1;
  }
}
