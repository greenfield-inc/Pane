import { spawn, type ChildProcess } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { ChatPanelState } from '../../../../shared/types/chatTab';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../../core/runtime';
import { withLock } from '../../utils/mutex';
import { ConfigManager } from '../configManager';
import { prepareSessionWorkspace } from '../sessionWorkspace';
import { OrchestrationSessionStore } from '../orchestrationSessionStore';

import { PaneMcpEndpoint, setPaneMcpEndpoint } from '../paneMcpEndpoint';
import { TabListener } from '../tabListener';
import type { JsonObject } from '../../../../shared/validation/boundaryDecoder';
import { AgentChatLauncher, withoutPaneProfile } from './launch';

const bin = mkdtempSync(path.join(tmpdir(), 'pane-chat-launch-bin-'));

afterAll(() => rmSync(bin, { recursive: true, force: true }));
beforeEach(() => setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => new ConfigManager(), getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() }));
afterEach(() => resetPaneRuntimeForTests());

for (const [name, version] of [['claude', '2.1.400 (Claude Code)'], ['cursor-agent', '2026.11.01-abc1234'], ['opencode', '1.18.20']]) {
  // Any other launch records its arguments in ARGV_OUT and its input in STDIN_OUT (the chat adapter starting `claude`).
  writeFileSync(path.join(bin, name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nif [ "$1" = "auth" ]; then echo '{}'; exit 0; fi\n[ -n "$ARGV_OUT" ] && printf '%s\\n' "$@" >> "$ARGV_OUT"\nexec cat >>"\${STDIN_OUT:-/dev/null}"\n`, { mode: 0o700 });
}

const panel: ToolPanel = { id: 'p-1', sessionId: 's-1', type: 'chat', title: 'Chat', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
const launcher = new AgentChatLauncher({
  secrets: { apiKey: () => undefined }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) },
  findExecutable: name => (['claude', 'cursor-agent', 'opencode'].includes(name) ? path.join(bin, name) : null),
});
const resolve = (agent: string, launch: ChatPanelState['launch']) => launcher.resolve(panel, { agent, launch, cwd: bin, status: 'starting' });

describe.skipIf(process.platform === 'win32')('how a chat tab starts each kind of agent (D-13, D-16)', () => {
  it('runs an agent with ACP built in as its own CLI, with its full-access flag before the ACP command', async () => {
    const plain = await resolve('cursor', { kind: 'agent' });
    expect([plain.command.executable, ...plain.command.args]).toEqual([path.join(bin, 'cursor-agent'), 'acp']);
    expect(plain.command.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    const full = await resolve('cursor', { kind: 'agent', fullAccess: true });
    expect(full.command.args).toEqual(['--force', 'acp']);
    expect(full).not.toHaveProperty('approveOnce');
  });

  it('has Pane answer approvals for an agent with no full-access switch of its own', async () => {
    const full = await resolve('opencode', { kind: 'agent', fullAccess: true });
    expect(full.command.args).toEqual(['acp']);
    expect(full.approveOnce).toBe(true);
    expect(await resolve('opencode', { kind: 'agent' })).not.toHaveProperty('approveOnce');
  });

  it('runs an adapter agent through Pane\'s bundled adapter, pointed at the person\'s CLI, with full access as its mode', async () => {
    const full = await resolve('claude', { kind: 'agent', fullAccess: true });
    expect(full.command.executable).toBe(process.execPath);
    expect(full.command.args[0]).toMatch(/claude-agent-acp[/\\]dist[/\\]index\.js$/);
    expect(full.command.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_EXECUTABLE: path.join(bin, 'claude') });
    expect(full.mode).toBe('bypassPermissions');
  });

  it("gives Claude Pane's tools over HTTP with the tab's token only in its environment, never on claude's command line (D-32)", async () => {
    const listener = new TabListener();
    await listener.start();
    const endpoint = new PaneMcpEndpoint({ load: () => import('../../../../packages/runpane/src/mcpHttp'), cli: () => undefined, settings: () => ({ enabled: true }), listener });
    endpoint.attach();
    setPaneMcpEndpoint(endpoint);
    const argvFile = path.join(bin, 'claude-argv.txt');
    const stdinFile = path.join(bin, 'claude-stdin.txt');
    let adapter: ChildProcess | undefined;
    try {
      const claude = await resolve('claude', { kind: 'agent' });
      const token = claude.command.env.PANE_MCP_TOKEN;
      expect(token).toMatch(/^\S{40,}$/);
      expect(claude.command.env.PANE_MCP_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(claude.mcpServers).toEqual([{ type: 'http', name: 'pane', url: '${PANE_MCP_URL}', headers: [{ name: 'Authorization', value: 'Bearer ${PANE_MCP_TOKEN}' }] }]);
      // The Claude plugin's own `pane` server is hidden, so the chat sees one Pane server.
      expect(claude.meta).toEqual({ claudeCode: { options: { settings: { deniedMcpServers: [{ serverName: 'plugin:pane:pane' }] } } } });

      // Pane's bundled adapter hands MCP servers to `claude`; neither its command line (which any local user can read)
      // nor what it sends over stdin holds the token itself.
      adapter = spawn(claude.command.executable, claude.command.args, { cwd: bin, env: { ...claude.command.env, ARGV_OUT: argvFile, STDIN_OUT: stdinFile }, stdio: ['pipe', 'ignore', 'ignore'] });
      const send = (id: number, method: string, params: JsonObject) => adapter?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
      send(2, 'session/new', { cwd: bin, mcpServers: claude.mcpServers, _meta: claude.meta ?? {} });
      const deadline = Date.now() + 20_000;
      while (!(existsSync(stdinFile) && readFileSync(stdinFile, 'utf8').includes('"mcpServers"'))) {
        if (Date.now() > deadline) throw new Error('the adapter never started claude');
        await new Promise(resolveWait => setTimeout(resolveWait, 100));
      }
      const argv = readFileSync(argvFile, 'utf8');
      const stdin = readFileSync(stdinFile, 'utf8');
      expect(stdin).toContain('Bearer ${PANE_MCP_TOKEN}');
      expect(stdin).toContain('plugin:pane:pane');
      expect(argv).not.toContain(token);
      expect(stdin).not.toContain(token);

      expect((await resolve('cursor', { kind: 'agent' })).mcpServers).toBeUndefined();
    } finally {
      adapter?.kill();
      setPaneMcpEndpoint(undefined);
      endpoint.detachAll();
      await listener.stop();
    }
  });

  it('refuses an agent the host has neither configured nor installed, saying where to install agents', async () => {
    await expect(resolve('gemini', { kind: 'agent' })).rejects.toMatchObject({ code: 'CHAT_AGENT_NOT_INSTALLED', next: expect.stringContaining('Settings > Agents') });
  });
});

// T-63's Profiles switch: a Session tab saved with pane/<agent> while it was on starts the agent on its own once it is off.
describe('a plain profile tab with Profiles off', () => {
  const state = (launch: ChatPanelState['launch'], agent = 'claude'): ChatPanelState => ({ agent, launch, cwd: bin, status: 'starting' });
  it('starts the agent on its own, with the access it had, only while Profiles is off', () => {
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'pane/claude', fullAccess: true }), () => false).launch).toEqual({ kind: 'agent', fullAccess: true });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'pane/codex' }, 'codex'), () => false).launch).toEqual({ kind: 'agent' });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'pane/claude' }), () => true).launch).toEqual({ kind: 'profile', profile: 'pane/claude' });
    // Any other profile, or a plain profile for another agent, is left for Agent Farm, as on main.
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'greenfield/orchestrator' }), () => false).launch).toEqual({ kind: 'profile', profile: 'greenfield/orchestrator' });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'pane/codex' }), () => false).launch).toEqual({ kind: 'profile', profile: 'pane/codex' });
  });

  // Review F-2: a Session's own named profile, which Pane chose, also falls back while Profiles is off.
  it("starts a Session's own named profile's agent on its own while Profiles is off, but keeps a launch command's", () => {
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true }), () => false).launch).toEqual({ kind: 'agent' });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true, fullAccess: true }), () => false).launch).toEqual({ kind: 'agent', fullAccess: true });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true }), () => true).launch).toEqual({ kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true });
    expect(withoutPaneProfile(state({ kind: 'profile', profile: 'team/legacy', args: { review: 'on' } }), () => false).launch).toEqual({ kind: 'profile', profile: 'team/legacy', args: { review: 'on' } });
  });

  // D-510: a Session that started through Agent Farm keeps it, so Codex still finds its conversation.
  it('keeps the profile of a Session that started through Agent Farm while Profiles is off', () => {
    const kept = { kind: 'profile', profile: 'pane/codex', fromSession: true, keepsAgentFarm: true } as const;
    expect(withoutPaneProfile(state(kept, 'codex'), () => false).launch).toEqual(kept);
  });
});

describe('a Codex chat in a Session', () => {
  const limitOf = async (sessionId: string, launch: ChatPanelState['launch'], extra: Partial<ChatPanelState> = {}) => {
    // Node itself stands in for the installed Codex: it answers --version with a high enough version.
    const codex = new AgentChatLauncher({
      secrets: { apiKey: () => undefined }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) },
      findExecutable: () => process.execPath, profilesOn: () => true,
      profiles: { resolve: async () => ({ command: { executable: 'codex', args: [], cwd: bin, env: { CODEX_CONFIG: '{"model":"m"}' } } }) },
    });
    const resolved = await codex.resolve({ ...panel, sessionId }, { agent: 'codex', launch, cwd: bin, status: 'starting', ...extra });
    return JSON.parse(resolved.command.env.CODEX_CONFIG ?? '{}');
  };

  it('reads the Session\'s whole AGENTS.md, for its own agent and for a tab beside it', async () => {
    expect(await limitOf('__orchestration_session_1__', { kind: 'agent' })).toEqual({ project_doc_max_bytes: 2147483647 });
    expect(await limitOf('__orchestration_session_1__', { kind: 'profile', profile: 'pane/codex' })).toEqual({ model: 'm', project_doc_max_bytes: 2147483647 });
    expect(await limitOf('__orchestration_session_1__', { kind: 'profile', profile: 'pane/codex' }, { orchestrationSessionId: 's' })).toEqual({ model: 'm', project_doc_max_bytes: 2147483647 });
  });

  it('keeps Codex\'s own limit in an ordinary Pane', async () => {
    expect(await limitOf('s-1', { kind: 'agent' })).toEqual({});
    expect(await limitOf('s-1', { kind: 'profile', profile: 'pane/codex' })).toEqual({ model: 'm' });
  });
});

describe.skipIf(process.platform === 'win32')('a chat on a Codex profile whose conversation came with a moved Session', () => {
  it('starts with the conversation in the folder that profile reads', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pane-chat-codex-'));
    const id = '11111111-2222-4333-8444-555555555555';
    const rollout = `sessions/2026/12/23/rollout-2026-12-23T10-00-00-${id}.jsonl`;
    const profileHome = path.join(home, '.cache/agent-farm/native-proof/0123456789abcdef01234567');
    mkdirSync(profileHome, { recursive: true });
    // The move files it in the agent's own store.
    mkdirSync(path.dirname(path.join(home, '.codex', rollout)), { recursive: true });
    writeFileSync(path.join(home, '.codex', rollout), '{"turn":1}\n');
    const profileLauncher = new AgentChatLauncher({
      secrets: { apiKey: () => undefined }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) },
      findExecutable: () => path.join(bin, 'claude'),
      profiles: { resolve: async () => ({ command: { executable: 'codex', args: [], cwd: bin, env: { HOME: home, CODEX_HOME: profileHome, AGENT_FARM_NATIVE_CODEX_HOME: path.join(home, '.codex') } } }) },
      profilesOn: () => true,
    });
    try {
      await profileLauncher.resolve(panel, { agent: 'codex', launch: { kind: 'profile', profile: 'pane/codex' }, cwd: bin, status: 'starting', acpSessionId: id });
      expect(readFileSync(path.join(profileHome, rollout), 'utf8')).toBe('{"turn":1}\n');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe.skipIf(process.platform === 'win32')("a Session's chat that starts without Agent Farm (review F-2)", () => {
  const sessionLauncher = (on: boolean, cleared: string[]) => new AgentChatLauncher({
    secrets: { apiKey: () => undefined }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) },
    findExecutable: name => (['claude', 'opencode'].includes(name) ? path.join(bin, name) : null),
    profiles: { resolve: async () => { throw new Error('Agent Farm must not run'); } },
    profilesOn: () => on, clearSessionProfile: folder => cleared.push(folder),
  });
  const sessionState = (agent: string, launch: ChatPanelState['launch']): ChatPanelState => ({ agent, launch, cwd: bin, status: 'starting', orchestrationSessionId: 'o-1', sessionFolder: bin });

  it('reads the committed workflow when a chat launches during a Session update', async () => {
    const root = path.join(bin, 'restart');
    vi.stubEnv('PANE_DIR', root);
    try {
      const cwd = prepareSessionWorkspace('o-1', 'Old behavior');
      const store = new OrchestrationSessionStore(path.join(root, 'orchestration-sessions.json'));
      const launch = await withLock('orchestration-sessions', () => {
        // An agent change starts its new chat before the Session manager commits the update.
        const starting = sessionLauncher(false, []).resolve(panel, { ...sessionState('claude', { kind: 'agent' }), cwd, sessionFolder: cwd });
        store.write({ version: 1, sessions: [{
          id: 'o-1', name: 'Restart', agent: 'claude', internalSessionId: panel.sessionId,
          panelIds: { claude: panel.id, codex: 'codex', cursor: 'cursor', opencode: 'opencode', pi: 'pi', agy: 'agy' },
          instructionMode: 'custom', profile: 'Follow the release guide',
          goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
          associations: [], activity: [], revision: 2, createdAt: '2026-10-01', updatedAt: '2026-10-02',
        }] });
        return { starting };
      });
      await launch.starting;
      const text = readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8');
      expect(text).toContain('Follow the release guide');
      expect(text).not.toContain('pane-orchestrator');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("starts a named-profile Session's agent directly and takes its profile out of the folder once Profiles is off", async () => {
    const cleared: string[] = [];
    const launch = await sessionLauncher(false, cleared).resolve(panel, sessionState('claude', { kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true }));
    expect(launch.command.args[0]).toMatch(/claude-agent-acp/);
    expect(cleared).toEqual([bin]);
  });

  it('takes the profile out when a Session switches to a direct agent while Profiles is on', async () => {
    const cleared: string[] = [];
    await sessionLauncher(true, cleared).resolve(panel, sessionState('opencode', { kind: 'agent' }));
    expect(cleared).toEqual([bin]);
  });

  it('leaves the profile to Agent Farm while Profiles is on, and a tab outside a Session alone', async () => {
    const cleared: string[] = [];
    await expect(sessionLauncher(true, cleared).resolve(panel, sessionState('claude', { kind: 'profile', profile: 'greenfield/orchestrator', fromSession: true }))).rejects.toThrow('Agent Farm must not run');
    await sessionLauncher(false, cleared).resolve(panel, { agent: 'claude', launch: { kind: 'agent' }, cwd: bin, status: 'starting' });
    expect(cleared).toEqual([]);
  });

  it('runs a Session that started through Agent Farm through it with Profiles off, and keeps its profile in the folder (D-510)', async () => {
    const cleared: string[] = [];
    await expect(sessionLauncher(false, cleared).resolve(panel, sessionState('claude', { kind: 'profile', profile: 'pane/claude', fromSession: true, keepsAgentFarm: true }))).rejects.toThrow('Agent Farm must not run');
    expect(cleared).toEqual([]);
  });
});
