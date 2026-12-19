import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { statSync } from 'node:fs';

export class InventoryUnavailable extends Error {}

// A closed list of projections for the local Conductor 0.104 project registry.
// Keep WAL readers on a consistent transaction. Never read sessions or notes.
export function localInventory(
  file = join(homedir(), 'Library/Application Support/com.conductor.app/conductor.db'),
) {
  if (!statSync(file, { throwIfNoEntry: false }))
    throw new InventoryUnavailable('local registry is absent');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    for (const name of ['workspaces', 'projects']) {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name))
        throw new InventoryUnavailable('unsupported local registry schema');
    }
    const rows = db
      .prepare(
        `SELECT w.id AS id,COALESCE(NULLIF(w.workspace_name,''),w.directory_name) AS name,
      p.display_name AS repo,w.state AS state,w.workspace_path AS path
      FROM workspaces AS w JOIN projects AS p ON w.project_id=p.id
      WHERE COALESCE(w.restricted,0)=0 AND w.access_level IS NULL AND COALESCE(p.hidden,0)=0
        AND w.sandbox_provider IS NULL AND w.hosting_server_url IS NULL AND COALESCE(w.DEPRECATED_archived,0)=0
        AND w.state IN ('ready','initializing','setting_up','failed')
      ORDER BY p.display_name,w.created_at,w.id`,
      )
      .all();
    if (
      new Set(rows.map((r) => r.id)).size !== rows.length ||
      rows.some((r) => typeof r.id !== 'string' || typeof r.name !== 'string')
    )
      throw Error('ambiguous Conductor inventory');
    return rows.map(({ id, name, repo, state, path }) => ({
      id,
      name,
      repo,
      state,
      directoryAvailable:
        typeof path === 'string' &&
        statSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
    }));
  } catch (error) {
    if (error instanceof Error && /no such column:/i.test(error.message))
      throw new InventoryUnavailable('unsupported local registry columns');
    throw error;
  } finally {
    db.close();
  }
}
