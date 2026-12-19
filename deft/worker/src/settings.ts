import { z } from 'zod';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';

export const home = () =>
  process.env.CU_HOME ??
  join(homedir(), 'Library', 'Application Support', 'Terraform Works', 'Computer Use');
export const privateRead = (name: string) => readFileSync(join(home(), name), 'utf8');
const selector = z.partialRecord(
  z.enum(['role', 'identifier', 'title', 'description', 'value']),
  z.string(),
);
const bundle = z.string().regex(/^[A-Za-z0-9.-]+$/);
const safeName = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]{1,100}$/)
  .refine((v) => v !== '.' && v !== '..');
const locator = z
  .strictObject({
    role: z.string().min(1),
    identifier: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
  })
  .refine(
    (v) => Boolean(v.identifier || v.title || v.description),
    'a role alone cannot identify a composer control',
  );
const readField = z.strictObject({
  match: locator,
  attribute: z.enum(['value', 'title', 'description']),
});
export const sendRecipe = z.strictObject({
  kind: z.literal('send'),
  app: bundle,
  service: z.string().min(1),
  origin: z.url().optional(),
  account: readField,
  ownerAccount: z.string().min(1),
  subject: readField.optional(),
  postRecipient: readField.optional(),
  postAccount: readField.optional(),
  recipient: readField,
  individual: locator,
  blocked: z.array(locator).min(1),
  editor: readField,
  button: locator,
  outgoing: readField,
  description: z.string(),
});
const recipe = z.discriminatedUnion('kind', [
  sendRecipe,
  z.strictObject({
    kind: z.literal('tailnet'),
    app: z.literal('io.tailscale.ipn.macsys'),
    description: z.string().min(1),
    operation: z.enum([
      'inventory',
      'account',
      'settings',
      'loginItem',
      'unattended',
      'funnel',
      'serve',
      'proof',
    ]),
    target: z.email(),
    source: z.email().optional(),
    port: z.number().int().min(1).max(65535).optional(),
    backend: z.number().int().min(1).max(65535).optional(),
    script: z.string().startsWith('/').optional(),
    peer: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .optional(),
    peerUser: z
      .string()
      .regex(/^[a-z_][a-z0-9_-]*$/)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('rename'),
    surface: z.enum(['Finder', 'files']),
    directory: z.string().startsWith('/'),
    from: safeName,
    to: safeName,
    description: z.string(),
  }),
  z.strictObject({
    kind: z.literal('draft'),
    app: bundle,
    url: z.url(),
    description: z.string(),
    ticket: z.string().min(1).max(400),
    body: z.string().min(1).max(12000),
    ticketID: safeName,
    bodyID: safeName,
    saveID: safeName,
    saveLabel: z.string().min(1),
    statusID: safeName,
    savedText: z.string().min(1),
    cdpProfile: z.string().startsWith('/').optional(),
  }),
  z.strictObject({
    kind: z.literal('cli-query'),
    binary: z.string().startsWith('/'),
    prompt: z.string().min(1).max(8000),
    description: z.string(),
  }),
  z.strictObject({
    kind: z.literal('control'),
    app: bundle,
    selector,
    method: z.enum(['press', 'clickControl']).default('press'),
    requires: z.array(selector).default([]),
    operands: z.record(z.string(), selector).default({}),
    expect: selector,
    description: z.string(),
    risk: z.enum(['navigation', 'message', 'payment', 'security', 'deletion']),
    effect: z.string().min(1),
    window: z.string().min(1),
  }),
  z
    .strictObject({
      kind: z.literal('report'),
      api: z
        .strictObject({
          index: z.url().startsWith('https://'),
          credential: z
            .string()
            .regex(/^[a-zA-Z0-9_-]{1,64}$/)
            .optional(),
        })
        .optional(),
      app: z.enum(['com.apple.Safari', 'com.google.Chrome']),
      index: z.url(),
      pathPrefix: z.string().startsWith('/'),
      filename: safeName.optional(),
      sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      description: z.string(),
    })
    .refine((r) => {
      if (!r.api) return true;
      if (!URL.canParse(r.index) || !URL.canParse(r.api.index)) return false;
      const urls = [new URL(r.index), new URL(r.api.index)];
      return urls.every(
        (u) =>
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          u.origin === urls[0].origin,
      );
    }, 'API report indexes require the same HTTPS origin and credential-free URLs'),
  z.strictObject({
    kind: z.literal('code'),
    seed: z.string(),
    files: z.array(z.string()).min(1),
    editable: z.array(z.string()).min(1),
    test: z.array(z.string()).min(1),
    description: z.string(),
  }),
  z.strictObject({
    kind: z.literal('workspace'),
    baseline: z.string().startsWith('/'),
    verifierFiles: z.array(z.string().min(1)).min(1),
    repositoryId: z.uuid(),
    description: z.string(),
    instruction: z.string().min(1),
    test: z.array(z.string()).min(1),
    root: z.string(),
  }),
  z.strictObject({
    kind: z.literal('demo'),
    op: z.enum(['type', 'shortcut', 'move', 'click', 'scroll', 'drag', 'clipboard']),
    point: z.tuple([z.number(), z.number()]).optional(),
    end: z.tuple([z.number(), z.number()]).optional(),
    text: z.string().max(500).optional(),
    dy: z.number().int().optional(),
    expect: selector.optional(),
    description: z.string(),
  }),
]);
export const profileSchema = z.strictObject({
  actions: z.record(safeName, recipe).default({}),
  required: z.array(z.string()).default([]),
  aliases: z.array(z.string().min(1)).default([]),
  deterministic: z.boolean().optional(),
  budgets: z
    .strictObject({
      steps: z.number().int().positive(),
      hosted: z.number().int().nonnegative(),
      minutes: z.number().positive(),
    })
    .optional(),
});
export const configSchema = z.strictObject({
  machine: z.enum(['mini', 'air']),
  listen: z
    .ipv4()
    .refine(
      (ip) =>
        /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
          ip,
        ),
      'expected private LAN, loopback or tailnet IPv4',
    ),
  port: z.number().int().min(1).max(65535),
  helper: z.string(),
  codex: z.string(),
  allowedApps: z.array(bundle).default([]),
  localInventory: z.boolean().optional(),
  conductorBundle: bundle.default('com.conductor.app'),
  mcp: z.strictObject({ command: z.string(), args: z.array(z.string()).default([]) }).optional(),
  profiles: z.record(safeName, profileSchema).default({}),
});
export type Config = z.infer<typeof configSchema>;
export type Recipe = z.infer<typeof recipe>;
export type Profile = z.infer<typeof profileSchema>;
export const settings = (): Config => configSchema.parse(JSON.parse(privateRead('worker.json')));
export function profile(c: Config, name: string): Profile {
  if (name === 'default') return { actions: {}, required: [], aliases: [] };
  const result = c.profiles[name];
  if (!Object.hasOwn(c.profiles, name)) throw Error('unknown profile');
  return result;
}
export function apps(c: Config, p: Profile): string[] {
  return [
    ...new Set([
      c.conductorBundle,
      ...c.allowedApps,
      'com.apple.finder',
      'com.apple.Terminal',
      'com.apple.systempreferences',
      'com.apple.Safari',
      'com.google.Chrome',
      'com.apple.TextEdit',
      ...Object.values(p.actions).flatMap((a) =>
        'app' in a ? [a.app] : a.kind === 'demo' ? ['works.terraform.computer-use'] : [],
      ),
    ]),
  ];
}
