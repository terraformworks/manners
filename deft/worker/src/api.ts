import { timingSafeEqual, createHash, verify } from 'node:crypto';
import { type RequestListener, type IncomingMessage } from 'node:http';
import { URL } from 'node:url';
import { z } from 'zod';
import { readiness } from './readiness.ts';
import { submission } from './actions.ts';
import { profile, type Config } from './settings.ts';
import type { Journal } from './journal.ts';
import type { Runner } from './runner.ts';
import { type VisionKeys, openPass } from './vision.ts';

const hash = (s: string) => createHash('sha256').update(s).digest();
export async function body(req: IncomingMessage) {
  let count = 0;
  const parts: Buffer[] = [];
  for await (const b of req) {
    count += b.length;
    if (count > 64000) throw Error('body too large');
    parts.push(b);
  }
  return JSON.parse(Buffer.concat(parts).toString() || '{}');
}
export function handler(opts: {
  store: Journal;
  runner: Runner;
  config: Config;
  token: string;
  owner: () => string;
  health: () => Promise<unknown>;
  consoleLocked?: () => Promise<boolean>;
  local?: boolean;
  vision?: VisionKeys;
}): RequestListener {
  const { store, runner, config } = opts;
  return async (req, res) => {
    const send = (code: number, value: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value) + '\n');
    };
    try {
      const auth = hash(req.headers.authorization ?? '');
      const vision =
        !opts.local && opts.vision && timingSafeEqual(auth, hash('Bearer ' + opts.vision.token))
          ? opts.vision
          : undefined;
      if (!opts.local && !vision && !timingSafeEqual(auth, hash('Bearer ' + opts.token)))
        return send(401, { error: 'authentication required' });
      const url = new URL(req.url ?? '/', 'https://localhost');
      if (req.method === 'GET' && url.pathname === '/v1/health')
        return send(200, await opts.health());
      if (req.method === 'GET' && url.pathname === '/v1/readiness') {
        if (vision) return send(403, { error: 'owner credential required' });
        return send(200, await readiness(config.machine));
      }
      if (req.method === 'GET' && url.pathname === '/v1/console') {
        if (vision) return send(403, { error: 'owner credential required' });
        const after = z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(url.searchParams.get('after') ?? 0);
        return send(200, { events: store.consoleHistory(after) });
      }
      if (req.method === 'POST' && url.pathname === '/v1/tasks') {
        const raw = await body(req);
        const authorization = raw.authorization;
        delete raw.authorization;
        const data = submission.parse(raw);
        if (data.profile === 'default') {
          const match = Object.entries(config.profiles).filter(([, p]) =>
            p.aliases.some((a) => a.toLowerCase() === data.request.toLowerCase()),
          );
          if (match.length > 1) throw Error('ambiguous task profile');
          if (match.length) data.profile = match[0][0];
        }
        const selected = profile(config, data.profile);
        const pass = vision
          ? openPass(
              authorization?.ticket ?? '',
              authorization?.signature ?? '',
              vision,
              data.request,
              data.profile,
              selected,
              data.key,
              config.machine,
              store.clock(),
            )
          : undefined;
        const job = store.enqueue(
          (vision ? 'vision:' : 'owner:') + data.key,
          data.request,
          data.profile,
          pass,
          (await opts.consoleLocked?.()) ?? false,
        );
        return send(202, {
          id: job.id,
          machine: config.machine,
          state: job.state,
          reason: job.reason,
        });
      }
      if (req.method === 'POST' && url.pathname === '/v1/stop') {
        if (vision) return send(403, { error: 'machine stop requires owner credential' });
        store.hold('owner stop');
        runner.interrupt('owner stop', true);
        return send(200, { hold: store.held() });
      }
      const path = url.pathname.match(
        /^\/v1\/tasks\/([a-f0-9-]{36})(?:\/(logs|pause|stop|resume|approve))?$/,
      );
      if (!path) return send(404, { error: 'unknown endpoint' });
      const [, id, op] = path,
        job = store.get(id);
      const pass = store.pass(id);
      if (vision && !pass) return send(404, { error: 'unknown task' });
      if (req.method === 'GET' && !op) {
        const report = store.recent(id, 'report', 1)[0];
        const budgetRow = store.recent(id, 'budget', 1)[0];
        const budget = budgetRow ? JSON.parse(budgetRow.data) : null;
        if (budget) {
          budget.used = Object.fromEntries(
            ['step', 'hosted'].map((kind) => [
              kind,
              Number(
                store.db
                  .prepare('SELECT count(*) AS n FROM events WHERE task=? AND kind=?')
                  .get(id, kind)!.n,
              ),
            ]),
          );
        }

        const trip = job.reason.startsWith('human input')
          ? store.recent(id, 'input-interrupt', 1)[0]
          : undefined;
        const input = trip && JSON.parse(trip.data);
        const ids: number[] = report ? JSON.parse(report.data).evidence : [];
        return send(200, {
          ...job,
          machine: config.machine,
          hold: store.held(),
          inputSource: input?.reason === job.reason ? (input.inputSource ?? null) : null,
          budget,
          lastVerified: store.recent(id, 'verified', 1)[0] ?? null,
          summary: report ? JSON.parse(report.data) : null,
          report: ids.map((seq) =>
            store.db
              .prepare("SELECT seq,at,data FROM events WHERE task=? AND seq=? AND kind='verified'")
              .get(id, seq),
          ),
          child: store.recent(id, 'child', 1)[0] ?? null,
          childUnconfirmed: store.recent(id, 'child-unconfirmed', 1)[0] ?? null,
        });
      }
      if (req.method === 'GET' && op === 'logs') {
        const after = z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(url.searchParams.get('after') ?? 0);
        const events = store.logs(id, after);
        return send(200, { events, next: events.at(-1)?.seq ?? after });
      }
      if (req.method === 'POST') {
        if (op === 'stop') runner.interrupt('owner stop', true, id);
        else if (op === 'pause') runner.interrupt('owner pause', false, id);
        else if (op === 'resume') {
          if (runner.active?.id === id) throw Error('task is still settling');
          await runner.reconcile(id, true);
          store.resume(id);
        } else if (op === 'approve' && (opts.local || vision)) {
          const proof = z
            .strictObject({
              signature: z.string().max(300),
              ownerProof: z.string().max(300).optional(),
            })
            .parse(await body(req));
          if (pass) {
            if (!vision || !job.pending || pass.until <= store.clock())
              return send(403, { error: 'live Vision exit authorization required' });
            const pending = JSON.parse(job.pending);
            if (
              pass.proofRequired.includes(pending.action) &&
              (!vision.proof ||
                !proof.ownerProof ||
                !verify(
                  null,
                  Buffer.from(job.pending),
                  vision.proof,
                  Buffer.from(proof.ownerProof, 'base64'),
                ))
            )
              return send(403, { error: 'exact owner-page proof required' });
          }
          store.approve(id, proof.signature, vision ? vision.exit : opts.owner());
        } else return send(403, { error: 'operation unavailable on this interface' });
        return send(200, store.get(id));
      }
      send(405, { error: 'unsupported method' });
    } catch (e) {
      const message = e instanceof z.ZodError ? 'invalid request' : (e as Error).message;
      send(message === 'unknown task' ? 404 : 409, { error: message });
    }
  };
}
