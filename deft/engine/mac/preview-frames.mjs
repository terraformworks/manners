// CU lead, 16 Dec 2026. Read a fresh window-only recording from a leased,
// single-app helper. Use this when its combined OCR and pixel call stalls.
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { matchesPreviewTitle } from './preview.mjs'

function waitMedia(dir, guard, find) {
  return new Promise((resolve, reject) => {
    const watcher = watch(dir, poll)
    const timer = setTimeout(() => finish(null, Error('no fresh recording')), 2800)
    function finish(value, error) {
      watcher.close()
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    function poll() {
      try {
        guard()
        const found = find(readdirSync(dir))
        if (found) finish(found)
      } catch (error) { finish(null, error) }
    }
    watcher.once('error', error => finish(null, error))
    poll()
  })
}

// media must be the worker's private directory for this task. The broker
// keeps the input generation armed while the recording writer flushes.
export function recordPreviewFrame(options) {
  return recordFrame(options, v => v.app === 'com.apple.Preview' &&
    matchesPreviewTitle(v.title, options.task.name, true))
}

// The native openNote and drag operations also check the task's exact file URL.
export function recordNoteFrame(options) {
  return recordFrame(options, v => v.app === 'com.apple.TextEdit' &&
    (v.title === 'note.txt' || v.title === 'note') && v.title === options.task.title)
}

async function recordFrame({ broker, media, task, guard }, matches) {
  async function inspect() {
    guard()
    const v = await broker.call('observe', { pixels: false })
    const id = v.identity
    if (!matches(v) || !id ||
        id?.pid !== task.pid || id?.generation !== task.generation || id?.window !== task.window ||
        v.window !== task.window || id.modal !== false || id.truncated !== false ||
        !Number.isSafeInteger(id.revision) || !/^[a-f0-9-]{36}$/i.test(v.snapshot))
      throw Error('unconfirmed recording target')
    return v
  }
  guard()
  await broker.call('watch', { connectorOnly: true })
  await waitMedia(media, guard, names => !names.some(n => n.endsWith('.partial')))
  const old = new Set(readdirSync(media))
  const before = await inspect()
  const segment = await waitMedia(media, guard, names =>
    names.find(n => !old.has(n) && /^[a-f0-9-]{36}\.partial$/i.test(n)))
  const file = lstatSync(join(media, segment))
  if (!file.isFile()) throw Error('invalid segment')
  await broker.call('watch', { connectorOnly: true })
  const name = segment.replace(/\.partial$/, '.mp4')
  await waitMedia(media, guard, names => !old.has(name) && names.includes(name))
  const path = join(media, name)
  const saved = lstatSync(path)
  if (!saved.isFile() || saved.ino !== file.ino) throw Error('recording replaced')
  const bytes = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
    { maxBuffer: 5_000_000, timeout: 2500 })
  const v = await inspect()
  if (before.title !== v.title || before.identity.revision !== v.identity.revision ||
      before.snapshot === v.snapshot) throw Error('window changed during recording')
  guard()
  const image = join(media, v.snapshot + '.png')
  writeFileSync(image, bytes, { flag: 'wx', mode: 0o600 })
  return { ...v, identity: { ...v.identity, capturedMs: file.birthtimeMs }, image }
}
