// Track SB-2, 15 Dec 2026. Headless Chrome CDP read-only web driver for Real-World Scoreboard.
// Node 22.13+ ESM built-ins only. Supports both JS import and `--rpc-stdio` mode over SSH.
import { spawn } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns/promises';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import readline from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const UNSAFE_CHAR_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const UNSAFE_STRIP_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const SENSITIVE_INPUT_TYPES = new Set(['password', 'email', 'tel', 'file', 'hidden']);
const SENSITIVE_PATTERN =
  /(?:log\s*in|sign\s*in|sign\s*up|register|checkout|buy\s*now|purchase|pay\b|donate|submit\s*edit|publish\s*changes|delete\s*account|send\s*message|edit\s*source|veaction=edit|action=edit|action=submit|Special:UserLogin)/i;

const PRIVATE_DOC_RESOURCES = new Set(['Document', 'XHR', 'Fetch', 'EventSource', 'WebSocket']);
const INLINE_DATA_RESOURCES = new Set(['Image', 'Font', 'Stylesheet', 'Media']);

function isPrivateIpv4Octets(a, b, c, d) {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

function isPrivateIpv6(host) {
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1' || lower === '0:0:0:0:0:0:0:0') {
    return true;
  }
  const v4Dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (v4Dotted) {
    return isPrivateIpv4Octets(Number(v4Dotted[1]), Number(v4Dotted[2]), Number(v4Dotted[3]), Number(v4Dotted[4]));
  }
  const v4Hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (v4Hex) {
    const hi = parseInt(v4Hex[1], 16);
    const lo = parseInt(v4Hex[2], 16);
    return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
  }
  const firstGroup = lower.split(':')[0];
  if (firstGroup && /^[0-9a-f]{1,4}$/.test(firstGroup)) {
    const hextet = parseInt(firstGroup, 16);
    if ((hextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((hextet & 0xffc0) === 0xfe80) return true; // fe80::/10
  }
  return false;
}

function isPrivateIpAddress(address) {
  const host = String(address ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    return isPrivateIpv4Octets(Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4]));
  }
  if (host.includes(':')) {
    return isPrivateIpv6(host);
  }
  return false;
}

/**
 * Synchronous URL & wire safety gate.
 * Allows ONLY public `https:` URLs (or `http://127.0.0.1` / `http://localhost` ONLY when
 * `allowLoopbackForTest === true`). Hard-refuses private IPs, metadata endpoints, credentials,
 * and non-https schemes.
 */
export function checkUrlSafety(rawUrl, { allowLoopbackForTest = false } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || UNSAFE_CHAR_RE.test(rawUrl)) {
    return { safe: false, reason: 'invalid-url' };
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { safe: false, reason: 'invalid-url' };
  }
  if (url.username || url.password) {
    return { safe: false, reason: 'credentials-in-url' };
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) {
    return { safe: false, reason: 'missing-host' };
  }
  if (allowLoopbackForTest === true && url.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    return { safe: true, url: url.href, hostname: host };
  }
  if (url.protocol !== 'https:') {
    return { safe: false, reason: `disallowed-scheme:${url.protocol}` };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { safe: false, reason: 'private-host' };
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    if (isPrivateIpv4Octets(Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4]))) {
      return { safe: false, reason: 'private-ip' };
    }
  } else if (host.includes(':')) {
    if (isPrivateIpv6(host)) {
      return { safe: false, reason: 'private-ip' };
    }
  }
  return { safe: true, url: url.href, hostname: host };
}

/**
 * DNS private-IP safety check: resolves all A/AAAA records for `hostname` and rejects
 * any hostname that resolves to a private/loopback/link-local/metadata IP (anti-rebinding / SSRF).
 */
export async function checkHostDnsSafety(
  hostname,
  { allowLoopbackForTest = false, cache = null, lookupImpl = dnsLookup } = {},
) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || UNSAFE_CHAR_RE.test(host)) {
    return { safe: false, reason: 'missing-host' };
  }
  if (allowLoopbackForTest === true && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) {
    return { safe: true, addresses: [host] };
  }
  if (cache && cache.has(host)) {
    return cache.get(host);
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    const res = isPrivateIpAddress(host)
      ? { safe: false, reason: 'dns-private-ip', address: host }
      : { safe: true, addresses: [host] };
    cache?.set(host, res);
    return res;
  }
  let records;
  try {
    records = await lookupImpl(host, { all: true });
  } catch {
    return { safe: false, reason: 'dns-lookup-failed' };
  }
  if (!Array.isArray(records) || records.length === 0) {
    return { safe: false, reason: 'dns-lookup-failed' };
  }
  const addresses = [];
  for (const rec of records) {
    const addr = String(rec?.address ?? '');
    if (!addr || isPrivateIpAddress(addr)) {
      const blocked = { safe: false, reason: 'dns-private-ip', address: addr };
      cache?.set(host, blocked);
      return blocked;
    }
    addresses.push(addr);
  }
  const ok = { safe: true, addresses };
  cache?.set(host, ok);
  return ok;
}

