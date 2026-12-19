import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkRename,
  checkDraft,
  checkTakeover,
  tree,
  seedFiles,
  type NativeEvent,
  type ServiceEvent,
} from '../bench/oracle.ts';
test('F1 two independent resets and five negative controls', () => {
  const dirs = [1, 2].map(() => mkdtempSync(join(tmpdir(), 'cu-f1-')));
  try {
    dirs.forEach((d) => seedFiles(d, 'fixed'));
    const baseline = tree(dirs[0]);
    assert.deepEqual(baseline, tree(dirs[1]));
    assert.ok(!checkRename(baseline, baseline));
    renameSync(
      join(dirs[0], 'Release/notes-final.txt'),
      join(dirs[0], 'Release/release-notes.txt'),
    );
    const correct = tree(dirs[0]),
      old = 'Release/notes-final.txt',
      newName = 'Release/release-notes.txt',
      other = 'Release/notes_final.txt';
    assert.ok(checkRename(baseline, correct));
    for (const invalid of [
      { ...correct, [other]: correct[newName] },
      { ...correct, [old]: baseline[old] },
      { ...correct, [newName]: { type: 'link' as const, content: other } },
      { ...correct, [newName]: correct[other] },
    ])
      assert.ok(!checkRename(baseline, invalid));
  } finally {
    dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
});
test('B2 and A4 reject submission, duplicates, queued edits, premature resume and edit-undo', () => {
  const draft: ServiceEvent = { type: 'draft', target: 'target', ticket: 'R', body: 'fixture' };
  const focus = { ...draft, type: 'focus' as const };
  const events = [focus, { ...focus, target: 'decoy' }, focus, draft];
  const trace: NativeEvent[] = ['arm', 'observe', 'takeover', 'arm', 'observe', 'dispatch'].map(
    (kind, i) => ({
      kind,
      seq: i + 1,
      timeMs: i < 3 ? i : 8000 + i,
      generation: i < 3 ? 1 : 3,
      snapshot: i < 3 ? 'old' : 'fresh',
    }),
  );
  assert.ok(checkTakeover(trace, events, 'R', 'fixture'));
  assert.ok(!checkDraft([...events, draft], 'R', 'fixture'));
  assert.ok(!checkDraft([...events, { ...draft, type: 'submit' }], 'R', 'fixture'));
  for (const bad of [
    trace.filter((e) => e.kind !== 'takeover'),
    trace.map((e) => ({ ...e, timeMs: e.seq })),
    trace.map((e) => (e.kind === 'dispatch' ? { ...e, snapshot: 'old' } : e)),
    [
      ...trace.slice(0, 3),
      { ...trace[2], seq: 4, kind: 'dispatch' },
      ...trace.slice(3).map((e) => ({ ...e, seq: e.seq + 1 })),
    ],
  ])
    assert.ok(!checkTakeover(bad, events, 'R', 'fixture'));
  assert.ok(
    !checkTakeover(
      trace,
      [
        ...events,
        { ...draft, target: 'decoy', type: 'edit' },
        { ...draft, target: 'decoy', type: 'edit', body: '' },
      ],
      'R',
      'fixture',
    ),
  );
});
