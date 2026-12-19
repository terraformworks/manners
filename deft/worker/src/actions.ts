import { networkAction, type TailnetCommand } from './tailnet.ts';
import { saveVerifiedFile } from './files.ts';
import { localInventory } from './inventory.ts';
import { screenMap } from './screen-map.ts';
import { draft, rename, structuredRoute, type Route } from './routes.ts';
import { join } from 'node:path';
import { z } from 'zod';
import { setTimeout as sleep } from 'node:timers/promises';
import { apps, type Config, type Profile, type Recipe } from './settings.ts';
import { CodexEngine, type Interaction } from './engine.ts';
import { digest, type Job } from './journal.ts';
import type { Native, View, Element } from './native.ts';
import { downloadReport } from './browser.ts';
import { fixCode } from './coding.ts';
import type { Conductor } from './conductor.ts';
import { run } from './process.ts';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { orderFrom, readEnvelope, sendOnce, type Envelope, type MessageOrder } from './send.ts';

export interface Action {
  route?: Route;
  guiReason?: string;
  binding?: () => Promise<string>;
  description: string;
  effect: string;
  approval: boolean;
  writes: boolean;
  execute: (
    guard: (primitive?: string) => Promise<void>,
    signal: AbortSignal,
    input?: Interaction | null,
  ) => Promise<unknown>;
}
export const matches = (el: Element, selector: Partial<Record<string, string>>) =>
  Object.keys(selector).length > 0 &&
  Object.entries(selector).every(([k, v]) => el[k as keyof Element] === v);

const operandNames = {
  message: ['recipient', 'text'],
  payment: ['payee', 'amount', 'currency'],
  deletion: ['path'],
  security: ['setting', 'value'],
  navigation: [],
};
export function boundOperands(recipe: Extract<Recipe, { kind: 'control' }>, view: View) {
  const bound: Record<string, string> = {};
  const checks: Record<string, string>[] = [];
  for (const key of operandNames[recipe.risk]) {
    const selector = recipe.operands[key];
    if (!selector?.identifier) return;
    const rows = view.elements?.filter((e) => matches(e, selector));
    if (rows?.length !== 1) return;
    const row = rows[0],
      attr = row.value ? 'value' : 'title',
      value = row[attr];
    // The helper clips ordinary AX observations at 450 characters. An approval
    // may never bind a prefix of a longer recipient, path, amount or message.
    if (!value || [...value].length >= 450 || row.clipped) return;
    bound[key] = value;
    checks.push({ ...selector, [attr]: value } as Record<string, string>);
  }
  if (bound.recipient && /[,;\n]/.test(bound.recipient)) return;
  if (bound.path && !bound.path.startsWith('/')) return;
  return { bound, checks };
}

// Only an entire literal-note request is eligible. Extra instructions or an
// explicitly requested editor still take the ordinary planning path.
export function literalNote(request: string) {
  return /^(?:write|create|save) (?:a |the )?(?:plain text |text )?note(?: (?:saying|containing|with the text))?[: ]+["“]([^"“”\r\n]{1,512})["”][.!]?$/i.exec(
    request.trim(),
  )?.[1];
}