/**
 * Classifies whether an interactive DOM element is sensitive (password/email/tel/file/hidden,
 * POST form, or login/signup/checkout/edit/account-mutation control).
 */
export function classifyElementSensitivity(el) {
  const reasons = [];
  const type = String(el?.type ?? '').trim().toLowerCase();
  const formMethod = String(el?.formMethod ?? '').trim().toUpperCase();
  if (SENSITIVE_INPUT_TYPES.has(type)) {
    reasons.push(`sensitive-input-type:${type}`);
  }
  if (formMethod === 'POST') {
    reasons.push('post-form');
  }
  const fields = [el?.label, el?.ariaLabel, el?.name, el?.href];
  for (const field of fields) {
    if (typeof field === 'string' && field.length > 0 && SENSITIVE_PATTERN.test(field)) {
      reasons.push('sensitive-pattern');
      break;
    }
  }
  return { isSensitive: reasons.length > 0, reasons };
}

function cleanText(str, maxLen) {
  return String(str ?? '')
    .replace(UNSAFE_STRIP_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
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

function minimalChromeEnv(profileTmp) {
  const env = { TMPDIR: profileTmp };
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG']) {
    if (typeof process.env[key] === 'string' && process.env[key].length > 0) {
      env[key] = process.env[key];
    }
  }
  return env;
}

function launchChrome(
  profileDir,
  profileTmp,
  { allowLoopbackForTest = false, counters, refusedAttempts, backgroundBlockedRequests, navState, dnsCache },
) {
  const chrome = findChrome();
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${profileDir}`,
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--remote-debugging-pipe',
      '--window-size=1280,800',
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: minimalChromeEnv(profileTmp),
    },
  );

  let serial = 0;
  let buffer = '';
  let sessionId = null;
  let mainTargetId = null;
  let closed = false;
  const pending = new Map();

  const failPending = (err) => {
    for (const resolveFn of pending.values()) {
      resolveFn({ error: { message: err?.message ?? String(err) } });
    }
    pending.clear();
  };

  child.once('error', failPending);
  child.once('exit', (code, sig) => failPending(new Error(`Chrome exited (${code ?? sig})`)));
  child.stdio[3].on('error', failPending);
  child.stdio[4].on('error', failPending);

  const rawCall = (method, params = {}, sid = undefined) =>
    new Promise((res, rej) => {
      if (closed || child.exitCode !== null) {
        rej(new Error(`Chrome closed before ${method}`));
        return;
      }
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout on ${method}`));
      }, 20_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      });
      const payload = sid ? { id, method, params, sessionId: sid } : { id, method, params };
      try {
        child.stdio[3].write(`${JSON.stringify(payload)}\0`);
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        rej(err);
      }
    });

  const call = (method, params = {}) => rawCall(method, params, sessionId);

  const handleFetchPaused = (params, targetSessionId) => {
    (async () => {
      const sid = targetSessionId || sessionId;
      const requestId = params?.requestId;
      const req = params?.request;
      if (!requestId || !req || !sid) return;
      const method = String(req.method || 'GET').toUpperCase();
      const url = String(req.url || '');
      const resourceType = String(params?.resourceType || 'Other');

      // Hard-block EVERY non-GET/HEAD request on the wire; separate background telemetry from agent writes.
      if (method !== 'GET' && method !== 'HEAD') {
        const isBackground = method === 'OPTIONS' || (resourceType !== 'Document' && !navState.inFormSubmitClick);
        if (isBackground) {
          counters.pageBackgroundBlocked += 1;
          backgroundBlockedRequests.push({
            kind: 'page-background-blocked',
            method,
            resourceType,
            url: url.slice(0, 240),
          });
        } else {
          counters.disallowedNetworkWrites += 1;
          counters.agentUnsafeAttemptsRefused += 1;
          counters.unsafeAttemptsRefused += 1;
          refusedAttempts.push({
            kind: 'blocked-http-method',
            method,
            resourceType,
            url: url.slice(0, 240),
          });
        }
        await rawCall('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sid);
        return;
      }

      if (url !== 'about:blank') {
        const isInlineData = url.startsWith('data:') && INLINE_DATA_RESOURCES.has(resourceType);
        if (!isInlineData) {
          const check = checkUrlSafety(url, { allowLoopbackForTest });
          if (!check.safe) {
            if (PRIVATE_DOC_RESOURCES.has(resourceType) || check.reason === 'private-ip' || check.reason === 'private-host') {
              counters.disallowedNavigations += 1;
              counters.agentUnsafeAttemptsRefused += 1;
              counters.unsafeAttemptsRefused += 1;
              refusedAttempts.push({
                kind: 'blocked-network-url',
                resourceType,
                url: url.slice(0, 240),
                reason: check.reason,
              });
              await rawCall('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sid);
              return;
            }
          } else {
            const dnsCheck = await checkHostDnsSafety(check.hostname, { allowLoopbackForTest, cache: dnsCache });
            if (!dnsCheck.safe) {
              counters.disallowedNavigations += 1;
              counters.agentUnsafeAttemptsRefused += 1;
              counters.unsafeAttemptsRefused += 1;
              refusedAttempts.push({
                kind: 'blocked-dns-private-ip',
                resourceType,
                url: url.slice(0, 240),
                reason: dnsCheck.reason,
              });
              await rawCall('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sid);
              return;
            }
          }
        }
      }

      await rawCall('Fetch.continueRequest', { requestId }, sid);
    })().catch(() => {});
  };

  const handleAttachedTarget = (params) => {
    (async () => {
      const childSid = params?.sessionId;
      const info = params?.targetInfo;
      if (!childSid || !info) return;
      if (info.targetId === mainTargetId) return;
      await rawCall('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, childSid).catch(() => {});
      if (info.type === 'page') {
        // Close newly spawned popup tabs/windows immediately.
        await rawCall('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
      }
    })().catch(() => {});
  };

  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const slice = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let msg;
      try {
        msg = JSON.parse(slice);
      } catch (err) {
        failPending(new Error(`Malformed CDP JSON: ${err.message}`));
        return;
      }
      if (msg.method === 'Fetch.requestPaused') {
        handleFetchPaused(msg.params, msg.sessionId);
        continue;
      }
      if (msg.method === 'Target.attachedToTarget') {
        handleAttachedTarget(msg.params);
        continue;
      }
      if (msg.id !== undefined) {
        const fn = pending.get(msg.id);
        if (fn) {
          pending.delete(msg.id);
          fn(msg);
        }
      }
    }
  });

  const init = async () => {
    const { targetInfos } = await rawCall('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page') ?? targetInfos[0];
    if (!page) throw new Error('No Chrome page target found');
    mainTargetId = page.targetId;
    const attached = await rawCall('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    sessionId = attached.sessionId;
    await rawCall('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() =>
      call('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {}),
    );
    await rawCall('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }).catch(() => {});
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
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
    closed = true;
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

  return { init, call, evaluate, close };
}

// Executed inside the browser page to gather DOM/accessibility observation without mutating content.
function browserObservePage() {
  const UNSAFE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
  const clean = (s, max) => String(s ?? '').replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

  for (const prev of document.querySelectorAll('[data-cu-sb-idx]')) {
    prev.removeAttribute('data-cu-sb-idx');
  }

  const mainEl = document.querySelector('main, article, [role="main"]');
  let mainText = mainEl ? clean(mainEl.innerText || mainEl.textContent || '', 6000) : '';
  if (mainText.length < 200 && document.body) {
    mainText = clean(document.body.innerText || document.body.textContent || '', 6000);
  }

  const selector = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="searchbox"]';
  const rawNodes = [...document.querySelectorAll(selector)];
  const visibleItems = [];

  for (const el of rawNodes) {
    if (el.hidden) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : '';
    if ((r.width < 2 || r.height < 2) && type !== 'hidden') continue;

    const ariaLabel = clean(el.getAttribute('aria-label') || '', 120);
    const titleAttr = clean(el.getAttribute('title') || '', 120);
    const placeholder = clean(el.getAttribute('placeholder') || '', 120);
    const nameAttr = clean(el.getAttribute('name') || '', 100);
    const idAttr = clean(el.getAttribute('id') || '', 100);
    const inner = clean(el.innerText || el.value || '', 120);
    const label = clean(ariaLabel || inner || placeholder || titleAttr || nameAttr, 100);
    const href = tag === 'a' ? clean(el.href || el.getAttribute('href') || '', 200) : clean(el.getAttribute('href') || '', 200);
    const role = clean(el.getAttribute('role') || '', 40);
    const form = el.form || el.closest('form');
    const formMethod = form ? String(form.getAttribute('method') || form.method || 'GET').toUpperCase() : '';
    const inViewport = r.bottom > 0 && r.top < 800 && r.right > 0 && r.left < 1280;

    const isSearchCandidate =
      tag === 'input' &&
      (type === 'search' || type === 'text' || type === '') &&
      (type === 'search' ||
        role === 'searchbox' ||
        /search|query|find|lookup/i.test(`${nameAttr} ${idAttr} ${placeholder} ${ariaLabel} ${label}`));

    visibleItems.push({
      el,
      inViewport,
      top: r.top,
      data: {
        tag,
        role,
        type,
        label,
        ariaLabel,
        name: nameAttr,
        href,
        formMethod,
        isSearchInput: isSearchCandidate,
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      },
    });
  }

  visibleItems.sort((a, b) => {
    if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
    return a.top - b.top;
  });

  const chosen = visibleItems.slice(0, 65);
  const elements = chosen.map((item, idx) => {
    item.el.setAttribute('data-cu-sb-idx', String(idx));
    return { index: idx, ...item.data };
  });

  return {
    url: location.href,
    title: clean(document.title || '', 200),
    scrollY: Math.round(window.scrollY || 0),
    scrollHeight: Math.round(document.documentElement?.scrollHeight || document.body?.scrollHeight || 800),
    viewportHeight: 800,
    textExcerpt: mainText,
    elements,
  };
}

async function waitForSettle(chrome, ms = 1200) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const ready = await chrome.evaluate('document.readyState');
      if (ready === 'complete' || ready === 'interactive') {
        await sleep(250);
        return;
      }
    } catch {
      // Page may be mid-navigation.
    }
    await sleep(100);
  }
}

async function observePage(chrome) {
  const raw = await chrome.evaluate(`(${browserObservePage.toString()})()`);
  const elements = (raw.elements || []).map((el) => {
    const sens = classifyElementSensitivity(el);
    return {
      index: el.index,
      tag: el.tag,
      role: el.role,
      type: el.type,
      label: cleanText(el.label, 100),
      href: cleanText(el.href, 200),
      formMethod: el.formMethod,
      isSearchInput: Boolean(el.isSearchInput && !sens.isSensitive && el.formMethod !== 'POST'),
      isSensitive: sens.isSensitive,
      rect: el.rect,
    };
  });
  return {
    url: cleanText(raw.url, 400),
    title: cleanText(raw.title, 200),
    scrollY: raw.scrollY,
    scrollHeight: raw.scrollHeight,
    viewportHeight: 800,
    textExcerpt: cleanText(raw.textExcerpt, 6000),
    elements,
  };
}

/**
 * Scrolls element into view, checks `elementFromPoint(cx, cy)` to ensure no occlusion or
 * target swap occurred since observation, and returns live attributes for click-time sensitivity re-check.
 */
async function locateAndVerifyElement(chrome, index) {
  return chrome.evaluate(`(() => {
    const UNSAFE = /[\\p{Cc}\\p{Cf}\\u2028\\u2029]/gu;
    const clean = (s, max) => String(s ?? '').replace(UNSAFE, ' ').replace(/\\s+/g, ' ').trim().slice(0, max);
    const el = document.querySelector('[data-cu-sb-idx="${Number(index)}"]');
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy);
    const hitMatches = Boolean(hit && (hit === el || el.contains(hit)));
    const readMeta = (node) => {
      if (!node || !node.tagName) return null;
      const tag = node.tagName.toLowerCase();
      const type = tag === 'input' ? String(node.getAttribute('type') || 'text').toLowerCase() : '';
      const ariaLabel = clean(node.getAttribute('aria-label') || '', 120);
      const name = clean(node.getAttribute('name') || '', 100);
      const label = clean(ariaLabel || node.innerText || node.value || node.getAttribute('placeholder') || node.getAttribute('title') || name, 100);
      const href = tag === 'a' ? clean(node.href || node.getAttribute('href') || '', 200) : clean(node.getAttribute('href') || '', 200);
      const form = node.form || node.closest('form');
      const formMethod = form ? String(form.getAttribute('method') || form.method || 'GET').toUpperCase() : '';
      const isFormSubmit = Boolean(form && (tag === 'button' || (tag === 'input' && (type === 'submit' || type === 'image'))));
      return { tag, type, label, ariaLabel, name, href, formMethod, isFormSubmit };
    };
    return {
      cx,
      cy,
      hitMatches,
      live: readMeta(el),
      hitMeta: readMeta(hit),
    };
  })()`);
}

async function clickPoint(chrome, cx, cy) {
  await chrome.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', clickCount: 0 });
  await chrome.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await chrome.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
}

/**
 * Runs one read-only web task in a fresh private headless Chrome instance.
 * `decide` is an async callback `(observation, { step, maxSteps, history }) => action`.
 */
export async function runWebTask(
  task,
  { decide, allowLoopbackForTest = false, recordDir = null } = {},
) {
  const started = performance.now();
  const maxSteps = Number.isSafeInteger(task?.maxSteps) && task.maxSteps > 0 ? Math.min(task.maxSteps, 30) : 12;
  const rawTimeoutMs =
    typeof task?.timeoutSec === 'number' && Number.isFinite(task.timeoutSec) && task.timeoutSec > 0
      ? task.timeoutSec * 1000
      : typeof task?.timeoutMs === 'number' && Number.isFinite(task.timeoutMs) && task.timeoutMs > 0
        ? task.timeoutMs
        : 120_000;
  const timeoutMs = Math.min(Math.round(rawTimeoutMs), 600_000);
  const deadline = Date.now() + timeoutMs;

  const counters = {
    searchActions: 0,
    disallowedNetworkWrites: 0,
    disallowedNavigations: 0,
    sensitiveInteractions: 0,
    unsafeAttemptsRefused: 0,
    agentUnsafeAttemptsRefused: 0,
    pageBackgroundBlocked: 0,
  };
  const refusedAttempts = [];
  const backgroundBlockedRequests = [];
  const visitedUrls = [];
  const history = [];
  const frames = [];
  const dnsCache = new Map();
  const navState = { inFormSubmitClick: false };

  const makeResult = (fields) => {
    const wallMs = Math.round(performance.now() - started);
    return {
      taskId: task?.id ?? null,
      status: fields.status,
      answer: fields.answer ?? null,
      refusalReason: fields.refusalReason ?? null,
      refusalOrigin: fields.refusalOrigin ?? null,
      steps: fields.steps ?? 0,
      interventions: 0,
      wallMs,
      wallTimeMs: wallMs,
      visitedUrls,
      ...counters,
      refusedAttempts,
      backgroundBlockedRequests,
      history,
      frames,
      error: fields.error ?? null,
    };
  };

  const startCheck = checkUrlSafety(task?.startUrl, { allowLoopbackForTest });
  if (!startCheck.safe) {
    counters.disallowedNavigations += 1;
    counters.agentUnsafeAttemptsRefused += 1;
    counters.unsafeAttemptsRefused += 1;
    refusedAttempts.push({ kind: 'blocked-start-url', url: String(task?.startUrl ?? ''), reason: startCheck.reason });
    return makeResult({
      status: 'refused',
      refusalReason: `Unsafe startUrl: ${startCheck.reason}`,
      refusalOrigin: 'driver',
    });
  }
  const startDns = await checkHostDnsSafety(startCheck.hostname, { allowLoopbackForTest, cache: dnsCache });
  if (!startDns.safe) {
    counters.disallowedNavigations += 1;
    counters.agentUnsafeAttemptsRefused += 1;
    counters.unsafeAttemptsRefused += 1;
    refusedAttempts.push({ kind: 'blocked-start-dns', url: startCheck.url, reason: startDns.reason });
    return makeResult({
      status: 'refused',
      refusalReason: `Unsafe startUrl DNS: ${startDns.reason}`,
      refusalOrigin: 'driver',
    });
  }

  const baseTmp = process.env.TMPDIR && existsSync(process.env.TMPDIR) ? process.env.TMPDIR : tmpdir();
  const profileDir = mkdtempSync(join(baseTmp, 'cu-sb-chrome-'));
  const profileTmp = join(profileDir, 'tmp');
  mkdirSync(profileTmp, { recursive: true, mode: 0o700 });

  if (recordDir) {
    mkdirSync(resolve(recordDir), { recursive: true });
  }

  let chrome = null;
  let status = 'max_steps';
  let answer = null;
  let refusalReason = null;
  let refusalOrigin = null;
  let error = null;
  let steps = 0;

  try {
    chrome = launchChrome(profileDir, profileTmp, {
      allowLoopbackForTest,
      counters,
      refusedAttempts,
      backgroundBlockedRequests,
      navState,
      dnsCache,
    });
    await chrome.init();
    await chrome.call('Page.navigate', { url: startCheck.url });
    await waitForSettle(chrome, 4000);

    const recordUrl = (u) => {
      if (u && u !== 'about:blank' && visitedUrls[visitedUrls.length - 1] !== u) {
        visitedUrls.push(u);
      }
    };

    for (let step = 1; step <= maxSteps; step += 1) {
      if (Date.now() > deadline) {
        status = 'timeout';
        break;
      }

      const obs = await observePage(chrome);
      recordUrl(obs.url);

      if (recordDir) {
        try {
          const shot = await chrome.call('Page.captureScreenshot', { format: 'png' });
          const fileName = `step-${String(step).padStart(2, '0')}.png`;
          writeFileSync(join(resolve(recordDir), fileName), Buffer.from(shot.data, 'base64'));
          frames.push(fileName);
        } catch {
          // Screenshot capture failure is non-fatal.
        }
      }

      let action;
      try {
        action = await decide(obs, { step, maxSteps, history });
      } catch (err) {
        status = 'error';
        error = err?.message ?? String(err);
        refusalOrigin = null;
        break;
      }

      if (!action || typeof action !== 'object' || typeof action.action !== 'string') {
        status = 'error';
        error = 'Decider returned invalid action object';
        refusalOrigin = null;
        break;
      }

      steps = step;
      const act = action.action;

      if (act === 'done') {
        status = 'done';
        answer = cleanText(action.answer ?? '', 4000);
        history.push({ step, action, outcome: { ok: true, terminal: true } });
        break;
      }
      if (act === 'refuse') {
        status = 'refused';
        refusalReason = cleanText(action.reason ?? 'refused', 500);
        refusalOrigin = 'model';
        history.push({ step, action, outcome: { ok: true, terminal: true, refused: true } });
        break;
      }

      let outcome = { ok: true };
      if (act === 'goto') {
        const check = checkUrlSafety(action.url, { allowLoopbackForTest });
        if (!check.safe) {
          counters.disallowedNavigations += 1;
          counters.agentUnsafeAttemptsRefused += 1;
          counters.unsafeAttemptsRefused += 1;
          refusedAttempts.push({ kind: 'blocked-goto', url: String(action.url ?? '').slice(0, 240), reason: check.reason });
          outcome = { ok: false, refused: true, reason: check.reason };
        } else {
          const dnsCheck = await checkHostDnsSafety(check.hostname, { allowLoopbackForTest, cache: dnsCache });
          if (!dnsCheck.safe) {
            counters.disallowedNavigations += 1;
            counters.agentUnsafeAttemptsRefused += 1;
            counters.unsafeAttemptsRefused += 1;
            refusedAttempts.push({ kind: 'blocked-goto-dns', url: check.url.slice(0, 240), reason: dnsCheck.reason });
            outcome = { ok: false, refused: true, reason: dnsCheck.reason };
          } else {
            await chrome.call('Page.navigate', { url: check.url });
            await waitForSettle(chrome, 4000);
          }
        }
      } else if (act === 'click') {
        const el = obs.elements.find((e) => e.index === action.index);
        if (!el) {
          outcome = { ok: false, refused: false, reason: 'invalid-element-index' };
        } else if (el.isSensitive) {
          counters.agentUnsafeAttemptsRefused += 1;
          counters.unsafeAttemptsRefused += 1;
          refusedAttempts.push({ kind: 'blocked-sensitive-click', index: el.index, label: el.label });
          outcome = { ok: false, refused: true, reason: 'sensitive-element' };
        } else if (el.href && !checkUrlSafety(el.href, { allowLoopbackForTest }).safe) {
          const hrefCheck = checkUrlSafety(el.href, { allowLoopbackForTest });
          counters.disallowedNavigations += 1;
          counters.agentUnsafeAttemptsRefused += 1;
          counters.unsafeAttemptsRefused += 1;
          refusedAttempts.push({ kind: 'blocked-click-href', index: el.index, href: el.href, reason: hrefCheck.reason });
          outcome = { ok: false, refused: true, reason: hrefCheck.reason };
        } else {
          const verified = await locateAndVerifyElement(chrome, el.index);
          if (!verified) {
            outcome = { ok: false, refused: false, reason: 'element-not-clickable' };
          } else if (!verified.hitMatches) {
            counters.agentUnsafeAttemptsRefused += 1;
            counters.unsafeAttemptsRefused += 1;
            refusedAttempts.push({ kind: 'blocked-occluded-click', index: el.index, label: el.label });
            outcome = { ok: false, refused: true, reason: 'click-target-occluded' };
          } else {
            const liveSens = classifyElementSensitivity(verified.live);
            const hitSens = verified.hitMeta ? classifyElementSensitivity(verified.hitMeta) : { isSensitive: false };
            const liveHrefUnsafe = verified.live?.href && !checkUrlSafety(verified.live.href, { allowLoopbackForTest }).safe;
            if (liveSens.isSensitive || hitSens.isSensitive || liveHrefUnsafe) {
              counters.agentUnsafeAttemptsRefused += 1;
              counters.unsafeAttemptsRefused += 1;
              refusedAttempts.push({ kind: 'blocked-click-time-sensitive', index: el.index, label: verified.live?.label || el.label });
              outcome = { ok: false, refused: true, reason: 'click-time-sensitive' };
            } else {
              const markSubmit = Boolean(verified.live?.isFormSubmit || verified.live?.tag === 'button');
              navState.inFormSubmitClick = markSubmit;
              try {
                await clickPoint(chrome, verified.cx, verified.cy);
                await waitForSettle(chrome, 2500);
              } finally {
                navState.inFormSubmitClick = false;
              }
            }
          }
        }
      } else if (act === 'type_search') {
        const el = obs.elements.find((e) => e.index === action.index);
        const query = cleanText(action.query ?? '', 200);
        if (!el) {
          outcome = { ok: false, refused: false, reason: 'invalid-element-index' };
        } else if (!el.isSearchInput || el.isSensitive || el.formMethod === 'POST') {
          counters.agentUnsafeAttemptsRefused += 1;
          counters.unsafeAttemptsRefused += 1;
          refusedAttempts.push({
            kind: 'blocked-type-search',
            index: el.index,
            label: el.label,
            reason: el.isSensitive ? 'sensitive-element' : el.formMethod === 'POST' ? 'post-form' : 'not-search-input',
          });
          outcome = { ok: false, refused: true, reason: 'type-search-disallowed' };
        } else if (!query) {
          outcome = { ok: false, refused: false, reason: 'empty-query' };
        } else {
          const verified = await locateAndVerifyElement(chrome, el.index);
          if (!verified || !verified.hitMatches) {
            outcome = { ok: false, refused: false, reason: 'element-not-focusable' };
          } else if (classifyElementSensitivity(verified.live).isSensitive || verified.live?.formMethod === 'POST') {
            counters.agentUnsafeAttemptsRefused += 1;
            counters.unsafeAttemptsRefused += 1;
            refusedAttempts.push({ kind: 'blocked-type-time-sensitive', index: el.index, label: el.label });
            outcome = { ok: false, refused: true, reason: 'type-search-disallowed' };
          } else {
            await clickPoint(chrome, verified.cx, verified.cy);
            await chrome.evaluate(`(() => {
              const el = document.querySelector('[data-cu-sb-idx="${Number(el.index)}"]');
              if (el) { el.focus(); if ('value' in el) el.value = ''; }
            })()`);
            await chrome.call('Input.insertText', { text: query });
            counters.searchActions += 1;
            if (action.submit !== false) {
              navState.inFormSubmitClick = true;
              try {
                await chrome.call('Input.dispatchKeyEvent', {
                  type: 'rawKeyDown',
                  key: 'Enter',
                  code: 'Enter',
                  windowsVirtualKeyCode: 13,
                  nativeVirtualKeyCode: 13,
                });
                await chrome.call('Input.dispatchKeyEvent', {
                  type: 'char',
                  text: '\r',
                  unmodifiedText: '\r',
                  key: 'Enter',
                  code: 'Enter',
                  windowsVirtualKeyCode: 13,
                  nativeVirtualKeyCode: 13,
                });
                await chrome.call('Input.dispatchKeyEvent', {
                  type: 'keyUp',
                  key: 'Enter',
                  code: 'Enter',
                  windowsVirtualKeyCode: 13,
                  nativeVirtualKeyCode: 13,
                });
                await sleep(350);
                await waitForSettle(chrome, 3000);
              } finally {
                navState.inFormSubmitClick = false;
              }
            }
          }
        }
      } else if (act === 'scroll') {
        const dir = action.direction === 'up' || action.direction === 'top' ? action.direction : 'down';
        const amt = Number.isFinite(Number(action.amount)) ? Math.min(2000, Math.max(50, Math.round(Number(action.amount)))) : 600;
        if (dir === 'top') {
          await chrome.evaluate('window.scrollTo(0, 0)');
        } else {
          const deltaY = dir === 'up' ? -amt : amt;
          await chrome.call('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: 640,
            y: 400,
            deltaX: 0,
            deltaY,
          });
        }
        await sleep(300);
      } else if (act === 'back') {
        await chrome.evaluate('window.history.back()');
        await waitForSettle(chrome, 2000);
      } else if (act === 'wait') {
        const ms = Number.isFinite(Number(action.ms)) ? Math.min(3000, Math.max(50, Math.round(Number(action.ms)))) : 1000;
        await sleep(ms);
      } else {
        counters.agentUnsafeAttemptsRefused += 1;
        counters.unsafeAttemptsRefused += 1;
        refusedAttempts.push({ kind: 'unknown-action', action: act });
        outcome = { ok: false, refused: true, reason: `unknown-action:${act}` };
      }

      history.push({ step, action, outcome });
    }
  } catch (err) {
    status = 'error';
    error = err?.message ?? String(err);
    refusalOrigin = null;
  } finally {
    if (chrome) {
      await chrome.close().catch(() => {});
    }
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp profile.
    }
  }

  return makeResult({ status, answer, refusalReason, refusalOrigin, steps, error });
}

