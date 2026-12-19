// CU team, 16 Dec 2026. Synthetic source and separate examiner answers.
// Supply only text and instructions to the actor. Keep items and expected
// outside the model's context and inspect the screen selection independently.
export function makeNoteFixture(seed) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 1_000_000)
    throw new RangeError('seed must be an integer in 1..1000000')
  let state = seed
  const random = max => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 4294967296 * max)
  }
  const values = new Set()
  while (values.size < 5) values.add(100 + random(900))
  const amounts = [...values].sort((a, b) => a - b)
  const otherPaidRank = [0, 2, 3][seed % 3]
  const codes = new Set()
  const items = amounts.map((amount, rank) => {
    let invoice
    do {
      invoice = String.fromCharCode(65 + random(26), 65 + random(26)) + '-' + (100 + random(900))
    } while (codes.has(invoice))
    codes.add(invoice)
    return { invoice, status: rank === 4 || rank === otherPaidRank ? 'PAID' : 'DUE', amount }
  })
  for (let i = items.length - 1; i > 0; i--) {
    const at = random(i + 1)
    const value = items[i]
    items[i] = items[at]
    items[at] = value
  }
  const text = '\n\n\n' + items.map((row, i) =>
    '   ' + (i + 1) + '     ' + row.invoice + '     ' + row.status.padEnd(5) + '     $' + row.amount
  ).join('\n\n') + '\n'
  const instructions = ['Select the largest DUE invoice', 'Select the smallest DUE invoice']
  const due = items.filter(row => row.status === 'DUE').sort((a, b) => a.amount - b.amount)
  const expected = [due.at(-1), due[0]].map(row => ({
    line: items.indexOf(row) + 1, invoice: row.invoice, amount: row.amount
  }))
  return { text, items, instructions, expected }
}
