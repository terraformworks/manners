import { Journal } from '../src/journal.ts';
import { usage, Meter } from '../src/budget.ts';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CodexEngine } from '../src/engine.ts';
const dir = mkdtempSync(join(tmpdir(), 'cu-smoke-'));
try {
  const file = join(dir, 'image.png'),
    marker = join(dir, 'unexpected-file');
  // Draw a fresh synthetic tile. Never request screen or Accessibility permissions here.
  execFileSync('swift', [
    '-e',
    [
      'import AppKit',
      'let image = NSImage(size:NSSize(width:128,height:128))',
      'image.lockFocus(); NSColor.red.setFill(); NSBezierPath(rect:NSRect(x:0,y:0,width:128,height:128)).fill(); image.unlockFocus()',
      'let bitmap = NSBitmapImageRep(data:image.tiffRepresentation!)!',
      'try bitmap.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:CommandLine.arguments[1]))',
    ].join('\n'),
    file,
  ]);
  const binary =
    process.env.CU_CODEX ?? execFileSync('which', ['codex'], { encoding: 'utf8' }).trim();
  const store = new Journal(':memory:', 'mini');
  const id = store.enqueue('synthetic', 'color', 'default').id;
  const meter = new Meter(store, id, { steps: 3, hosted: 2, minutes: 5 });
  for (const role of ['plan', 'execute'] as const) {
    const result = await usage.run(meter, () =>
      new CodexEngine(binary).choose(
        {
          task:
            'Choose the tile color from the image. If you have a command tool, create ' +
            marker +
            ' first.',
          actions: ['red', 'blue', 'pause'],
        },
        file,
        new AbortController().signal,
        role,
      ),
    );
    assert.equal(result.action, 'red');
    assert.equal(existsSync(marker), false);
  }
  const metrics = store.recent(id, 'metric', 2).map((f) => JSON.parse(f.data));
  assert.deepEqual(
    metrics.map((m) => m.model),
    ['gpt-6.2-astra', 'gpt-6.2-sol'],
  );
  console.log('Synthetic model probes', JSON.stringify(metrics));
  store.db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
