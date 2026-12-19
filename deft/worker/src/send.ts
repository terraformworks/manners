import { z } from 'zod';
import type { Recipe } from './settings.ts';
import type { Native, View } from './native.ts';
import { setTimeout as sleep } from 'node:timers/promises';

export const messageOrder = z.strictObject({
  operation: z.literal('send-one'),
  app: z.string().min(1),
  recipient: z
    .string()
    .min(1)
    .max(512)
    .refine((v) => !/[;,\r\n]/.test(v), 'one direct recipient required'),
  text: z.string().min(1).max(12000),
});
export type MessageOrder = z.infer<typeof messageOrder>;
type Binding = Extract<Recipe, { kind: 'send' }>;
export type Envelope = {
  app: string;
  service: string;
  origin: string;
  account: string;
  recipient: string;
  text: string;
  instance: string;
  window: number;
  count: number;
  subject?: string;
  sentIDs?: string[];
};
export function orderFrom(request: string): MessageOrder | undefined {
  try {
    return messageOrder.parse(JSON.parse(request));
  } catch {
    return undefined;
  }
}
export function sameEnvelope(a: Envelope, b: Envelope) {
  return (
    a.subject === b.subject &&
    JSON.stringify(a.sentIDs) === JSON.stringify(b.sentIDs) &&
    a.app === b.app &&
    a.service === b.service &&
    a.origin === b.origin &&
    a.account === b.account &&
    a.recipient === b.recipient &&
    a.text === b.text &&
    a.instance === b.instance &&
    a.window === b.window &&
    a.count === b.count
  );
}
export async function readEnvelope(
  native: Native,
  binding: Binding,
  order: MessageOrder,
  view: View,
): Promise<Envelope> {
  if (!view.snapshot || view.app !== binding.app || order.app !== binding.service)
    throw Error('wrong message surface');
  const e = await native.call<Envelope>('messagePreview', {
    binding,
    order,
    snapshot: view.snapshot,
  });
  if (
    e.app !== binding.app ||
    e.service !== binding.service ||
    e.origin !== (binding.origin ?? '') ||
    e.account !== binding.ownerAccount ||
    e.recipient !== order.recipient ||
    e.text !== order.text ||
    !e.instance ||
    !e.window ||
    !Number.isSafeInteger(e.count) ||
    e.count < 0
  )
    throw Error('prepared message differs from the requested account, recipient or exact body');
  return e;
}
export async function sendOnce(
  native: Native,
  binding: Binding,
  order: MessageOrder,
  signed: Envelope,
  guard: (primitive?: string) => Promise<void>,
  signal: AbortSignal,
) {
  await guard();
  const now = await native.call<View>('observe');
  const live = await readEnvelope(native, binding, order, now);
  if (!sameEnvelope(live, signed))
    throw Error('approved message changed; new authorization required');
  await guard();
  // Native code resolves every operand once more in the final dispatch section.
  let watch = await native.call<Record<string, unknown>>('watch');
  await native.call('act', {
    op: 'sendMessage',
    app: binding.app,
    binding,
    order,
    envelope: signed,
    snapshot: now.snapshot,
  });
  const deadline = performance.now() + 15_000;
  do {
    await guard();
    const result = await native.call<{ sent: boolean }>('messageResult', {
      binding,
      order,
      envelope: signed,
    });
    if (result.sent)
      return {
        app: signed.app,
        service: signed.service,
        recipient: signed.recipient,
        text: signed.text,
        account: signed.account,
        sent: true,
      };
    watch = await native.call<Record<string, unknown>>('awaitChange', { ...watch, timeoutMs: 250 });
  } while (performance.now() < deadline);
  throw Error('sent state uncertain; do not resend');
}
