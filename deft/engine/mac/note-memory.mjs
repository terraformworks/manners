// CU lead, 16 Dec 2026. Exact-image decision reuse for synthetic note experiments.
// A cache hit grants no input permission. The caller must ground and verify again.
import { createHash } from 'node:crypto'

const plain = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype
const exact = (value, keys) => plain(value) &&
  Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)) &&
  keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.get === undefined)
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= max && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)

function observationKey(input) {
  if (!exact(input, ['image', 'prompt', 'context'])) return null
  const { image, prompt, context } = input
  if (!(image instanceof Uint8Array) || image.length < 1 || image.length > 4_000_000 ||
      !text(prompt, 8000) || !exact(context, ['app', 'version']) ||
      !text(context.app, 160) || !/^[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)+$/.test(context.app) ||
      !text(context.version, 80)) return null
  return createHash('sha256').update(JSON.stringify([prompt, context.app, context.version]))
    .update('\0').update(image).digest('hex')
}

function copyChoices(choices) {
  if (!Array.isArray(choices) || choices.length < 1 || choices.length > 4 ||
      Reflect.ownKeys(choices).length !== choices.length + 1) return null
  const copied = []
  for (let i = 0; i < choices.length; i++) {
    if (!Object.hasOwn(choices, i) || Object.getOwnPropertyDescriptor(choices, i)?.get) return null
    const row = choices[i]
    if (!exact(row, ['line', 'invoice', 'amount']) || !Number.isSafeInteger(row.line) ||
        row.line < 1 || row.line > 5 || typeof row.invoice !== 'string' ||
        !/^[A-Z]{2}-[0-9]{3}$/.test(row.invoice) || !Number.isSafeInteger(row.amount) || row.amount < 1)
      return null
    copied.push(Object.freeze({ line: row.line, invoice: row.invoice, amount: row.amount }))
  }
  return Object.freeze(copied)
}

export function createDecisionCache({ maxEntries = 16 } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 256)
    throw new RangeError('maxEntries must be in 1..256')
  const entries = new Map()
  return Object.freeze({
    remember(input) {
      if (!exact(input, ['image', 'prompt', 'context', 'choices', 'passed']) || input.passed !== true)
        return false
      const key = observationKey({ image: input.image, prompt: input.prompt, context: input.context })
      const choices = copyChoices(input.choices)
      if (!key || !choices) return false
      entries.delete(key)
      entries.set(key, choices)
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value)
      return true
    },
    lookup(input) {
      const key = observationKey(input)
      if (!key || !entries.has(key)) return null
      return copyChoices(entries.get(key))
    }
  })
}
