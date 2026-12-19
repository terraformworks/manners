import { usage } from './budget.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Config, Recipe } from './settings.ts';
import { runTest } from './coding.ts';
import { within } from './files.ts';
import { run } from './process.ts';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseTOML } from 'smol-toml';
type Row = Record<string, any>;
export function isolatedPolicy(policy: Row, effective: Row | undefined): boolean {
  const name = effective?.defaultPermissions;
  const active = typeof name === 'string' && policy.permissions?.[name];
  const fs = active?.filesystem;
  const allowed = Object.entries(effective?.allowedPermissionProfiles ?? {}).filter(
    ([, enabled]) => enabled === true,
  );
  return Boolean(
    active &&
      !active.extends &&
      !active.workspace_roots &&
      fs &&
      Object.keys(fs).every((path) => [':minimal', ':workspace_roots'].includes(path)) &&
      fs[':workspace_roots'] === 'write' &&
      (!fs[':minimal'] || fs[':minimal'] === 'read') &&
      active.network?.enabled === false &&
      policy.mcp_servers &&
      Object.keys(policy.mcp_servers).length === 0 &&
      allowed.length === 1 &&
      allowed[0][0] === name &&
      effective?.allowBrowserAndComputerUse === false &&
      effective?.allowRemoteControl === false &&
      effective?.allowedApprovalPolicies?.join() === 'never' &&
      effective?.allowedWebSearchModes?.join() === 'disabled' &&
      [
        'apps',
        'plugins',
        'hooks',
        'computer_use',
        'browser_use',
        'browser_use_external',
        'in_app_browser',
        'multi_agent_v2',
      ].every((flag) => effective?.featureRequirements?.[flag] === false),
  );
}
export class Conductor {
  client = new Client({ name: 'terraform-computer-use', version: '0.1.0' });
  async connect(cfg: NonNullable<Config['mcp']>) {
    await this.client.connect(
      new StdioClientTransport({ command: cfg.command, args: cfg.args, stderr: 'ignore' }),
    );
  }
  async discover(codex: string) {
    const result = await run(codex, ['mcp', 'get', 'conductor', '--json'], { timeout: 5000 });
    if (result.code) return false;
    const entry = JSON.parse(result.stdout),
      transport = entry.transport;
    if (entry.enabled === false || !transport) return false;
    if (transport.type === 'stdio' && typeof transport.command === 'string') {
      await this.client.connect(
        new StdioClientTransport({
          command: transport.command,
          args: transport.args ?? [],
          env: transport.env ?? {},
          stderr: 'ignore',
        }),
      );
      return true;
    }
    if (transport.type === 'streamable_http') {
      const url = new URL(transport.url);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return false;
      const headers: Record<string, string> = { ...transport.http_headers };
      const auth = transport.bearer_token_env_var && process.env[transport.bearer_token_env_var];
      if (auth) headers.Authorization = 'Bearer ' + auth;
      await this.client.connect(
        new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
      );
      return true;
    }
    return false;
  }
  async call(name: string, args: Row, signal?: AbortSignal): Promise<Row> {
    signal?.throwIfAborted();
    const result = await this.client.callTool({ name, arguments: args }, undefined, {
      signal,
      timeout: 20_000,
    });
    if (result.isError) throw Error('Conductor ' + name + ' failed');
    if (result.structuredContent) return result.structuredContent as Row;
    const first = Array.isArray(result.content) && result.content.find((c) => c?.type === 'text');
    if (!first || first.type !== 'text') throw Error('missing Conductor result');
    return JSON.parse(first.text);
  }
  async pages(tool: string, field: string, args: Row, signal: AbortSignal) {
    const rows = new Map<string, Row>(),
      seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.call(tool, { ...args, ...(cursor ? { cursor } : {}) }, signal);
      if (!Array.isArray(page.items ?? page[field])) throw Error('unexpected Conductor page');
      for (const row of page.items ?? page[field]) rows.set(row.id, row);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw Error('Conductor pagination stalled');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return [...rows.values()];
  }
  async list(signal: AbortSignal) {
    const repos = await this.pages('ListRepositories', 'repositories', {}, signal);
    if (!repos.length) return [];
    const workspaces = await this.pages(
      'ListWorkspaces',
      'workspaces',
      {
        filter: { repositoryIds: repos.map((r) => r.id) },
        sort: { field: 'createdAt', direction: 'asc' },
      },
      signal,
    );
    return workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      repo: repos.find((r) => r.id === w.repositoryId)?.name ?? w.repositoryId,
      state: w.state,
    }));
  }
  async create(
    r: Extract<Recipe, { kind: 'workspace' }>,
    signal: AbortSignal,
    track: (w: string, s: string) => void,
    guard: (primitive?: string) => Promise<void>,
  ) {
    const policyPath = '/etc/codex/requirements.toml';
    try {
      const policy = statSync(policyPath);
      if (policy.uid !== 0 || (policy.mode & 0o022) !== 0) throw Error();
      const bundle = join(homedir(), 'Library/Application Support/com.conductor.app/bin/codex');
      const result = await run(bundle, ['app-server', '--print-startup-config'], { signal });
      const req = JSON.parse(result.stdout).configRequirements?.requirements;
      if (!isolatedPolicy(parseTOML(readFileSync(policyPath, 'utf8')), req)) throw Error();
    } catch {
      throw Error('Conductor coding requires the dedicated worker Codex policy; see SETUP.md');
    }
    const identity = await this.call('WhoAmI', {}, signal);
    if (identity.repository?.id !== r.repositoryId)
      throw Error('local MCP must be scoped to the configured pilot repository');
    const settings = await this.call('GetRepositorySettings', {}, signal);
    if (!settings.setupScript || (settings.setupScript.value ?? '').trim())
      throw Error('Conductor repository setup script must be empty for this pilot');
    await guard();
    const before = await runTest(r.baseline, r.test, signal);
    if (before.exit === 0) throw Error('pilot baseline test already passes');
    const workspaceId = randomUUID(),
      sessionId = randomUUID(),
      messageId = randomUUID();
    const meter = usage.getStore();
    meter?.reserve('hosted', {
      kind: 'nested-session',
      model: 'codex',
      usage: 'unknown',
      workspaceId,
      sessionId,
    });
    meter?.metric({
      stage: 'nested-session',
      workspaceId,
      sessionId,
      usage: null,
      model: 'codex',
      apiSpendUsd: 0,
    });
    track(workspaceId, sessionId);
    await guard('conductor.createWorkspace');
    await this.call(
      'CreateWorkspace',
      {
        workspaceId,
        repositoryId: r.repositoryId,
        firstSession: { agent: 'codex', sessionId, messageId, message: r.instruction },
      },
      signal,
    );
    let lastActivity = Date.now(),
      lastIndex = -1;
    for (;;) {
      await sleep(2500, undefined, { signal });
      await guard();
      const reply = await this.call('GetWorkspaces', { ids: [workspaceId] }, signal);
      const w = reply.items?.find((item: Row) => item.id === workspaceId);
      if (!w || w.state === 'failed') throw Error('Conductor workspace missing or failed');
      const sessions = await this.call('GetSessions', { ids: [sessionId] }, signal);
      const session = sessions.items?.find((item: Row) => item.id === sessionId);
      if (session?.state === 'waiting_for_user' || session?.state === 'error')
        throw Error('coding session ' + session.state);
      const history = await this.call(
        'ListSessionMessages',
        { sessionId, sort: { field: 'index', direction: 'desc' }, limit: 10 },
        signal,
      );
      if (typeof history.lastIndex === 'number' && history.lastIndex !== lastIndex) {
        lastActivity = Date.now();
        lastIndex = history.lastIndex;
      }
      if (Date.now() - lastActivity > 15 * 60_000)
        throw Error('coding session made no observed progress for 15 minutes');
      if (w.repositoryId !== r.repositoryId || (session && session.workspaceId !== workspaceId))
        throw Error('Conductor identity mismatch');
      if (w.state !== 'ready' || session?.state !== 'idle') continue;
      if (
        !Array.isArray(history.items ?? history.messages) ||
        !(history.items ?? history.messages).length
      )
        continue;
      const location = w.path ?? w.directory ?? w.repositoryPaths?.[0]?.directory;
      if (typeof location !== 'string')
        throw Error('Conductor did not return a verifiable workspace path');
      const root = within(r.root, location);
      await guard();
      for (const name of r.verifierFiles) {
        if (
          !readFileSync(within(r.baseline, join(r.baseline, name))).equals(
            readFileSync(within(root, join(root, name))),
          )
        )
          throw Error('independent verification program was changed');
      }
      const test = await runTest(root, r.test, signal);
      if (test.exit) throw Error('workspace test failed: ' + test.output);
      const diff = await runTest(
        root,
        [
          '/usr/bin/diff',
          '-ru',
          '-x',
          '.git',
          '-x',
          '.context',
          '-x',
          'node_modules',
          '-x',
          '.env*',
          r.baseline,
          root,
        ],
        signal,
        [r.baseline],
      );
      if (diff.exit !== 1)
        throw Error('could not establish workspace changes against the baseline');
      return {
        workspaceId,
        sessionId,
        before,
        test,
        changes: diff.output,
        historyIndex: history.lastIndex,
      };
    }
  }
  async cancel(sessionId: string) {
    await this.call('CancelSessions', { ids: [sessionId] });
    const state = (await this.call('GetSessions', { ids: [sessionId] })).items?.find(
      (s: Row) => s.id === sessionId,
    )?.state;
    if (state !== 'idle') throw Error('child cancellation unconfirmed: ' + sessionId);
  }
}
