// Bounded in-memory undo/redo history for practice ±6 cut edits.
// Pure standalone module; callers own manual-edit resets and generation checks.

const MIN_CUT = 120
const MAX_CUT = 240
const STEP = 6
const CAP = 50

const isCut = v => Number.isSafeInteger(v) && v >= MIN_CUT && v <= MAX_CUT

export class CutHistory {
  #undo = []
  #redo = []

  constructor() {}

  reset() {
    this.#undo = []
    this.#redo = []
  }

  record(before, after) {
    if (!isCut(before) || !isCut(after) || Math.abs(after - before) !== STEP) {
      throw new RangeError('Edit must be integer cuts in [120, 240] differing by 6')
    }
    this.#redo = []
    const top = this.#undo[this.#undo.length - 1]
    if (top && top.after !== before) this.#undo = []
    this.#undo.push({ before, after })
    if (this.#undo.length > CAP) this.#undo.shift()
  }

  peek(kind, current) {
    if (!isCut(current)) return null
    if (kind === 'undo') {
      const top = this.#undo[this.#undo.length - 1]
      return top && top.after === current ? top.before : null
    }
    if (kind === 'redo') {
      const top = this.#redo[this.#redo.length - 1]
      return top && top.before === current ? top.after : null
    }
    return null
  }

  commit(kind, current, destination) {
    const expected = this.peek(kind, current)
    if (expected === null || destination !== expected) return false
    if (kind === 'undo') this.#redo.push(this.#undo.pop())
    else this.#undo.push(this.#redo.pop())
    return true
  }
}
