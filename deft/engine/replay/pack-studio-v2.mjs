// Track I, 14 Dec 2026. Pack Cutroom Studio v2 into one standalone zero-dependency offline HTML file.
// Usage: node replay/pack-studio-v2.mjs fresh.html (fails if the output exists).
// Conservative, fixture-scoped bundler supporting single/multi-line named imports from './sibling.mjs',
// `export function|async function|function*|class|const NAME`, and `export { a, b as c }`.
// Rejects dynamic import, import.meta, network APIs, cycles, external links, and HTML comment hazards.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BROWSER = join(dirname(fileURLToPath(import.meta.url)), '..', 'browser');
const LIMIT = 2 << 20;
const IDENT = '[A-Za-z_$][\\w$]*';
const SAFE_FILE = /^[a-z0-9-]+\.(?:mjs|css|html)$/;
const REQUIRED_MODULES = ['guide.mjs', 'multi-intent.mjs', 'studio-v2.mjs'];
const IMPORT_STMT = new RegExp(
  `^import\\s*\\{([\\s\\S]*?)\\}\\s*from\\s*(['"])(\\./[a-z0-9-]+\\.mjs)\\2\\s*;?\\s*$`,
);
const EXPORT_DECL = new RegExp(`^export\\s+(?:(?:async\\s+)?function\\s*\\*?\\s*|class\\s+|const\\s+)(${IDENT})\\b`);
const EXPORT_LIST = /^export\s*\{([^}]+)\}\s*;?\s*$/;
const FORBIDDEN = [
  /\bimport\b\s*(?:\/\*[\s\S]*?\*\/\s*)*\(/,
  /\bimport\s*\.\s*meta\b/,
  /\bfetch\s*\(/,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
  /\bBlob\b/,
  /createObjectURL/,
  /XMLHttpRequest/,
  /WebSocket/,
  /EventSource/,
  /sendBeacon/,
  /<!--/,
  /__cutroomV2/,
];

function fail(message) {
  throw new Error(message);
}

function readLocal(name) {
  if (!SAFE_FILE.test(name)) fail(`Unsupported local browser file name: ${name}`);
  const fullPath = join(BROWSER, name);
  let fd;
  try {
    fd = openSync(fullPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch {
    fail(`Missing or non-regular browser/${name}`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > LIMIT) {
      fail(`browser/${name} is not a bounded regular file`);
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function parseBindings(raw, moduleName) {
  const parts = raw
    .split(',')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!parts.length) fail(`${moduleName}: empty binding list`);
  return parts.map((part) => {
    const match = new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`).exec(part);
    if (!match) fail(`${moduleName}: bad binding ${part}`);
    return { left: match[1], right: match[2] ?? match[1] };
  });
}

function parseModule(name) {
  const source = readLocal(name).replace(/\r\n?/g, '\n');
  for (const pattern of FORBIDDEN) {
    if (pattern.test(source)) fail(`${name}: unsupported syntax ${pattern}`);
  }

  const lines = source.split('\n');
  const imports = [];
  const exported = new Map(); // exportedName -> localName
  const body = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^import\b/.test(line)) {
      let stmt = line;
      while (!/\bfrom\s*['"][^'"]+['"]\s*;?\s*$/.test(stmt) && i + 1 < lines.length) {
        i++;
        stmt += '\n' + lines[i];
        body.push('');
      }
      const match = IMPORT_STMT.exec(stmt.trim());
      if (!match) fail(`${name}: unsupported import: ${stmt.trim()}`);
      const bindings = parseBindings(match[1], name).map(({ left, right }) => ({
        imported: left,
        local: right,
      }));
      imports.push({ from: match[3].slice(2), bindings });
      body.push('');
    } else if (/^\s*export\b/.test(line)) {
      const listMatch = EXPORT_LIST.exec(line.trim());
      if (listMatch) {
        for (const { left, right } of parseBindings(listMatch[1], name)) {
          if (exported.has(right)) fail(`${name}: duplicate export ${right}`);
          exported.set(right, left);
        }
        body.push('');
        continue;
      }
      const declMatch = EXPORT_DECL.exec(line);
      if (!declMatch) fail(`${name}: unsupported export: ${line.trim()}`);
      if (exported.has(declMatch[1])) fail(`${name}: duplicate export ${declMatch[1]}`);
      exported.set(declMatch[1], declMatch[1]);
      body.push(line.replace(/^export\s+/, ''));
    } else {
      if (/^\s+import\s*\{/.test(line)) fail(`${name}: indented import is unsupported`);
      body.push(line);
    }
  }

  return { name, imports, exported, body: body.join('\n') };
}

function collectModules(entries) {
  const modules = new Map();
  const order = [];
  const active = new Set();

  const visit = (name) => {
    if (active.has(name)) fail(`Import cycle through ${name}`);
    if (modules.has(name)) return;
    active.add(name);
    const mod = parseModule(name);
    modules.set(name, mod);
    for (const { from } of mod.imports) visit(from);
    active.delete(name);
    order.push(mod);
  };

  for (const entry of entries) visit(entry);

  for (const mod of order) {
    for (const { from, bindings } of mod.imports) {
      const target = modules.get(from);
      for (const { imported } of bindings) {
        if (!target.exported.has(imported)) {
          fail(`${mod.name}: ${from} does not export ${imported}`);
        }
      }
    }
  }
  return order;
}

function bundleModules(order, entries) {
  const entrySet = new Set(entries);
  const parts = ['const __cutroomV2 = Object.create(null);'];
  for (const { name, imports, exported, body } of order) {
    const bound = imports.map(
      ({ from, bindings }) =>
        `const { ${bindings
          .map(({ imported, local }) => (imported === local ? local : `${imported}: ${local}`))
          .join(', ')} } = __cutroomV2[${JSON.stringify(from)}];`,
    );
    const exportsObj = Array.from(exported.entries())
      .map(([ext, loc]) => (ext === loc ? loc : `${ext}: ${loc}`))
      .join(', ');
    parts.push(
      `// ${name}${entrySet.has(name) ? ' (entrypoint)' : ''}`,
      `__cutroomV2[${JSON.stringify(name)}] = (() => {`,
      ...bound,
      body,
      ';',
      `return Object.freeze({ ${exportsObj} });`,
      '})();',
    );
  }
  return parts.join('\n').replace(/<\/script/gi, '<\\/script');
}

function checkCss(css, label) {
  if (/<\/style/i.test(css) || /<!--/.test(css) || /\burl\s*\(/i.test(css) || /@import\b/i.test(css)) {
    fail(`${label}: unsafe or external construct in CSS`);
  }
}

function inlineStyle(name) {
  const css = readLocal(name);
  checkCss(css, name);
  return `<style data-source="${name}">\n${css.trimEnd()}\n</style>`;
}

function localAssetName(rawRef, expectedExt) {
  const cleaned = rawRef.replace(/^\.\//, '').replace(/^\//, '');
  if (!SAFE_FILE.test(cleaned) || !cleaned.endsWith('.' + expectedExt)) {
    fail(`Unsupported external or non-local asset reference: ${rawRef}`);
  }
  return cleaned;
}

export function packStudioV2() {
  let html = readLocal('studio-v2.html').replace(/\r\n?/g, '\n');
  if ((html.match(/<html\b[^>]*>/gi) ?? []).length !== 1) fail('Expected exactly one <html> tag');

  if (!/data-studio=/i.test(html)) {
    html = html.replace(/<html\b([^>]*)>/i, (_, attrs) => `<html${attrs} data-studio="v2">`);
  }
  const charsetRe = /<meta\s+charset=["']utf-8["']\s*\/?>/i;
  if (!charsetRe.test(html)) fail('Expected <meta charset="utf-8"> in studio-v2.html');
  if (/<meta\b[^>]*\bhttp-equiv\s*=/i.test(html)) {
    fail('Unexpected pre-existing http-equiv meta tag in studio-v2.html');
  }
  if (!/name=["']conductor-theme["']/i.test(html)) {
    html = html.replace(
      charsetRe,
      (m) =>
        `${m}\n<meta name="conductor-theme" content="none">\n<meta name="conductor-embed-aspect" content="16:9">`,
    );
  }

  // Inline every local stylesheet link; reject any external or non-stylesheet <link>.
  const styles = [];
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const rel = /\brel=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (rel !== 'stylesheet' || !href) fail(`Unsupported <link> tag: ${tag}`);
    const name = localAssetName(href, 'css');
    if (styles.includes(name)) fail(`Duplicate stylesheet link: ${name}`);
    styles.push(name);
    html = html.replace(tag, () => inlineStyle(name));
  }

  // Extract local module <script> entrypoints; reject inline or external scripts.
  const scriptTags = html.match(/<script\b[\s\S]*?<\/script>/gi) ?? [];
  if (!scriptTags.length) fail('Expected at least one <script type="module" src="..."> in studio-v2.html');
  const entries = [];
  for (const tag of scriptTags) {
    const match = /^<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>$/i.exec(tag)
      ?? /^<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["'][^>]*>\s*<\/script>$/i.exec(tag);
    if (!match) fail(`Unsupported <script> tag in studio-v2.html: ${tag}`);
    const name = localAssetName(match[1], 'mjs');
    if (entries.includes(name)) fail(`Duplicate script entrypoint: ${name}`);
    entries.push(name);
  }

  const order = collectModules(entries);
  const bundledNames = order.map((m) => m.name);
  for (const req of REQUIRED_MODULES) {
    if (!bundledNames.includes(req)) {
      fail(`Packed bundle missing required module: ${req}`);
    }
  }

  const scriptBody = `\n${bundleModules(order, entries)}\n`;
  const scriptSha256B64 = createHash('sha256').update(scriptBody, 'utf8').digest('base64');
  const bundledScript = `<script type="module">${scriptBody}</script>`;
  const cspContent =
    `default-src 'none'; script-src 'sha256-${scriptSha256B64}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${cspContent}">`;
  html = html.replace(charsetRe, (m) => `${m}\n${cspMeta}`);

  html = html.replace(scriptTags[0], () => bundledScript);
  for (let i = 1; i < scriptTags.length; i++) {
    html = html.replace(scriptTags[i] + '\n', '').replace(scriptTags[i], '');
  }

  // Self-check: CSP meta present, zero external links/scripts/CSS URLs/meta-refresh remain outside bundledScript.
  const outside = html.split(bundledScript);
  if (outside.length !== 2) fail('Self-check failed: expected exactly one bundled script block');
  const markupOnly = outside.join('');
  if (!markupOnly.includes(cspMeta)) {
    fail('Self-check failed: missing injected offline Content-Security-Policy meta tag');
  }
  const markupWithoutCsp = markupOnly.replace(cspMeta, '');
  if (
    /\b(?:src|href)\s*=|(?<![A-Za-z0-9_-])(?:srcset|poster|action|formaction|data)\s*=|<script\b|<link\b/i.test(
      markupWithoutCsp,
    )
  ) {
    fail('Self-check failed: unexpected external attribute, <script>, or <link> in packed HTML');
  }
  if (/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?refresh/i.test(markupWithoutCsp) || /\bhttp-equiv\s*=/i.test(markupWithoutCsp)) {
    fail('Self-check failed: unexpected http-equiv meta tag in packed HTML');
  }
  for (const styleMatch of markupWithoutCsp.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    checkCss(styleMatch[1], 'inline <style>');
  }
  if (!/<!doctype\s+html>/i.test(markupOnly) || !/<\/html>\s*$/i.test(markupOnly)) {
    fail('Self-check failed: malformed HTML envelope');
  }

  const bytes = Buffer.byteLength(html, 'utf8');
  const digest = createHash('sha256').update(html, 'utf8').digest('hex');
  return {
    html,
    bytes,
    sha256: digest,
    modules: bundledNames,
    styles,
    selfCheck: {
      ok: true,
      offlineZeroExternalRefs: true,
      cspInjected: true,
      scriptSha256: scriptSha256B64,
      requiredModulesPresent: REQUIRED_MODULES,
      moduleCount: bundledNames.length,
      styleCount: styles.length,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [output, ...rest] = process.argv.slice(2);
  if (!output || rest.length || !output.endsWith('.html')) {
    fail('Usage: node replay/pack-studio-v2.mjs fresh.html');
  }
  const packed = packStudioV2();
  const target = resolve(output);
  const buf = Buffer.from(packed.html, 'utf8');
  const fd = openSync(
    target,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
  } finally {
    closeSync(fd);
  }
  console.log(
    JSON.stringify({
      output: target,
      bytes: packed.bytes,
      sha256: packed.sha256,
      modules: packed.modules,
      styles: packed.styles,
      selfCheck: packed.selfCheck,
    }),
  );
}
