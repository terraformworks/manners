import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localInventory } from '../src/inventory.ts';
test('local inventory reads committed WAL state and excludes cloud, hidden, restricted and archived registrations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-inventory-')),
    path = join(dir, 'state.db'),
    db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE projects(id,display_name,hidden);CREATE TABLE workspaces(id,workspace_name,directory_name,state,workspace_path,project_id,restricted,access_level,sandbox_provider,hosting_server_url,DEPRECATED_archived,created_at);INSERT INTO projects VALUES(1,'test',0),(2,'hidden',1)",
    );
    const insert = db.prepare('INSERT INTO workspaces VALUES(?,?,?,?,?,?,?,?,?,?,?,0)');
    for (const [i, project, restricted, cloud, archived] of [
      [1, 1, 0, 0, 0],
      [2, 2, 0, 0, 0],
      [3, 1, 1, 0, 0],
      [4, 1, 0, 1, 0],
      [5, 1, 0, 0, 1],
    ]) {
      insert.run(
        String(i),
        null,
        'work',
        'ready',
        dir,
        project,
        restricted,
        null,
        cloud ? 'cloud' : null,
        null,
        archived,
      );
    }
    assert.deepEqual(localInventory(path), [
      { id: '1', name: 'work', repo: 'test', state: 'ready', directoryAvailable: true },
    ]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
