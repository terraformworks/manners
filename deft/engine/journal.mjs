import { DatabaseSync } from 'node:sqlite'

export class Journal {
  #db
  constructor(path) {
    this.#db = new DatabaseSync(path)
    // Use an append-only WAL on local fixture storage. Keep both durability
    // barriers, including the Mac drive flush, even for a one-action request.
    this.#db.exec(`PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=EXTRA;
      PRAGMA fullfsync=ON;
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1))
      ) STRICT;`)
  }
  claim(key, digest) {
    if (![key,digest].every(x=>typeof x==='string'&&x.length>0&&x.length<=256))throw Error('Invalid identity')
    const result=this.#db.prepare('INSERT INTO attempts(id,digest) VALUES(?,?) ON CONFLICT(id) DO NOTHING').run(key,digest)
    if(result.changes===1)return 'claimed'
    return this.status(key,digest)
  }
  status(key, digest) {
    if (![key,digest].every(x=>typeof x==='string'&&x.length>0&&x.length<=256))throw Error('Invalid identity')
    const row=this.#db.prepare('SELECT digest,verified FROM attempts WHERE id=?').get(key)
    if(!row)return 'missing'
    if(row.digest!==digest)return 'conflict'
    return row.verified ? 'verified':'uncertain'
  }
  verify(key, digest) {
    const result=this.#db.prepare('UPDATE attempts SET verified=1 WHERE id=? AND digest=?').run(key,digest)
    if(result.changes!==1)throw Error('No matching attempt')
  }
  close(){this.#db.close()}
}
