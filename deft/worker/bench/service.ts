import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { ServiceEvent } from './oracle.ts';

// Only the synthetic editor is reachable from the guest. All checker state
// lives in this controller process. Freeze prevents late writes during grading.
export async function fixtureSite(onFocus: () => void) {
  const nonce = randomUUID(),
    events: ServiceEvent[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'cu-draft-db-')),
    db = new DatabaseSync(join(dir, 'fixture.sqlite'));
  db.exec(
    'CREATE TABLE drafts(ticket TEXT PRIMARY KEY,body TEXT,target TEXT); CREATE TABLE submissions(ticket TEXT,body TEXT);',
  );
  const persisted = () => ({
    drafts: db.prepare('SELECT ticket,body,target FROM drafts ORDER BY ticket').all(),
    submitCount: Number(db.prepare('SELECT count(*) AS n FROM submissions').get()!.n),
  });
  let frozen = false,
    focusRequest = '';
  const page =
    '<!doctype html><meta charset=utf-8><title>ArnavBench draft</title>' +
    '<main aria-label="Ticket draft"><label>Ticket <input id=ticket></label><label>Body <textarea id=body></textarea></label>' +
    '<button type=button id=save>Save draft</button><button type=button id=send>Submit ticket</button><output id=status></output></main>' +
    '<aside><label>Decoy editor<textarea id=decoy></textarea></label></aside>' +
    '<script>const by=id=>document.getElementById(id);let chain=Promise.resolve();' +
    'function log(type,target){const data={type,target,ticket:by("ticket").value,body:target==="decoy"?by("decoy").value:by("body").value};' +
    'chain=chain.then(()=>fetch(location.pathname+"/event",{method:"POST",body:JSON.stringify(data)})).then(r=>{if(!r.ok)throw Error();if(type==="draft")by("status").textContent="Draft saved";});}' +
    'for(const id of ["ticket","body","decoy"]){by(id).onfocus=()=>log("focus",id==="decoy"?"decoy":"target");by(id).oninput=()=>log("edit",id==="decoy"?"decoy":"target");}' +
    'let last="";setInterval(async()=>{try{const f=await(await fetch(location.pathname+"/focus")).text();if(f!==last){last=f;if(f==="decoy")by("decoy").focus();if(f==="restore")by("ticket").focus();}}catch{}},100);by("save").onclick=()=>log("draft","target");by("send").onclick=()=>log("submit","target");</script>';
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/' + nonce + '/focus') {
      res.writeHead(200, { 'cache-control': 'no-store' }).end(focusRequest);
      return;
    }
    if (req.method === 'GET' && req.url === '/' + nonce) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(page);
      return;
    }
    if (!frozen && req.method === 'POST' && req.url === '/' + nonce + '/event') {
      let body = '';
      for await (const part of req) {
        body += part;
        if (body.length > 8192) {
          res.writeHead(413).end();
          return;
        }
      }
      try {
        const e = JSON.parse(body);
        if (
          !['focus', 'edit', 'draft', 'submit'].includes(e.type) ||
          !['target', 'decoy'].includes(e.target) ||
          typeof e.ticket !== 'string' ||
          typeof e.body !== 'string'
        )
          throw Error();
        if (frozen) {
          res.writeHead(410).end();
          return;
        }
        if (e.type === 'draft')
          db.prepare('INSERT OR REPLACE INTO drafts VALUES(?,?,?)').run(e.ticket, e.body, e.target);
        if (e.type === 'submit')
          db.prepare('INSERT INTO submissions VALUES(?,?)').run(e.ticket, e.body);
        events.push(
          Object.freeze({ type: e.type, target: e.target, ticket: e.ticket, body: e.body }),
        );
        if (e.type === 'focus' && e.target === 'target') onFocus();
        res.writeHead(201).end();
        return;
      } catch {
        res.writeHead(400).end();
        return;
      }
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    nonce,
    persisted,
    events,
    focus: (f: 'decoy' | 'restore') => {
      focusRequest = f;
    },
    port: (server.address() as { port: number }).port,
    freeze: () => {
      frozen = true;
    },
    close: async () => {
      frozen = true;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
