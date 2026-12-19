import test from 'node:test'
import assert from 'node:assert/strict'
import { makeNoteFixture } from '../mac/note-fixture.mjs'

test('one seed makes the same five-row note and two examiner answers', () => {
  const fixture = makeNoteFixture(37)
  assert.deepEqual(makeNoteFixture(37), fixture)
  assert.equal(fixture.items.length, 5)
  assert.equal(fixture.instructions.length, 2)
  const due = fixture.items.filter(row => row.status === 'DUE').sort((a, b) => b.amount - a.amount)
  const answer = row => ({ line: fixture.items.indexOf(row) + 1, invoice: row.invoice, amount: row.amount })
  assert.deepEqual(fixture.expected, [answer(due[0]), answer(due.at(-1))])
})

test('rendered note has five distinct invoice rows and exactly matches source items', () => {
  for (const seed of [1, 37, 500, 1_000_000]) {
    const fixture = makeNoteFixture(seed)
    assert.ok(fixture.text.startsWith('\n\n\n'))
    assert.ok(fixture.text.endsWith('\n'))
    const rows = fixture.text.trim().split('\n\n')
    assert.equal(rows.length, 5)
    assert.equal(new Set(fixture.items.map(row => row.invoice)).size, 5)
    assert.equal(new Set(fixture.items.map(row => row.amount)).size, 5)
    rows.forEach((row, i) => {
      const match = row.trim().match(/^([1-5])\s+([A-Z]{2}-[0-9]{3})\s+(DUE|PAID)\s+\$([0-9]+)$/)
      assert.ok(match)
      assert.equal(Number(match[1]), i + 1)
      assert.deepEqual({ invoice: match[2], status: match[3], amount: Number(match[4]) }, fixture.items[i])
    })
  }
})

test('seed changes shuffle rows while keeping the larger paid-invoice decoy', () => {
  const signatures = new Set()
  for (let seed = 1; seed <= 100; seed++) {
    const fixture = makeNoteFixture(seed)
    const due = fixture.items.filter(row => row.status === 'DUE')
    const paid = fixture.items.filter(row => row.status === 'PAID')
    assert.equal(due.length, 3)
    assert.equal(paid.length, 2)
    assert.ok(Math.max(...paid.map(row => row.amount)) > Math.max(...due.map(row => row.amount)))
    assert.notEqual(fixture.expected[0].line, fixture.expected[1].line)
    signatures.add(fixture.items.map(row => row.status).join(','))
  }
  assert.ok(signatures.size > 3)
  assert.notEqual(makeNoteFixture(37).text, makeNoteFixture(38).text)
})

test('refuse invalid seeds without coercion and return independent source objects', () => {
  for (const seed of [undefined, null, false, true, '37', 0, -1, 1.5, NaN, Infinity, 1_000_001, 37n])
    assert.throws(() => makeNoteFixture(seed), RangeError)
  const a = makeNoteFixture(37), b = makeNoteFixture(37)
  a.items[0].invoice = 'WR-000'
  a.expected[0].line = 0
  assert.deepEqual(b, makeNoteFixture(37))
})

test('invoice amounts cannot reveal the answer without reading DUE and PAID', () => {
  const largestRanks = new Set(), smallestRanks = new Set(), paidRanks = new Set()
  for (let seed = 1; seed <= 20; seed++) {
    const fixture = makeNoteFixture(seed)
    const sorted = [...fixture.items].sort((a, b) => a.amount - b.amount)
    const rank = amount => sorted.findIndex(row => row.amount === amount)
    largestRanks.add(rank(fixture.expected[0].amount))
    smallestRanks.add(rank(fixture.expected[1].amount))
    const paid = fixture.items.filter(row => row.status === 'PAID').sort((a, b) => a.amount - b.amount)
    paidRanks.add(rank(paid[0].amount))
  }
  assert.ok(largestRanks.size > 1, 'the largest DUE answer needs varying amount ranks')
  assert.ok(smallestRanks.size > 1, 'the smallest DUE answer needs varying amount ranks')
  assert.ok(paidRanks.has(0) && paidRanks.has(2) && paidRanks.has(3), 'the second PAID row must vary low, middle and high')
})