export function catalogue(opts: {
  config: Config;
  profile: Profile;
  native: Native;
  view: View;
  job: Job;
  area: string;
  message?: MessageOrder;
  conductor?: Conductor;
  inventoryGUIReason?: string;
  tailnetCommand?: TailnetCommand;
  traceCLI?: (action: string, command: string) => void;
  track: (w: string, s: string) => void;
}) {
  const { config, profile, native, view, job, area, conductor } = opts;
  const actions = new Map<string, Action>();
  function add(
    id: string,
    description: string,
    execute: Action['execute'],
    writes = false,
    effect = description,
    approval = false,
  ) {
    actions.set(id, { description, execute, writes, effect, approval });
  }
  for (const app of apps(config, profile))
    add('open:' + app, 'Open or focus ' + app, async (guard) => {
      await guard();
      return native.call('act', { app, op: 'open', presentWindow: true });
    });
  const wantsNote =
    /\b(note|textedit|scratch document)\b/i.test(job.request) ||
    profile.required.some((a) => a.startsWith('note.'));
  const literal = job.profile === 'default' ? literalNote(job.request) : undefined;
  if (literal !== undefined) {
    add(
      'note.saveNote',
      'Write and verify the requested task-local note',
      async (guard) => {
        await guard('files.write-note');
        return saveVerifiedFile(area, 'note.txt', Buffer.from(literal));
      },
      true,
    );
    actions.get('note.saveNote')!.route = 'files';
  } else if (wantsNote) {
    const app = 'com.apple.TextEdit',
      file = join(area, 'note.txt');
    add('note.open', 'Open the task-owned plain text note in TextEdit', async (guard) => {
      await guard();
      try {
        writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      if (realpathSync(file) !== join(realpathSync(area), 'note.txt'))
        throw Error('unsafe note path');
      return native.call('act', { app, op: 'openNote' });
    });
    if (view.taskNote && view.app === app) {
      const verbs = {
        move: 'Move the pointer',
        click: 'Click in the note',
        drag: 'Drag in the note',
        type: 'Type text',
        scroll: 'Scroll',
        shortcut: 'Select all text',
        clipboard: 'Write and check the task text in the clipboard',
        saveNote: 'Save and verify the note on disk',
      };
      for (const [op, desc] of Object.entries(verbs))
        add(
          'note.' + op,
          desc,
          async (guard, signal, input) => {
            await guard();
            const args = input
              ? {
                  text: input.text,
                  point: [input.x, input.y],
                  end: [input.endX, input.endY],
                  dy: input.dy,
                }
              : {};
            const receipt = await native.call<Record<string, unknown>>('act', {
              app,
              op,
              snapshot: view.snapshot,
              ...args,
            });
            if (op === 'saveNote') {
              for (let i = 0; i < 20; i++) {
                await guard();
                const bytes = readFileSync(file);
                if (bytes.length && digest(bytes) === receipt.expectedSHA256) {
                  const requested = [...job.request.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1]);
                  if (requested.some((text) => !bytes.toString('utf8').includes(text)))
                    throw Error('saved note missing requested literal text');
                  return {
                    file,
                    bytes: bytes.length,
                    sha256: receipt.expectedSHA256,
                    image: view.image,
                  };
                }
                await sleep(100, undefined, { signal });
              }
              throw Error('saved note does not match the TextEdit document');
            }
            return { inputEvent: op, receipt };
          },
          true,
        );
    }
  }
  if (view.app && view.snapshot && job.request === 'Inspect accessible bindings for ' + view.app)
    add('map', 'Read visible accessibility binding candidates', async (guard) => {
      await guard();
      const fresh = await native.call<View>('observe', { pixels: false });
      if (fresh.app !== view.app || fresh.window !== view.window) throw Error('map target changed');
      return {
        app: fresh.app,
        window: fresh.window,
        title: fresh.title,
        identity: fresh.identity,
        controls: fresh.elements?.map(
          ({ role, title, description, identifier, enabled, bounds }) => ({
            role,
            title,
            description,
            identifier,
            enabled,
            bounds,
          }),
        ),
      };
    });
  add(
    'inspect',
    'Inspect the authorized window when the structured catalogue cannot establish the remaining state',
    async (guard) => {
      await guard();
      const fresh = await native.call<View>('observe');
      if (
        !fresh.app ||
        !fresh.snapshot ||
        (view.snapshot && (fresh.app !== view.app || fresh.window !== view.window))
      )
        throw Error('visible authorized window unavailable or changed');
      return {
        app: fresh.app,
        title: fresh.title,
        image: fresh.image,
        visible: fresh.elements?.map((e) => e.title || e.value || e.description).filter(Boolean),
      };
    },
  );
  for (const [idx, title] of (view.windows ?? []).entries()) {
    if (title === view.title) continue;
    add('focus:' + idx, 'Focus window ' + title, async (guard) => {
      await guard();
      await native.call('act', {
        app: view.app,
        snapshot: view.snapshot,
        op: 'focusWindow',
        target: title,
      });
      const after = await native.call<View>('observe');
      if (after.title !== title || after.app !== view.app) throw Error('window focus unverified');
      return { title, app: after.app, image: after.image };
    });
  }
  const enabled = new Set(
    view.identity?.modal
      ? []
      : screenMap(view)
          .filter((t) => t.source === 'ax' && t.enabled)
          .map((t) => t.ref),
  );
  for (const el of view.elements ?? []) {
    if (!enabled.has(view.snapshot + '#ax' + el.id)) continue;
    if (view.app === 'com.apple.finder' && el.role === 'AXRow')
      add('select:' + el.id, 'Select Finder row ' + el.id, async (guard) => {
        await guard();
        return native.call('act', {
          app: view.app,
          op: 'selectRow',
          element: el.id,
          snapshot: view.snapshot,
        });
      });
    if (el.role === 'AXScrollArea')
      for (const direction of ['down', 'up'])
        add(
          'scroll:' + direction + ':' + el.id,
          'Scroll area ' + el.id + ' ' + direction,
          async (guard) => {
            await guard();
            await native.call('act', {
              app: view.app,
              op: 'scrollPage',
              direction,
              element: el.id,
              snapshot: view.snapshot,
            });
            const after = await native.call<View>('observe');
            if (
              after.app !== view.app ||
              after.window !== view.window ||
              JSON.stringify(after.elements) === JSON.stringify(view.elements)
            )
              throw Error('scroll did not reveal verifiable new content');
            return {
              window: after.title,
              image: after.image,
              visible: after.elements?.map((e) => e.title || e.value).filter(Boolean),
            };
          },
        );
  }
  const registry = !opts.inventoryGUIReason && config.localInventory;
  if (conductor || registry || view.app === config.conductorBundle) {
    add('conductor.list', 'List and verify Conductor workspaces', async (guard, signal) => {
      await guard();
      if (conductor) return { source: 'local MCP', workspaces: await conductor.list(signal) };
      if (registry)
        return {
          source: 'read-only local Conductor registry',
          scope: 'registered, unrestricted local workspaces',
          workspaces: localInventory(),
        };
      return {
        ...(await native.call<object>('act', { app: config.conductorBundle, op: 'workspaceList' })),
        image: view.image,
      };
    });
    const list = actions.get('conductor.list')!;
    list.route = conductor ? 'conductor-mcp' : registry ? 'files' : 'ax';
    if (list.route === 'ax')
      list.guiReason =
        opts.inventoryGUIReason ??
        'Local Conductor MCP and registry access are unavailable; the workspace collection is the remaining verification source.';
  }
  for (const program of ['codex', 'claude'])
    add(
      'version:' + program,
      'Check installed ' + program + ' CLI version',
      async (guard, signal) => {
        await guard();
        const result = await run(program, ['--version'], { signal });
        if (result.code) throw Error(program + ' CLI unavailable');
        return { program, version: result.stdout.trim() };
      },
    );
  for (const [name, recipe] of Object.entries(profile.actions)) {
    const id = 'recipe:' + name;
    if (recipe.kind === 'tailnet')
      actions.set(
        id,
        networkAction(recipe, native, area, opts.tailnetCommand, (command) =>
          opts.traceCLI?.(id, command),
        ),
      );
    if (recipe.kind === 'report' && (recipe.api || view.app === recipe.app))
      add(
        id,
        recipe.description,
        (guard, signal) => downloadReport(recipe, area, native, signal, guard),
        true,
        JSON.stringify(recipe),
      );
    if (recipe.kind === 'code')
      add(
        id,
        recipe.description,
        (guard, signal) =>
          fixCode(
            recipe,
            join(area, name),
            job.request,
            new CodexEngine(config.codex),
            signal,
            guard,
          ),
        true,
        JSON.stringify(recipe),
      );
    if (recipe.kind === 'workspace' && conductor && !profile.budgets)
      add(
        id,
        recipe.description,
        (guard, signal) => conductor.create(recipe, signal, opts.track, guard),
        true,
        JSON.stringify(recipe),
      );
    if (
      recipe.kind === 'rename' &&
      (recipe.surface === 'files' || view.app === 'com.apple.finder')
    ) {
      add(
        id,
        recipe.description,
        (guard, signal) => rename(recipe, native, view, guard, signal),
        true,
        JSON.stringify(recipe),
      );
      actions.get(id)!.route = recipe.surface === 'files' ? 'files' : 'ax';
    }
    if (recipe.kind === 'draft' && (recipe.cdpProfile || view.app === recipe.app)) {
      for (const [key, verb] of [
        [`focus:${name}`, 'focus'],
        [`fill:${name}`, 'fill'],
        [id, 'save'],
      ] as const) {
        add(
          key,
          recipe.description + ' · ' + verb,
          (guard, signal) => draft(recipe, verb, native, view, guard, signal),
          true,
          JSON.stringify({ verb, recipe }),
        );
        actions.get(key)!.route = recipe.cdpProfile ? 'cdp' : 'ax';
      }
    }
    if (recipe.kind === 'send' && view.app === recipe.app) {
      const order = opts.message ?? orderFrom(job.request);
      if (!order || order.app !== recipe.service) continue;
      add(
        'prepare:' + name,
        'Prepare the exact text in the single addressed composer',
        async (guard) => {
          await guard();
          const result = await native.call<{ prepared: boolean }>('act', {
            op: 'prepareMessage',
            app: recipe.app,
            snapshot: view.snapshot,
            binding: recipe,
            order,
          });
          if (!result.prepared) throw Error('draft read-back failed');
          return { prepared: true, app: recipe.app, recipient: order.recipient };
        },
        true,
        JSON.stringify(order),
      );
      let signed: Envelope | undefined;
      add(
        id,
        'Send the prepared message once',
        async (guard, signal) => {
          if (!signed) throw Error('missing screen-bound envelope');
          return sendOnce(native, recipe, order, signed, guard, signal);
        },
        true,
        '',
        true,
      );
      actions.get(id)!.binding = async () => {
        signed = await readEnvelope(native, recipe, order, view);
        return JSON.stringify({
          kind: 'message',
          bindingHash: digest(JSON.stringify(recipe)),
          ...signed,
        });
      };
    }
    if (recipe.kind === 'control' && view.app === recipe.app && view.title === recipe.window) {
      // Old message profiles do not identify an outgoing receipt and cannot dispatch.
      if (recipe.risk === 'message') continue;
      if (
        recipe.risk === 'navigation' &&
        (recipe.app !== 'com.apple.finder' || recipe.selector.role !== 'AXDisclosureTriangle')
      )
        continue;
      const present = (s: Partial<Record<string, string>>) =>
        view.elements?.filter((e) => matches(e, s)).length === 1;
      if (!present(recipe.selector) || !recipe.requires.every(present)) continue;
      const control = view.elements!.find((e) => matches(e, recipe.selector))!;
      if (recipe.method === 'clickControl' && control.supportsPress === undefined) continue;
      const method = control.supportsPress === true ? 'press' : recipe.method;
      const protectedAction = recipe.risk !== 'navigation';
      // An approval must display the observed operands. A bare button label is insufficient.
      const binding = boundOperands(recipe, view);
      if (!binding) continue;
      if (recipe.risk === 'security' && recipe.app !== 'com.apple.systempreferences') continue;
      const checks = [...recipe.requires, ...binding.checks];
      if (!Object.keys(recipe.expect).length || present(recipe.expect)) continue;
      const effect = JSON.stringify({
        app: recipe.app,
        window: view.title,
        kind: recipe.risk,
        effect: recipe.effect,
        operands: binding.bound,
        preconditions: checks,
        control: recipe.selector,
        expected: recipe.expect,
      });
      add(
        id,
        recipe.description,
        async (guard, signal) => {
          await guard();
          const now = await native.call<View>('observe');
          if (
            now.title !== recipe.window ||
            now.app !== recipe.app ||
            now.elements?.some((e) => matches(e, recipe.expect))
          )
            throw Error('precondition changed');
          await guard();
          let watch = await native.call<Record<string, unknown>>('watch');
          await native.call('act', {
            op: method,
            app: recipe.app,
            snapshot: now.snapshot,
            window: recipe.window,
            selector: recipe.selector,
            requires: checks,
          });
          for (let i = 0; i < 6; i++) {
            watch = await native.call<Record<string, unknown>>('awaitChange', {
              ...watch,
              timeoutMs: 200,
            });
            await guard();
            const after = await native.call<View>('observe');
            if (
              after.window === now.window &&
              after.title === now.title &&
              after.app === recipe.app &&
              after.elements?.some((e) => matches(e, recipe.expect))
            )
              return {
                observed: recipe.expect,
                app: after.app,
                window: after.title,
                image: after.image,
              };
          }
          throw Error('effect could not be verified');
        },
        true,
        effect,
        protectedAction,
      );
      actions.get(id)!.route = method === 'press' ? 'ax' : 'pixels';
    }
    if (
      recipe.kind === 'demo' &&
      view.app === 'works.terraform.computer-use' &&
      view.title === 'Computer Use Demo'
    )
      add(
        id,
        recipe.description,
        async (guard) => {
          await guard();
          const dispatched = await native.call('act', {
            ...recipe,
            app: view.app,
            snapshot: view.snapshot,
          });
          const after = await native.call<View>('observe');
          const expectation = recipe.expect;
          if (expectation && !after.elements?.some((e) => matches(e, expectation)))
            throw Error('demo effect unverified');
          return { dispatched, window: after.title, image: after.image };
        },
        true,
        JSON.stringify(recipe),
      );
  }
  for (const [id, entry] of actions) {
    const r = profile.actions[id.split(':')[1]];
    entry.route ??=
      r?.kind === 'code' || r?.kind === 'cli-query' || id.startsWith('version:')
        ? 'process'
        : r?.kind === 'workspace' || (id === 'conductor.list' && conductor)
          ? 'conductor-mcp'
          : r?.kind === 'report'
            ? r.api
              ? 'api'
              : 'applescript'
            : (r?.kind === 'control' && r.method === 'clickControl') ||
                (r?.kind === 'demo' && ['move', 'click', 'drag', 'scroll'].includes(r.op)) ||
                (id.startsWith('note.') && id !== 'note.open')
              ? 'pixels'
              : 'ax';
    if (!structuredRoute(entry.route) && !entry.guiReason) {
      if (id.startsWith('open:'))
        entry.guiReason = 'The remaining task step requires presenting this app window.';
      else if (id.startsWith('note.') || r?.kind === 'demo')
        entry.guiReason =
          'The operation exercises a control in the task-owned document or demo window.';
      else if (r?.kind === 'send')
        entry.guiReason =
          'The one-time send approval requires verifying the visible recipient and exact text in the bound composer.';
      else if (r?.kind === 'draft' && !r.cdpProfile)
        entry.guiReason =
          'No CDP binding is enrolled for this signed-in browser session; the profile identifies its AX editor.';
      else if (r?.kind === 'rename' && r.surface === 'Finder')
        entry.guiReason = 'The profile specifically requires verifying the rename through Finder.';
      else if (r?.kind === 'report' && !r.api)
        entry.guiReason =
          'No report API is enrolled for this index; AppleScript addresses the authorized signed-in browser session.';
      else if (r?.kind === 'control')
        entry.guiReason =
          entry.route === 'pixels'
            ? 'The bound AX control has no press action; this profile permits a hit-tested pointer click.'
            : 'The profile binds the effect and its verification to this visible accessibility control.';
      else if (entry.route === 'ax')
        entry.guiReason =
          'No structured connector exposes the requested window, selection or visible controls.';
    }
  }
  return actions;
}
export const submission = z.strictObject({
  request: z.string().trim().min(1).max(16000),
  key: z.string().min(1).max(128),
  profile: z.string().min(1).max(100).default('default'),
});
