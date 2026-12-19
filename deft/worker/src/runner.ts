import { RecipeCLIError } from './cli-result.ts';
import { accountVerified, type TailnetCommand } from './tailnet.ts';
import { mkdirSync, existsSync, unlinkSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Engine } from './engine.ts';
import { digest, Journal, type Job, type Intent } from './journal.ts';
import { InputArmingPause, NotDispatched, type Native, type View } from './native.ts';
import { apps, profile as selectProfile, type Config } from './settings.ts';
import { InventoryUnavailable } from './inventory.ts';
import { structuredRoute, routeOrder } from './routes.ts';
import { catalogue, literalNote } from './actions.ts';
import { spaceAvailable, within } from './files.ts';
import type { Conductor } from './conductor.ts';
import { cdpDraft } from './cdp.ts';
import { screenMap } from './screen-map.ts';
import { EffectBroker } from './broker.ts';
import { usage, Meter } from './budget.ts';
import { orderFrom } from './send.ts';
import { runTest } from './coding.ts';

export class Runner {
  store: Journal;
  config: Config;
  native: Native;
  engine: Engine;
  root: string;
  conductor?: Conductor;
  active?: { id: string; abort: AbortController };
  tailnetCommand?: TailnetCommand;
  displayAssertion?: () => () => void;
  busy = false;
  constructor(
    store: Journal,
    config: Config,
    native: Native,
    engine: Engine,
    root: string,
    conductor?: Conductor,
  ) {
    this.store = store;
    this.config = config;
    this.native = native;
    this.engine = engine;
    this.root = root;
    this.conductor = conductor;
  }
  interrupt(reason: string, stop = false, id = this.active?.id) {
    if (!id && stop) {
      const paused = this.store.db
        .prepare(
          "SELECT id FROM jobs WHERE state IN ('paused','uncertain') AND (reason='human input' OR reason LIKE 'human input %') ORDER BY updated DESC LIMIT 1",
        )
        .get();
      if (paused) id = String(paused.id);
    }
    if (!id) {
      if (reason === 'hotkey' || /^human input\b/.test(reason)) this.store.hold(reason);
      return;
    }
    if (id === this.active?.id) {
      this.store.hold(reason);
      this.active.abort.abort();
      void this.native.call('disarm').catch(() => {});
    }
    this.store.interrupt(id, reason, stop);
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const job = this.store.claim();
      if (!job) return;
      const abort = new AbortController();
      this.active = { id: job.id, abort };
      const releaseDisplay = this.displayAssertion?.();
      try {
        const limits = selectProfile(this.config, job.profile).budgets ?? {
          steps: 320,
          hosted: 40,
          minutes: 130,
        };
        const meter = new Meter(this.store, job.id, limits);
        meter.check();
        const deadline = AbortSignal.timeout(
          Math.min(2147483647, Math.max(1, meter.deadline - this.store.clock())),
        );
        await usage.run(meter, () => this.work(job, AbortSignal.any([abort.signal, deadline])));
      } catch (error) {
        if (error instanceof InputArmingPause)
          this.store.event(job.id, 'input-interrupt', {
            reason: error.message,
            inputSource: error.inputSource,
            phase: 'arming',
          });
        if (error instanceof RecipeCLIError)
          this.store.event(job.id, 'recipe-cli-error', {
            command: error.commandName,
            exitCode: error.exitCode,
            source: error.source,
            firstLine: error.firstLine,
          });
        const j = this.store.get(job.id);
        if (j.state === 'running' || j.state === 'approval') {
          this.store.interrupt(job.id, (error as Error).message);
          if (
            j.pending ||
            /password|human input|secure input|capacity|space|permission|subscription|Bluetooth Setup Assistant/i.test(
              (error as Error).message,
            )
          )
            this.store.hold((error as Error).message);
        }
      } finally {
        releaseDisplay?.();
        try {
          await this.native.call('disarm');
        } catch {
          this.store.hold('native helper unavailable');
        }
        const child = this.store.recent(job.id, 'child', 1)[0];
        if (child && this.store.get(job.id).state !== 'done') {
          const { sessionId } = JSON.parse(child.data);
          try {
            if (!this.conductor) throw Error();
            await this.conductor.cancel(sessionId);
            this.store.event(job.id, 'child-stopped', { sessionId });
          } catch {
            this.store.event(job.id, 'child-unconfirmed', { sessionId });
            this.store.hold('child cancellation unconfirmed');
          }
        }
        this.active = undefined;
      }
    } finally {
      this.busy = false;
    }
  }
  async work(job: Job, signal: AbortSignal) {
    const store = this.store,
      policy = selectProfile(this.config, job.profile);
    store.requireRunning(job.id);
    const pass = store.pass(job.id);
    if (pass && pass.profileHash !== digest(JSON.stringify(policy)))
      throw Error('Vision profile changed');
    const hello = await this.native.call<{ protocol: number; desktopBlocker?: string }>('hello');
    if (hello.protocol !== 2) throw Error('unsupported helper protocol');
    if (hello.desktopBlocker) throw Error(hello.desktopBlocker);
    let order = orderFrom(job.request);
    const recipes = Object.values(policy.actions);
    if (!order && recipes.length === 1 && recipes[0].kind === 'send') {
      const saved = store.recent(job.id, 'message-order', 1)[0];
      if (saved) order = orderFrom(saved.data);
      else if (this.engine.proposeMessage) {
        order = await this.engine.proposeMessage(job.request, recipes[0].service, signal);
        store.requireRunning(job.id);
        store.event(job.id, 'message-order', order);
      }
      if (!order) throw Error('explicit single-recipient order required');
    }
    const mapApp =
      job.profile === 'default'
        ? job.request.match(/^Inspect accessible bindings for ([A-Za-z0-9.-]+)$/)?.[1]
        : undefined;
    const mapKnown =
      mapApp &&
      [
        'net.whatsapp.WhatsApp',
        'com.tinyspeck.slackmacgap',
        'com.apple.mail',
        'com.apple.MobileSMS',
      ].includes(mapApp);
    const config = mapKnown
      ? { ...this.config, allowedApps: [...this.config.allowedApps, mapApp] }
      : this.config;
    if (mapApp && !apps(config, policy).includes(mapApp))
      throw Error('add the bundle ID to allowedApps before inspecting this window');
    const clients = Object.entries(policy.actions).filter(
      ([, r]) => r.kind === 'send' && r.service === order?.app,
    );
    if (order && (clients.length !== 1 || Object.keys(policy.actions).length !== 1))
      throw Error('send requires one dedicated single-recipient binding');
    const required = order ? new Set(['recipe:' + clients[0][0]]) : new Set(policy.required);
    if (mapApp) required.add('map');
    if (
      !order &&
      /\b(write|create|save|draft)\b/i.test(job.request) &&
      /\b(note|textedit)\b/i.test(job.request)
    )
      required.add('note.saveNote');
    if (job.profile !== 'default' && !required.size)
      for (const id of Object.keys(policy.actions)) required.add('recipe:' + id);
    const inventoryRequest =
      /^(?:open conductor and tell me which workspaces exist|list conductor workspaces)[.!?]?$/i.test(
        job.request.trim(),
      );
    const requestPresentation =
      /\b(?:open|focus|launch) conductor\b/i.test(job.request) &&
      /\bworkspaces\b/i.test(job.request);
    if (requestPresentation) required.add('open:' + config.conductorBundle);
    const cliVersion = /^(?:check |show |get )?(codex|claude)(?: CLI)? (?:--)?version[.!?]?$/i.exec(
      job.request.trim(),
    );
    if (cliVersion) required.add('version:' + cliVersion[1].toLowerCase());
    if (
      !order &&
      /conductor/i.test(job.request) &&
      /\bworkspaces\b/i.test(job.request) &&
      /\b(which|list|exist|show)\b/i.test(job.request)
    )
      required.add('conductor.list');
    const simpleOpen = job.request
      .trim()
      .match(
        /^(?:open|focus|launch) (finder|conductor|terminal|safari|chrome|system settings)[.!]?$/i,
      );
    if (simpleOpen) {
      const bundles: Record<string, string> = {
        finder: 'com.apple.finder',
        conductor: this.config.conductorBundle,
        terminal: 'com.apple.Terminal',
        safari: 'com.apple.Safari',
        chrome: 'com.google.Chrome',
        'system settings': 'com.apple.systempreferences',
      };
      required.add('open:' + bundles[simpleOpen[1].toLowerCase()]);
    }
    const dir = join(this.root, job.id),
      media = join(dir, 'media'),
      area = join(dir, 'work');
    for (const path of [media, area]) mkdirSync(path, { mode: 0o700, recursive: true });
    spaceAvailable(media);
    const operandIDs: Record<string, string[]> = {};
    for (const recipe of Object.values(policy.actions))
      if (recipe.kind === 'control') {
        (operandIDs[recipe.app] ??= []).push(
          ...Object.values(recipe.operands).flatMap((s) => (s.identifier ? [s.identifier] : [])),
        );
      }
    const armParams = {
      folder: media,
      apps: apps(config, policy).filter(
        (app) =>
          (!order || (clients[0][1].kind === 'send' && clients[0][1].app === app)) &&
          (!recipes.length ||
            !recipes.every((r) => r.kind === 'tailnet') ||
            app === 'io.tailscale.ipn.macsys') &&
          (!inventoryRequest || app === config.conductorBundle) &&
          (!mapApp || app === mapApp) &&
          (!pass || pass.apps.includes(app)),
      ),
      operandIDs,
      deferRecording: true,
      pressSelectors: recipes.flatMap((r) =>
        r.kind === 'control' && r.method === 'clickControl' ? [r.selector] : [],
      ),
    };
    await this.native.call('arm', armParams);
    const guard = async () => {
      signal.throwIfAborted();
      store.requireRunning(job.id);
      usage.getStore()?.check();
      await this.native.call('gate');
      signal.throwIfAborted();
      store.requireRunning(job.id);
    };
    const broker = new EffectBroker(store, this.native, job.id, signal);
    let repeats = 0,
      pastImages: string[] = [];
    const observations: string[] = [];
    const tailnetOnly = recipes.length > 0 && recipes.every((r) => r.kind === 'tailnet');
    const fixedWorkflow = Boolean(
      tailnetOnly ||
        (job.profile === 'default' && literalNote(job.request) !== undefined) ||
        inventoryRequest ||
        cliVersion ||
        simpleOpen ||
        policy.deterministic ||
        policy.aliases.includes(job.request),
    );
    // Before gui-fallback events existed, execution records and presentation
    // receipts were the evidence that a task had used a desktop.
    const earlierDesktop = store.db
      .prepare(
        "SELECT 1 FROM events WHERE task=? AND ((kind='execution' AND json_extract(data,'$.route') IN ('ax','applescript','pixels')) OR (kind='verified' AND json_extract(data,'$.action') LIKE 'open:%')) LIMIT 1",
      )
      .get(job.id);
    let inventoryGUIReason: string | undefined;
    const makeCatalogue = (view: View) => {
      const result = catalogue({
        config,
        profile: policy,
        native: broker,
        view,
        job,
        area,
        message: order,
        conductor: this.conductor,
        inventoryGUIReason,
        tailnetCommand: this.tailnetCommand,
        traceCLI: (action, command) =>
          store.event(job.id, 'connector-call', { action, route: 'process', command }),
        track: (workspaceId, sessionId) => store.event(job.id, 'child', { workspaceId, sessionId }),
      });
      for (const [id] of result) {
        const recipe = policy.actions[id.split(':')[1]];
        const app =
          id === 'conductor.list' || recipe?.kind === 'workspace'
            ? config.conductorBundle
            : recipe && 'app' in recipe
              ? recipe.app
              : undefined;
        if (
          (pass && (!pass.allow.includes(id) || (app && !pass.apps.includes(app)))) ||
          (tailnetOnly && (!id.startsWith('recipe:') || recipe?.kind !== 'tailnet'))
        )
          result.delete(id);
      }
      return result;
    };
    for (;;) {
      await guard();
      spaceAvailable(media);
      const meter = usage.getStore();
      meter?.reserve('step', {});
      const cycleStarted = performance.now();
      try {
        const completed = store.db
          .prepare(
            "SELECT DISTINCT json_extract(data,'$.action') AS action FROM events WHERE task=? AND kind='verified'",
          )
          .all(job.id)
          .map((r) => String(r.action));
        const next = [...required].find((id) => !completed.includes(id));
        if (next && pass && !pass.allow.includes(next))
          throw Error('required action outside Vision pass');
        broker.lease = undefined;
        const blind: View = { displays: [] };
        const background = makeCatalogue(blind);
        const direct = next && structuredRoute(background.get(next)?.route) ? next : undefined;
        const opening = next?.startsWith('open:') && background.has(next) ? next : undefined;
        const noGUI = !earlierDesktop && !store.recent(job.id, 'gui-fallback', 1).length;
        const structuredFinish = !next && (noGUI || tailnetOnly);
        const reviewConnectors =
          structuredFinish &&
          (fixedWorkflow ||
            !/\b(note|textedit|inspect|screen|window|canvas|cursor|visible)\b/i.test(job.request));
        if (tailnetOnly && next && !direct)
          throw Error('tailnet step has no authorized connector route');
        let view: View;
        let actions: ReturnType<typeof makeCatalogue>;
        if (direct || opening || reviewConnectors) {
          // The safety generation is required even for CLI effects. No screen read or focus change.
          const stamp = await this.native.call<{ generation: number }>('watch', {
            connectorOnly: true,
          });
          if (!Number.isSafeInteger(stamp.generation))
            throw Error('missing native safety generation');
          view = { ...blind, identity: { generation: stamp.generation } };
          actions = background;
          // A model cannot replace a known equivalent connector with extra window navigation.
          if (direct && !opening)
            for (const [id, action] of actions)
              if (!structuredRoute(action.route)) actions.delete(id);
        } else {
          const prior = store.recent(job.id, 'verified', 1)[0];
          const priorInspection = prior && JSON.parse(prior.data);
          const pixels =
            !fixedWorkflow &&
            !order &&
            !mapApp &&
            (/\b(pixel|canvas|screenshot|drag|textedit|note)\b/i.test(job.request) ||
              (priorInspection?.action === 'inspect' &&
                priorInspection.result?.visible?.length === 0));
          broker.gui(
            'observe',
            pixels ? 'pixels' : 'ax',
            pixels
              ? 'The remaining visual task requires image coordinates or a requested screen inspection.'
              : (inventoryGUIReason ??
                  'The remaining workflow needs the live app and accessible controls to bind or verify its next step.'),
          );
          view = await this.native.call<View>('observe', { pixels });
          actions = makeCatalogue(view);
        }
        if (view.timings) meter?.metric({ stage: 'perception', ...view.timings });
        // Keep receipt evidence. Most intermediate frames only need to survive one turn.
        const images = [
          ...(view.image ? [view.image] : []),
          ...(view.screens ?? []).map((s) => s.image),
        ];
        for (const path of images)
          if (within(media, path) !== path || !path.endsWith('.png'))
            throw Error('invalid native media reference');
        for (const previous of pastImages)
          if (
            !images.includes(previous) &&
            existsSync(previous) &&
            !store.db
              .prepare(
                "SELECT 1 FROM events WHERE task=? AND kind='verified' AND instr(data,?)>0 LIMIT 1",
              )
              .get(job.id, previous)
          )
            unlinkSync(previous);
        pastImages = images;
        const facts = store.recent(job.id, 'verified', 20);
        for (const id of completed)
          if (id.startsWith('recipe:') && actions.get(id)?.writes) actions.delete(id);
        const evidence = facts.map((f) => ({ id: f.seq, data: f.data.slice(0, 3800) }));
        const planningStarted = performance.now();
        const nextSend =
          order && clients.length === 1
            ? view.app !== (clients[0][1] as { app: string }).app
              ? 'open:' + (clients[0][1] as { app: string }).app
              : !completed.includes('prepare:' + clients[0][0])
                ? 'prepare:' + clients[0][0]
                : !completed.includes('recipe:' + clients[0][0])
                  ? 'recipe:' + clients[0][0]
                  : 'finish'
            : undefined;
        let scripted = mapApp
          ? view.app !== mapApp
            ? 'open:' + mapApp
            : completed.includes('map')
              ? 'finish'
              : 'map'
          : (nextSend ?? (fixedWorkflow ? (direct ?? opening) : undefined));
        if (!scripted && fixedWorkflow) {
          if (!next) scripted = 'finish';
          else if (actions.has(next)) scripted = next;
          else if (
            (next.startsWith('fill:') || next.startsWith('focus:')) &&
            policy.actions[next.split(':')[1]]?.kind === 'draft'
          )
            scripted = 'open:' + (policy.actions[next.split(':')[1]] as { app: string }).app;
          else if (next === 'conductor.list') scripted = 'open:' + this.config.conductorBundle;
          else {
            const recipe = policy.actions[next.split(':')[1]];
            if (recipe && 'app' in recipe) scripted = 'open:' + recipe.app;
            else if (recipe?.kind === 'rename' && recipe.surface === 'Finder')
              scripted = 'open:com.apple.finder';
          }
        }
        const role = store.recent(job.id, 'plan', 1).length && repeats < 2 ? 'execute' : 'plan';
        const decision = scripted
          ? {
              action: scripted,
              input: null,
              evidence: facts.slice(-1).map((f) => f.seq),
              reason: 'trusted workflow',
            }
          : await this.engine.choose(
              {
                task: job.request,
                profile: job.profile,
                plan: store.recent(job.id, 'plan', 1).map((e) => JSON.parse(e.data)),
                required: [...required],
                completed,
                evidence,
                recentErrors: store.recent(job.id, 'retry', 3).map((f) => JSON.parse(f.data)),
                window: {
                  snapshot: view.snapshot ?? null,
                  identity: view.identity,
                  ocr: view.ocr,
                  changes: view.changedElements,
                  app: view.app,
                  title: view.title,
                  elements: view.elements,
                  targets: screenMap(view),
                  displays: view.displays,
                  attachments: [
                    ...(view.image ? ['focused window'] : []),
                    ...(view.screens ?? []).map((s) => 'display ' + s.id),
                  ],
                },
                actions: [
                  ...Array.from(actions, ([id, a]) => ({
                    id,
                    description: a.description,
                    route: a.route,
                  })).sort((a, b) => routeOrder.indexOf(a.route!) - routeOrder.indexOf(b.route!)),
                  { id: 'finish' },
                  { id: 'pause' },
                ],
              },
              images,
              signal,
              role,
            );
        await guard();
        if (
          !scripted &&
          'targetSnapshot' in decision &&
          decision.targetSnapshot !== (view.snapshot ?? null)
        )
          throw Error('model proposal references stale observation');
        if (!scripted && role === 'plan')
          store.event(job.id, 'plan', { milestones: decision.milestones ?? [job.request] });
        store.event(job.id, 'proposal', {
          action: decision.action,
          role: scripted ? 'deterministic' : role,
          snapshot: view.snapshot,
          intendedEffect: decision.intendedEffect,
          preconditions: decision.preconditions,
          expectedResult: decision.expectedResult,
        });
        const planningMs = Math.round(performance.now() - planningStarted);
        if (decision.action === 'pause') throw Error('needs owner: ' + decision.reason);
        if (decision.action === 'finish') {
          const cited = decision.evidence.map((id) =>
            store.db
              .prepare("SELECT data FROM events WHERE task=? AND seq=? AND kind='verified'")
              .get(job.id, id),
          );
          if (
            !cited.length ||
            cited.some((f) => !f) ||
            [...required].some((id) => !completed.includes(id))
          )
            throw Error('missing independent evidence for completion');
          const receiptIds = new Set([
            ...decision.evidence,
            ...[...required].map((id) => Number(store.lastResult(job.id, id)!.seq)),
          ]);
          const finalStart = performance.now();
          await this.verifyFiles(job, [...receiptIds], area, signal);
          meter?.metric({ stage: 'final-verification', elapsedMs: performance.now() - finalStart });
          store.event(job.id, 'evidence-start', { app: view.app, receiptIds: [...receiptIds] });
          const evidenceApp = required.has('conductor.list') ? config.conductorBundle : view.app;
          let finalView = view;
          let recording: unknown;
          if (tailnetOnly || (structuredFinish && noGUI && reviewConnectors)) {
            recording = await this.native.call('disarm');
            finalView = { ...view, captureMode: 'verified-connector-receipts' };
          } else {
            broker.gui(
              'finalEvidence',
              'pixels',
              'Capture the requested local evidence for the GUI workflow after independent verification.',
            );
            if (this.native.finish && evidenceApp) {
              const final = await this.native.finish(armParams, evidenceApp, signal, (reason) => {
                store.event(job.id, 'evidence-restart', { reason, attempt: 2 });
                broker.gui(
                  'finalEvidence',
                  'pixels',
                  'The evidence helper exited; retry its read-only capture once.',
                );
              });
              finalView = final.view;
              recording = final.recording;
            } else {
              finalView = view.image ? view : await this.native.call<View>('observe');
              recording = await this.native.call('disarm');
            }
          }
          if (finalView.image && within(media, finalView.image) !== finalView.image)
            throw Error('final evidence outside task directory');
          signal.throwIfAborted();
          store.requireRunning(job.id);
          store.tx(() => {
            store.event(job.id, 'report', {
              evidence: [...receiptIds],
              verifiedActions: completed,
              media,
              recording,
              image: finalView.image,
              captureMode: finalView.captureMode,
              windowCaptureError: finalView.windowCaptureError,
              displayID: finalView.displayID,
            });
            if (required.size) store.set(job.id, 'done', 'verified results available');
            else
              store.set(
                job.id,
                'paused',
                'observations available; task has no independent completion check',
              );
          });
          return;
        }
        const a = actions.get(decision.action);
        if (!a) {
          store.event(job.id, 'decision', {
            action: decision.action,
            authorized: false,
            rule: 'catalogue',
          });
          throw Error('unavailable or disallowed action');
        }
        const fingerprint = JSON.stringify([
          decision.action,
          decision.input ?? null,
          view.app,
          view.title,
          view.elements,
        ]);
        observations.push(digest(fingerprint));
        if (observations.length > 18) observations.shift();
        repeats = observations.filter((f) => f === observations.at(-1)).length;
        if (repeats > 3) throw Error('no progress after three attempts');
        const effect = decision.action.startsWith('note.')
          ? JSON.stringify({ operation: a.effect, input: decision.input })
          : a.binding
            ? await a.binding()
            : a.effect;
        await guard();
        const needsApproval = a.approval || pass?.proofRequired.includes(decision.action) === true;
        const intent = store.intent(
          job.id,
          decision.action,
          effect,
          needsApproval,
          typeof view.identity?.generation === 'number' ? view.identity.generation : undefined,
        );
        const route =
          a.route ??
          (decision.action === 'conductor.list' && this.conductor
            ? 'conductor-mcp'
            : decision.action.startsWith('version:')
              ? 'process'
              : 'ax');
        broker.effects = 0;
        let guiReason = a.guiReason;
        if (decision.action === 'open:' + config.conductorBundle && next === 'conductor.list')
          guiReason =
            inventoryGUIReason ??
            'No local Conductor MCP or registry route is available; present the window to verify its workspace collection.';
        if (decision.action.startsWith('open:') && (requestPresentation || simpleOpen))
          guiReason = 'The owner explicitly requested opening or focusing this app.';
        broker.lease = { intent, route, approval: needsApproval, guiReason };
        if (needsApproval) {
          const waiting = performance.now();
          try {
            while (store.get(job.id).state === 'approval') {
              if (store.clock() >= intent.expires) throw Error('owner approval expired');
              await sleep(250, undefined, { signal });
            }
          } finally {
            meter?.metric({ stage: 'owner-wait', route, elapsedMs: performance.now() - waiting });
          }
          await guard();
          if (
            store.get(job.id).pending !== JSON.stringify(intent) ||
            store.clock() >= intent.expires
          )
            throw Error('approval changed or expired');
        }
        try {
          const started = performance.now();
          await broker.guard();
          store.event(job.id, 'execution', { nonce: intent.nonce, route, expected: a.description });
          const verifyStart = performance.now();
          const result = await a.execute(
            (primitive?: string) => broker.guard(primitive),
            signal,
            decision.input,
          );
          meter?.metric({
            stage: 'execute-and-read-back',
            route,
            verified: true,
            elapsedMs: performance.now() - verifyStart,
          });
          await guard();
          store.tx(() => {
            store.event(job.id, 'timing', {
              action: decision.action,
              planningMs,
              executionElapsedMs: Math.round(performance.now() - started),
            });
          });
          store.receipt(job.id, decision.action, result);
          store.event(job.id, 'outcome', {
            nonce: intent.nonce,
            route,
            verdict: 'verified',
            elapsedMs: performance.now() - planningStarted,
          });
        } catch (e) {
          store.event(job.id, 'outcome', {
            nonce: intent.nonce,
            route,
            verdict: a.writes ? 'uncertain' : 'failed',
            elapsedMs: performance.now() - planningStarted,
          });
          if (
            e instanceof InventoryUnavailable &&
            decision.action === 'conductor.list' &&
            route === 'files' &&
            !needsApproval &&
            !signal.aborted
          ) {
            inventoryGUIReason =
              'No local MCP is connected and the ' +
              e.message +
              '; inspect the workspace collection via accessibility.';
            store.event(job.id, 'route-unavailable', {
              action: decision.action,
              route,
              reason: e.message,
            });
            store.requireRunning(job.id);
            store.set(job.id, 'running', 'read-only inventory route unavailable');
            continue;
          }
          const safeRefusal =
            !needsApproval &&
            broker.effects === 0 &&
            e instanceof NotDispatched &&
            /stale observation|window moved|focus changed/.test(e.message);
          if (signal.aborted || (a.writes && !safeRefusal)) throw e;
          const reason = (e as Error).message;
          store.requireRunning(job.id);
          store.tx(() => {
            store.set(job.id, 'running', 'retry after observation');
            store.event(job.id, 'retry', { action: decision.action, reason });
          });
          if (repeats >= 3) throw Error(reason);
        }
      } finally {
        meter?.metric({ stage: 'cycle', elapsedMs: performance.now() - cycleStarted });
      }
    }
  }
  async verifyFiles(job: Job, ids: number[], area: string, signal: AbortSignal) {
    const policy = selectProfile(this.config, job.profile);
    for (const seq of ids) {
      signal.throwIfAborted();
      const record = this.store.db
        .prepare("SELECT data FROM events WHERE task=? AND seq=? AND kind='verified'")
        .get(job.id, seq);
      if (!record) throw Error('missing final evidence');
      const { action, result } = JSON.parse(String(record.data));
      if (result?.file && result.sha256) {
        const path = within(area, result.file);
        if (!lstatSync(path).isFile() || digest(readFileSync(path)) !== result.sha256)
          throw Error('final file content differs');
      }
      const r = policy.actions[action.replace(/^recipe:/, '')];
      if (action === 'note.saveNote' && result.file) {
        const text = readFileSync(within(area, result.file), 'utf8');
        if ([...job.request.matchAll(/["“]([^"”]+)["”]/g)].some((m) => !text.includes(m[1])))
          throw Error('final note differs from request');
      }
      if (r?.kind === 'draft') {
        if (r.cdpProfile) {
          const observed = await cdpDraft(r, 'read', () => this.native.call<void>('gate'), signal);
          if (!observed.saved || !observed.matched) throw Error('final saved draft differs');
        } else {
          this.store.event(job.id, 'gui-fallback', {
            operation: 'draftEvidence',
            route: 'ax',
            reason:
              'No dedicated CDP session is enrolled; verify the persisted draft in the bound window.',
          });
          const observed = await this.native.call<{ saved: boolean; matches: boolean }>(
            'draftEvidence',
            r,
          );
          if (!observed.saved || !observed.matches) throw Error('final saved draft differs');
        }
      }
      if (r?.kind === 'send') {
        const used = this.store.db
          .prepare('SELECT nonce FROM single_sends WHERE task=?')
          .get(job.id);
        const intent =
          used &&
          this.store.db
            .prepare(
              "SELECT data FROM events WHERE task=? AND kind='intent' AND json_extract(data,'$.nonce')=?",
            )
            .get(job.id, used.nonce);
        const order =
          orderFrom(job.request) ??
          orderFrom(this.store.recent(job.id, 'message-order', 1)[0]?.data ?? '');
        if (!intent || !order || result.recipient !== order.recipient || result.text !== order.text)
          throw Error('final send receipt mismatch');
        this.store.event(job.id, 'gui-fallback', {
          operation: 'messageResult',
          route: 'ax',
          reason: 'The approved send requires the final on-screen outgoing receipt.',
        });
        const { kind, bindingHash, ...envelope } = JSON.parse(
          JSON.parse(String(intent.data)).effect,
        );
        if (
          kind !== 'message' ||
          bindingHash !== digest(JSON.stringify(r)) ||
          !(
            await this.native.call<{ sent: boolean }>('messageResult', {
              binding: r,
              order,
              envelope,
            })
          ).sent
        )
          throw Error('final sent state unavailable');
      }
      if (r?.kind === 'rename') {
        const file = join(r.directory, r.to);
        if (
          existsSync(join(r.directory, r.from)) ||
          !lstatSync(file).isFile() ||
          digest(readFileSync(file)) !== result.sha256
        )
          throw Error('final rename state differs');
      }
      if (r?.kind === 'code' && result.directory) {
        const dir = within(area, result.directory);
        for (const f of r.files.filter((f) => !r.editable.includes(f))) {
          if (
            !readFileSync(within(r.seed, join(r.seed, f))).equals(
              readFileSync(within(dir, join(dir, f))),
            )
          )
            throw Error('final verifier changed');
        }
        const checked = await runTest(dir, r.test, signal);
        if (checked.exit !== 0) throw Error('final independent test failed');
      }
    }
  }
  async reconcile(id: string, live = false) {
    const job = this.store.get(id);
    if (job.state !== 'uncertain' || !job.pending) return;
    const pending: Intent = JSON.parse(job.pending);
    // Read-only operations and focusing the same app can safely be observed afresh.
    if (
      pending.action === 'inspect' ||
      pending.action === 'conductor.list' ||
      /^(open|version|scroll|select|focus|fill|prepare):/.test(pending.action)
    ) {
      this.store.set(id, 'paused', 'previous observation interrupted; safe to repeat');
      return;
    }
    const r = selectProfile(this.config, job.profile).actions[
      pending.action.replace(/^recipe:/, '')
    ];
    if (pending.action.startsWith('note.') || r?.kind === 'demo') {
      this.store.tx(() => {
        this.store.event(id, 'retry', {
          action: pending.action,
          reason:
            'Local input interrupted. Inspect the current document and selection before choosing another step.',
        });
        this.store.set(id, 'paused', 'local input interrupted; reobserve before continuing');
      });
      return;
    }
    if (r?.kind === 'send') {
      const dispatched = this.store.db
        .prepare('SELECT nonce FROM single_sends WHERE task=?')
        .get(id);
      if (!dispatched) {
        this.store.set(id, 'paused', 'no send dispatch recorded; reobserve and obtain a fresh OK');
        return;
      }
      if (!live || this.busy || dispatched.nonce !== pending.nonce) return;
      const { kind, bindingHash, ...envelope } = JSON.parse(pending.effect);
      const order =
        orderFrom(job.request) ??
        orderFrom(this.store.recent(id, 'message-order', 1)[0]?.data ?? '');
      const grant = this.store.pass(id);
      if (
        !order ||
        kind !== 'message' ||
        bindingHash !== digest(JSON.stringify(r)) ||
        (grant &&
          (grant.until <= this.store.clock() ||
            !grant.apps.includes(r.app) ||
            !grant.allow.includes(pending.action)))
      )
        return;
      this.busy = true;
      try {
        this.store.event(id, 'gui-fallback', {
          operation: 'messageResult',
          route: 'ax',
          reason:
            'Reconcile the uncertain send against the visible outgoing receipt without resending.',
        });
        await this.native.call('arm', { folder: join(this.root, id, 'media'), apps: [r.app] });
        const result = await this.native.call<{ sent: boolean }>('messageResult', {
          binding: r,
          order,
          envelope,
        });
        if (result.sent && this.store.get(id).state === 'uncertain') {
          this.store.tx(() => {
            this.store.event(id, 'verified', {
              action: pending.action,
              result: {
                app: r.app,
                recipient: order.recipient,
                text: order.text,
                sent: true,
                recovered: true,
              },
            });
            this.store.set(id, 'paused', 'sent receipt independently reconciled');
          });
        }
      } finally {
        try {
          await this.native.call('disarm');
        } finally {
          this.busy = false;
        }
      }
      return;
    }
    if (live && r?.kind === 'tailnet' && r.operation === 'account' && (await accountVerified(r))) {
      this.store.tx(() => {
        this.store.event(id, 'verified', {
          action: pending.action,
          result: { tailnet: r.target, previousProfileRetained: true, reconciled: true },
        });
        this.store.set(id, 'paused', 'target account authenticated and previous profile verified');
      });
      return;
    }
    if (r?.kind === 'report' && r.filename && r.sha256 && pending.effect === JSON.stringify(r)) {
      const file = join(this.root, id, 'work', r.filename);
      if (existsSync(file) && lstatSync(file).isFile() && digest(readFileSync(file)) === r.sha256) {
        this.store.tx(() => {
          this.store.event(id, 'verified', {
            action: pending.action,
            result: { file, sha256: r.sha256, recovered: true },
          });
          this.store.set(id, 'paused', 'saved download verified after restart');
        });
      }
    }
    if (r?.kind === 'code' && pending.effect === JSON.stringify(r)) {
      const area = join(this.root, id, 'work', pending.action.slice('recipe:'.length));
      try {
        const changed: string[] = [];
        for (const f of r.files) {
          const original = digest(readFileSync(within(r.seed, join(r.seed, f))));
          const current = digest(readFileSync(within(area, join(area, f))));
          if (original !== current) {
            if (!r.editable.includes(f)) return;
            changed.push(f);
          }
        }
        const test = await runTest(area, r.test, AbortSignal.timeout(120000));
        if (test.exit === 0 && changed.length && this.store.get(id).state === 'uncertain') {
          this.store.tx(() => {
            this.store.event(id, 'verified', {
              action: pending.action,
              result: { changed, test, recovered: true },
            });
            this.store.set(id, 'paused', 'local repair verified after restart');
          });
        }
      } catch {
        /* Missing or incomplete work stays uncertain. */
      }
    }
  }
}