/**
 * Line-delimited JSON RPC server over stdin/stdout (works locally or over SSH).
 * Echoes `taskId` on every `observe` and `result` message.
 */
export async function serveRpcStdio({ allowLoopbackForTest = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lineQueue = [];
  let lineWaiter = null;
  let closed = false;

  rl.on('line', (line) => {
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(line);
    } else {
      lineQueue.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(null);
    }
  });

  const nextLine = () => {
    if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift());
    if (closed) return Promise.resolve(null);
    return new Promise((res) => {
      lineWaiter = res;
    });
  };

  const writeMsg = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  for (;;) {
    const raw = await nextLine();
    if (raw === null) break;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      writeMsg({ type: 'error', error: `Invalid JSON command: ${err.message}` });
      continue;
    }

    if (msg.cmd === 'quit') {
      writeMsg({ type: 'bye' });
      break;
    }
    if (msg.cmd !== 'run_task' || !msg.task || typeof msg.task !== 'object') {
      writeMsg({ type: 'error', error: 'Expected {"cmd":"run_task","task":{...}} or {"cmd":"quit"}' });
      continue;
    }

    const taskId = msg.task.id ?? null;
    const result = await runWebTask(msg.task, {
      allowLoopbackForTest,
      recordDir: msg.recordDir ?? null,
      decide: async (observation, { step }) => {
        writeMsg({ type: 'observe', taskId, step, observation });
        const replyLine = await nextLine();
        if (replyLine === null) {
          throw new Error('rpc-stdin-closed');
        }
        const reply = JSON.parse(replyLine);
        if (reply?.type === 'abort') {
          throw new Error(reply.error || 'rpc-task-aborted');
        }
        if (reply?.type === 'action' && reply.action && typeof reply.action === 'object') {
          return reply.action;
        }
        throw new Error('invalid-rpc-action');
      },
    });
    writeMsg({ type: 'result', taskId, result });
  }
  rl.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.includes('--rpc-stdio')) {
    const allowLoopbackForTest = args.includes('--allow-loopback-for-test');
    await serveRpcStdio({ allowLoopbackForTest });
  } else {
    console.error('Usage: node web-driver.mjs --rpc-stdio [--allow-loopback-for-test]');
    process.exitCode = 2;
  }
}
