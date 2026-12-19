// CU lead, 13 Dec 2026. Pack the synthetic Cutroom studio into one offline HTML snapshot.
// Usage: node replay/pack-studio.mjs fresh.html (fails if the output exists).
// Conservative, fixture-scoped transform. Supported top-level module syntax, one statement per line:
//   import { a, b as c } from './sibling.mjs'
//   export function|async function|function*|class|const NAME ...
// Rejected: default/namespace/side-effect/multi-line imports, export lists, export let/var/default,
// re-exports, destructured exports, cycles, dynamic import, import.meta, fetch, eval, Blob URLs,
// '<!--' in scripts, '</style' in CSS. Exports are snapshots, not live bindings. Top-level await
// is not supported (each module becomes a synchronous closure). 'import'/'export' at the start of a
// line inside a template literal would be misread, so keep such text indented.
import { closeSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BROWSER = join(dirname(fileURLToPath(import.meta.url)), '..', 'browser')
const ENTRIES = ['editor.mjs', 'assistant.mjs']
const STYLES = ['editor.css', 'studio.css']
const LIMIT = 1 << 20
const IDENT = '[A-Za-z_$][\\w$]*'
const IMPORT = new RegExp(`^import\\s*\\{([^}]*)\\}\\s*from\\s*(['"])(\\./[a-z0-9-]+\\.mjs)\\2\\s*;?\\s*$`)
const EXPORT = new RegExp(`^export\\s+(?:(?:async\\s+)?function\\s*\\*?\\s*|class\\s+|const\\s+)(${IDENT})\\b`)
const FORBIDDEN = [/\bimport\s*\(/, /\bimport\s*\.\s*meta\b/, /\bfetch\s*\(/, /\beval\s*\(/, /\bnew\s+Function\b/,
  /\bBlob\b/, /createObjectURL/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /sendBeacon/, /<!--/, /__cutroom/]

function fail(message) {
  throw new Error(message)
}

function readLocal(name) {
  if (!/^[a-z0-9-]+\.(mjs|css|html)$/.test(name)) fail(`Unsupported file name: ${name}`)
  const path = join(BROWSER, name)
  let info
  try { info = lstatSync(path) } catch { fail(`Missing browser/${name}`) }
  if (!info.isFile() || info.size > LIMIT) fail(`browser/${name} is not a bounded regular file`)
  return readFileSync(path, 'utf8')
}

function parseModule(name) {
  const source = readLocal(name)
  for (const pattern of FORBIDDEN) if (pattern.test(source)) fail(`${name}: unsupported syntax ${pattern}`)
  const imports = [], exported = [], body = []
  for (const line of source.split('\n')) {
    if (/^import\b/.test(line)) {
      const match = IMPORT.exec(line) ?? fail(`${name}: unsupported import: ${line.trim()}`)
      const bindings = match[1].split(',').map(part => part.trim()).filter(Boolean).map(part => {
        const pair = new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`).exec(part) ?? fail(`${name}: bad binding ${part}`)
        return { imported: pair[1], local: pair[2] ?? pair[1] }
      })
      if (!bindings.length) fail(`${name}: empty import`)
      imports.push({ from: match[3].slice(2), bindings })
      body.push('')
    } else if (/^\s*export\b/.test(line)) {
      const match = EXPORT.exec(line) ?? fail(`${name}: unsupported export: ${line.trim()}`)
      if (exported.includes(match[1])) fail(`${name}: duplicate export ${match[1]}`)
      exported.push(match[1])
      body.push(line.replace(/^export\s+/, ''))
    } else {
      if (/^\s+import\s*\{/.test(line)) fail(`${name}: indented import is unsupported`)
      body.push(line)
    }
  }
  return { name, imports, exported, body: body.join('\n') }
}

function collect() {
  const modules = new Map(), order = [], active = new Set()
  const visit = name => {
    if (active.has(name)) fail(`Import cycle through ${name}`)
    if (modules.has(name)) return
    active.add(name)
    const module = parseModule(name)
    modules.set(name, module)
    for (const { from } of module.imports) visit(from)
    active.delete(name)
    order.push(module)
  }
  ENTRIES.forEach(visit)
  for (const module of order) for (const { from, bindings } of module.imports)
    for (const { imported } of bindings)
      if (!modules.get(from).exported.includes(imported)) fail(`${module.name}: ${from} does not export ${imported}`)
  return order
}

function bundle(order) {
  // Explicit semicolons keep each closure independent of the module's own ASI style.
  const parts = ['const __cutroom = Object.create(null);']
  for (const { name, imports, exported, body } of order) {
    const bound = imports.map(({ from, bindings }) => `const { ${bindings.map(({ imported, local }) =>
      imported === local ? local : `${imported}: ${local}`).join(', ')} } = __cutroom[${JSON.stringify(from)}];`)
    parts.push(`// ${name}${ENTRIES.includes(name) ? ' (entrypoint)' : ''}`,
      `__cutroom[${JSON.stringify(name)}] = (() => {`, ...bound, body,
      ';', `return Object.freeze({ ${exported.join(', ')} });`, '})();')
  }
  return parts.join('\n').replace(/<\/script/gi, '<\\/script')
}

function style(name) {
  const css = readLocal(name)
  if (/<\/style/i.test(css) || /<!--/.test(css)) fail(`${name}: unsafe text for an inline style`)
  return `<style data-source="${name}">\n${css.trimEnd()}\n</style>`
}

function pack() {
  let html = readLocal('index.html')
  const one = (pattern, label) => (html.match(pattern) ?? []).length === 1 || fail(`Expected one ${label}`)
  one(/<html\b[^>]*>/gi, '<html> tag')
  if (/data-studio=/i.test(html)) fail('index.html already sets data-studio')
  // Replacements use functions so '$' sequences in sources are never treated as patterns.
  html = html.replace(/<html\b([^>]*)>/i, (_, attributes) => `<html${attributes} data-studio="true">`)
  one(/<meta charset="utf-8">/gi, 'charset meta')
  html = html.replace('<meta charset="utf-8">', () =>
    '<meta charset="utf-8">\n<meta name="conductor-theme" content="none">\n<meta name="conductor-embed-aspect" content="1:1">')
  const links = html.match(/<link\b[^>]*>/gi) ?? []
  const allowed = STYLES.map(name => `<link rel="stylesheet" href="/${name}">`)
  if (!links.includes(allowed[0]) || links.some(link => !allowed.includes(link)) || new Set(links).size !== links.length)
    fail(`Unknown stylesheet links: ${links.join(' ')}`)
  const styles = STYLES.map(style).join('\n')
  html = html.replace(allowed[0], () => styles).replace(allowed[1] + '\n', '').replace(allowed[1], '')
  const scripts = html.match(/<script\b[\s\S]*?<\/script>/gi) ?? []
  const expected = ENTRIES.map(name => `<script type="module" src="/${name}"></script>`)
  if (scripts.join('\n') !== expected.join('\n')) fail(`Expected exactly ${expected.join(' then ')}`)
  const order = collect(), script = `<script type="module">\n${bundle(order)}\n</script>`
  html = html.replace(expected[0], () => script).replace(expected[1] + '\n', '').replace(expected[1], '')
  const outside = html.split(script)
  if (outside.length !== 2 || /\b(?:src|href)\s*=|<script|<link/i.test(outside.join(''))) fail('Unexpected external reference')
  return { html, modules: order.map(module => module.name) }
}

const [output, ...rest] = process.argv.slice(2)
if (!output || rest.length || !output.endsWith('.html')) fail('Usage: node replay/pack-studio.mjs fresh.html')
const { html, modules } = pack()
const fd = openSync(resolve(output), 'wx', 0o600)
try { writeSync(fd, html) } finally { closeSync(fd) }
console.log(JSON.stringify({ output: resolve(output), bytes: Buffer.byteLength(html), modules }))
