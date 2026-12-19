import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const loginwindow = '/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow';
const subsystem = 'com.apple.loginwindow.logging';
export const lockLookbackMs = 2_000; // CGSession also polls once a second.

export type LockObservation = { seq: number; observedAt: number; since: number };
export type LockReason = { symbol: string; loggedAt: number; pid: number };

export function matchLockReason(
  output: string,
  pid: number,
  observation: LockObservation,
): LockReason | undefined {
  let found: LockReason | undefined;
  let foundTimestamp: string | undefined;
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (
      row?.processImagePath !== loginwindow ||
      row.processID !== pid ||
      row.subsystem !== subsystem
    )
      continue;
    const match =
      typeof row.eventMessage === 'string' &&
      row.eventMessage.match(
        /^-\[LWScreenLock startScreenLock:\]\s*\|\s*entered (kLWLock[A-Z][A-Za-z0-9]{0,79})\s+\(\d+\)\s*$/,
      );
    if (
      !match ||
      typeof row.timestamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{4})$/.test(row.timestamp)
    )
      continue;
    const stamp = row.timestamp
      .replace(' ', 'T')
      .replace(/(\.\d{3})\d+/, '$1')
      .replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
    const loggedAt = Date.parse(stamp);
    if (
      !Number.isFinite(loggedAt) ||
      loggedAt > observation.observedAt ||
      loggedAt < Math.max(observation.since, observation.observedAt - lockLookbackMs)
    )
      continue;
    if (found && (found.symbol !== match[1] || row.timestamp !== foundTimestamp)) return undefined;
    foundTimestamp = row.timestamp;
    found = { symbol: match[1], loggedAt, pid };
  }
  return found;
}

type Read = (path: string, args: string[]) => Promise<string>;
const read: Read = async (path, args) =>
  (
    await execute(path, args, {
      encoding: 'utf8',
      timeout: 4_000,
      maxBuffer: 1_048_576,
      env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    })
  ).stdout;
const utcSecond = (ms: number) =>
  new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + '+0000';

export async function loginwindowReason(
  observation: LockObservation,
  probe: Read = read,
): Promise<LockReason | undefined> {
  // loginwindow runs as root. Match the creator of *this user's* Aqua session
  // so a simultaneous lock in another login session cannot supply the cause.
  try {
    const domain = await probe('/bin/launchctl', ['print', 'gui/' + process.getuid!()]);
    const creator = domain.match(/^\tcreator = loginwindow\[(\d+)\]\s*$/m);
    if (!creator) return undefined;
    const pid = Number(creator[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
    const predicate =
      'subsystem == "com.apple.loginwindow.logging" AND eventMessage CONTAINS "entered kLWLock"';
    const rows = await probe('/usr/bin/log', [
      'show',
      '--info',
      '--style',
      'ndjson',
      '--timezone',
      'UTC',
      '--start',
      utcSecond(Math.max(observation.since, observation.observedAt - lockLookbackMs)),
      '--end',
      utcSecond(observation.observedAt + 1000),
      '--process',
      String(pid),
      '--predicate',
      predicate,
    ]);
    return matchLockReason(rows, pid, observation);
  } catch {
    // Access restrictions, retention and timeouts leave the plain lock reason intact.
    return undefined;
  }
}
