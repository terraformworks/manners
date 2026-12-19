// Keep provider diagnostics separate from parsing failures. Run IDs and arguments
// for privileged writes stay in the action journal; never log authentication URLs.
export class RecipeCLIError extends Error {
  readonly commandName: string;
  readonly exitCode: number;
  readonly source: 'stdout' | 'stderr';
  readonly firstLine: string;
  constructor(
    commandName: string,
    exitCode: number,
    source: 'stdout' | 'stderr',
    firstLine: string,
    reason: string,
  ) {
    super(commandName + ' ' + reason + ' (exit ' + exitCode + ', ' + source + '): ' + firstLine);
    this.name = 'RecipeCLIError';
    this.commandName = commandName;
    this.exitCode = exitCode;
    this.source = source;
    this.firstLine = firstLine;
  }
}
type Result = { code: number; stdout: string; stderr: string };
function failure(command: string, r: Result, reason: string, prefer: 'stdout' | 'stderr') {
  const source = r[prefer].trim() ? prefer : prefer === 'stderr' ? 'stdout' : 'stderr';
  const line = r[source].split(/\r?\n/).find((l) => l.trim()) ?? '(empty output)';
  return new RecipeCLIError(
    command,
    r.code,
    source,
    line
      .slice(0, 512)
      .replace(/https:\/\/login\.tailscale\.com\/[^\s]+/gi, '[private authorization URL]'),
    reason,
  );
}
export function checkedText(command: string, r: Result) {
  if (r.code !== 0) throw failure(command, r, 'failed', 'stderr');
  const error =
    /^(?:The Tailscale GUI failed to start|Error\b|failed\b|access denied|unknown subcommand)/im;
  if (error.test(r.stderr)) throw failure(command, r, 'reported an error', 'stderr');
  if (error.test(r.stdout)) throw failure(command, r, 'reported an error', 'stdout');
  return r.stdout;
}
export function checkedJSON(command: string, r: Result) {
  const raw = checkedText(command, r);
  try {
    return JSON.parse(raw);
  } catch {
    throw failure(command, r, 'did not return JSON', raw.trim() ? 'stdout' : 'stderr');
  }
}
export function checkedProfileList(command: string, r: Result) {
  const raw = checkedText(command, r),
    [header, ...lines] = raw.trim().split(/\r?\n/);
  if (!/^ID\s+Tailnet\s+Account\s*$/i.test(header))
    throw failure(command, r, 'returned an unexpected table', 'stdout');
  return lines
    .filter((l) => l.trim())
    .map((l) => {
      const parts = l.trim().split(/\t+| {2,}/);
      if (parts.length !== 3)
        throw new RecipeCLIError(
          command,
          r.code,
          'stdout',
          l.slice(0, 512),
          'returned a malformed profile',
        );
      return { id: parts[0], tailnet: parts[1], account: parts[2].replace(/\*$/, '') };
    });
}
