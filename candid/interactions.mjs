import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/** Run trusted checks in order. Use JSON states and a fresh, private directory. */
export async function recordInteractions({ dir, steps, observe, capture }) {
  if (!steps.length || steps.some(s => !s.action || typeof s.perform !== 'function' || s.expected === undefined)) {
    throw new TypeError('Provide at least one action, perform function and expected state.')
  }

  const report = []
  async function snapshot(entry, side) {
    entry[side] = structuredClone(await observe())
    const filename = report.length + '-' + side + '.png'
    await writeFile(join(dir, filename), await capture(), { flag: 'wx' })
    entry.frames[side] = filename
  }

  try {
    for (const { action, perform, expected } of steps) {
      const entry = { action, expected: structuredClone(expected), passed: false, frames: {} }
      report.push(entry)
      await snapshot(entry, 'before')
      await perform()
      await snapshot(entry, 'after')
      entry.passed = isDeepStrictEqual(entry.after, entry.expected)
      if (!entry.passed) throw new Error('Unexpected result for ' + action + '. See interactions.json.')
    }
    return report
  } finally {
    // Keep partial evidence on timeout or browser failure. Never serialize exceptions.
    await writeFile(join(dir, 'interactions.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  }
}
