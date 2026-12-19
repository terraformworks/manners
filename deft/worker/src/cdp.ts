// This adapter accepts a profile directory and a fixed draft contract. Model
// output never supplies CDP commands, JavaScript, an endpoint or a selector.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Recipe } from './settings.ts';
type Draft = Extract<Recipe, { kind: 'draft' }>;
export async function cdpDraft(
  r: Draft,
  verb: 'focus' | 'fill' | 'save' | 'read',
  guard: (primitive?: string) => Promise<void>,
  signal: AbortSignal,
) {
  if (!r.cdpProfile) throw Error('dedicated browser profile required');
  const profile = realpathSync(r.cdpProfile),
    [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port) || !/^\/devtools\/browser\/[\w-]+$/.test(path))
    throw Error('invalid local CDP registration');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  const ws = new WebSocket('ws://127.0.0.1:' + port + path);
  const abort = () => ws.close();
  deadline.addEventListener('abort', abort, { once: true });
  let seq = 0;
  const calls = new Map<number, { ok: (v: any) => void; bad: (e: Error) => void }>();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    const c = calls.get(m.id);
    if (!c) return;
    calls.delete(m.id);
    m.error ? c.bad(Error('CDP operation failed')) : c.ok(m.result);
  });
  ws.addEventListener('close', () => {
    for (const c of calls.values()) c.bad(Error('CDP session closed'));
    calls.clear();
  });
  const call = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((ok, bad) => {
      deadline.throwIfAborted();
      const id = ++seq;
      calls.set(id, { ok, bad });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  try {
    await once(ws, 'open', { signal: deadline });
    const cmd = await call('Browser.getBrowserCommandLine');
    if (!cmd.arguments.includes('--user-data-dir=' + profile)) throw Error('CDP profile mismatch');
    const list = await call('Target.getTargets'),
      pages = list.targetInfos.filter((t: any) => t.type === 'page' && t.url === r.url);
    if (pages.length !== 1) throw Error('CDP target missing or ambiguous');
    const { sessionId } = await call('Target.attachToTarget', {
      targetId: pages[0].targetId,
      flatten: true,
    });
    const { frameTree } = await call('Page.getFrameTree', {}, sessionId);
    if (frameTree.frame.url !== r.url) throw Error('CDP page moved');
    const world = await call(
      'Page.createIsolatedWorld',
      { frameId: frameTree.frame.id, worldName: 'cu-draft' },
      sessionId,
    );
    const operation = async (op: string) => {
      await guard(op === 'read' ? undefined : 'cdp.' + op);
      deadline.throwIfAborted();
      const reply = await call(
        'Runtime.callFunctionOn',
        {
          executionContextId: world.executionContextId,
          returnByValue: true,
          arguments: [
            {
              value: {
                url: r.url,
                ticketID: r.ticketID,
                bodyID: r.bodyID,
                saveID: r.saveID,
                statusID: r.statusID,
                ticket: r.ticket,
                body: r.body,
                saveLabel: r.saveLabel,
                savedText: r.savedText,
              },
            },
            { value: op },
          ],
          functionDeclaration: `function(r,op){
          if(location.href!==r.url||document.visibilityState!=="visible"||!document.hasFocus())throw Error();
          const get=id=>{const els=document.querySelectorAll("#"+CSS.escape(id));if(els.length!==1)throw Error();return els[0]};
          const t=get(r.ticketID),b=get(r.bodyID),s=get(r.saveID),status=get(r.statusID);
          if(!(t instanceof HTMLInputElement)||t.type!=="text"||!(b instanceof HTMLTextAreaElement)||!(s instanceof HTMLButtonElement)||s.type!=="button"||s.textContent.trim()!==r.saveLabel)throw Error();
          if(op==="focus")t.focus();
          if(op==="ticket"||op==="body"){const el=op==="ticket"?t:b;el.value=op==="ticket"?r.ticket:r.body;el.dispatchEvent(new Event("input",{bubbles:true}));}
          const matches=t.value===r.ticket&&b.value===r.body;
          if(op==="save"){if(!matches||s.disabled||status.textContent===r.savedText)throw Error();s.click();}
          return {matches,focused:document.activeElement===t,saved:status.textContent===r.savedText};
        }`,
        },
        sessionId,
      );
      if (reply.exceptionDetails || !reply.result?.value) throw Error('CDP draft state mismatch');
      return reply.result.value;
    };
    if (verb === 'read') {
      const result = await operation('read');
      return { matched: result.matches === true, saved: result.saved === true };
    }
    if (verb === 'focus') {
      if (!(await operation('focus')).focused) throw Error('focus unverified');
      return { focus: r.ticketID };
    }
    if (verb === 'fill') {
      await operation('ticket');
      if (!(await operation('body')).matches) throw Error('fields unverified');
      return { ticket: r.ticket, matched: true };
    }
    await operation('save');
    do {
      const state = await operation('read');
      if (state.saved && state.matches) return { ticket: r.ticket, body: r.body, state: 'draft' };
      await sleep(100, undefined, { signal: deadline });
    } while (!deadline.aborted);
    throw Error('draft save uncertain');
  } finally {
    deadline.removeEventListener('abort', abort);
    ws.close();
  }
}
