import { verify } from 'node:crypto';
import { z } from 'zod';
import { digest } from './journal.ts';
import type { Profile } from './settings.ts';

export const ticket = z.strictObject({
  v: z.literal(1),
  machine: z.enum(['mini', 'air']),
  origin: z.enum(['owner-turn', 'owner-started-job']),
  turn: z.string().min(1).max(160),
  key: z.string().min(1).max(128),
  requestHash: z.string().length(64),
  profile: z.string(),
  profileHash: z.string().length(64),
  until: z.number().int(),
  allow: z.array(z.string()).min(1).max(400),
  apps: z.array(z.string()).max(100),
  proofRequired: z.array(z.string()).max(400),
});
export type Pass = z.infer<typeof ticket>;
export interface VisionKeys {
  token: string;
  access: string;
  exit: string;
  proof?: string;
}
export function openPass(
  encoded: string,
  signature: string,
  keys: VisionKeys,
  request: string,
  profileName: string,
  profile: Profile,
  key: string,
  machine: string,
  now: number,
): Pass {
  const bytes = Buffer.from(encoded, 'base64url');
  if (!verify(null, bytes, keys.access, Buffer.from(signature, 'base64')))
    throw Error('invalid Vision access signature');
  const pass = ticket.parse(JSON.parse(bytes.toString()));
  if (
    pass.key !== key ||
    pass.profile !== profileName ||
    pass.profileHash !== digest(JSON.stringify(profile)) ||
    pass.machine !== machine ||
    pass.requestHash !== digest(request) ||
    pass.until <= now
  )
    throw Error('Vision pass does not match this task');
  return pass;
}
