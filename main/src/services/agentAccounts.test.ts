import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountChoices, AccountId } from '../../../shared/types/agentAccounts';
import type { ToolPanel } from '../../../shared/types/panels';
import type { PtyHostSpawnOpts } from '../ptyHost/types';
import { resetPaneRuntimeForTests, setPaneRuntime, type PtyHandleLike, type PtyHostRuntime } from '../core/runtime';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { panelManager as panelManagerMock } from '../test/setup';
import type { AppConfig } from '../types/config';
import { accountEnv, addedAccountReady, accountFolder, accountShellPrefix, accountsLeftBehind, carryOverClaudeAnswers, forgetAccountStatus, listAccounts, prepareAccountFolder, readAccountStatus, readClaudeStatus, readClaudeUsage, readCodexStatus, requireTabAccount, signedOutAccount } from './agentAccounts';
import { ArchiveProcessTracker } from './archiveProcessTracker';
import { AgentChatLauncher, type ChatAgentEnv } from './chatTabs/launch';
import { ConfigManager } from './configManager';
import { sessionGroupStore } from './sessionGroups';
import { databaseService } from './database';
import { memorySecretStore } from '../test/memorySecretStore';
import { FakeKeychain } from '../test/fakeKeychain';
import { ProjectEnvService } from './projectEnvVars';
import { TerminalPanelManager } from './terminalPanelManager';

const WORK: AccountId = 'claude/work';
const SIDE: AccountId = 'claude/side-project';
const TEAM: AccountId = 'codex/team';

/** Stand-ins for the vendors' tools: signed in when the folder they are pointed at holds a `signed-in` file. */
const CLAUDE = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.400 (Claude Code)"; exit 0; fi
if [ "$2" = "/usage" ]; then echo asked >> "$CLAUDE_CONFIG_DIR/asked"; cat "$CLAUDE_CONFIG_DIR/usage.json"; exit 0; fi
dir="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ -n "$ANTHROPIC_API_KEY" ]; then echo '{"loggedIn":true,"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}'
elif grep -qs apiKeyHelper .claude/settings.json; then echo '{"loggedIn":true,"authMethod":"api_key_helper"}'
elif [ -f "$dir/signed-in" ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","configDirectory":"%s"}' "$dir"
else echo '{"loggedIn":false,"authMethod":"none"}'; exit 1; fi
`;
const CODEX_LIMITS = {
  codex: { limitId: 'codex', secondary: { usedPercent: 59, windowDurationMins: 10_080, resetsAt: Date.parse('2026-12-28T17:00:00.000Z') / 1000 } },
  codex_other: { limitId: 'codex_other', limitName: 'Other', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null } },
};
const CODEX = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 0.166.0"; exit 0; fi
if [ "$1" = "app-server" ]; then echo asked >> "$HOME/asked"; while read -r line; do case "$line" in
  *'"id":1'*) echo '{"id":1,"result":{}}';;
  *account/read*) echo '{"id":2,"result":{"account":{"type":"chatgpt","email":"sam@team.example","planType":"plus"}}}';;
  *rateLimits*) echo '{"id":3,"result":${JSON.stringify({ rateLimits: CODEX_LIMITS.codex, rateLimitsByLimitId: CODEX_LIMITS })}}';;
esac; done; exit 0; fi
if [ -f "\${CODEX_HOME:-$HOME/.codex}/signed-in" ]; then echo "Logged in using ChatGPT" >&2; else echo "Not logged in" >&2; exit 1; fi
`;

// One folder for the whole file: Pane reads the shell's PATH once.
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-accounts-bin-'));
fs.writeFileSync(path.join(bin, 'claude'), CLAUDE, { mode: 0o700 });
fs.writeFileSync(path.join(bin, 'codex'), CODEX, { mode: 0o700 });
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

class FakePtyHost implements PtyHostRuntime {
  readonly spawnOptions: PtyHostSpawnOpts[] = [];
  async spawn(opts: PtyHostSpawnOpts) { this.spawnOptions.push(opts); return { ptyId: `pty-${this.spawnOptions.length}`, pid: 4242 }; }
  async write() {}
  async resize() {}
  async kill() {}
  async ack() {}
  async pause() {}
  async resume() {}
  getHandle(): PtyHandleLike {
    return { pid: 4242, onData: () => ({ dispose: () => undefined }), onExit: () => ({ dispose: () => undefined }), write: async () => {}, resize: async () => {}, kill: async () => {}, pause: async () => {}, resume: async () => {} };
  }
}

describe.skipIf(process.platform === 'win32')('the account an agent starts on', () => {
  let root: string;
  let ptyHost: FakePtyHost;
  let config: AppConfig;
  let sessions: object[];
  let managers: TerminalPanelManager[];

  beforeEach(() => {
    vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-accounts-'));
    for (const folder of ['home/.claude/skills', 'home/.codex', 'pane']) fs.mkdirSync(path.join(root, folder), { recursive: true });
    // The person's shell puts the stand-ins first, as it does their own tools.
    fs.writeFileSync(path.join(root, 'home', '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
    fs.writeFileSync(path.join(root, 'home', '.claude', 'settings.json'), '{"model":"opus"}');
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('PANE_DIR', path.join(root, 'pane'));
    vi.stubEnv('SHELL', '/bin/bash');
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ANTHROPIC_API_KEY']) vi.stubEnv(name, undefined);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const configManager = new ConfigManager();
    config = { ...configManager.getConfig(), preferredShell: 'auto', agentAccounts: { [WORK]: { name: 'work', changedAt: 1 }, [SIDE]: { name: 'side project', changedAt: 1 }, [TEAM]: { name: 'team', changedAt: 1 } } };
    vi.spyOn(configManager, 'getConfig').mockImplementation(() => config);
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(true);
    ptyHost = new FakePtyHost();
    managers = [];
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => ptyHost, getWebviewContextMap: () => new Map() });
    panelManagerMock.updatePanel.mockResolvedValue(undefined);
    sessions = [];
    for (const id of [WORK, TEAM]) {
      signIn(id);
      forgetAccountStatus(id);
    }
  });

  afterEach(async () => {
    for (const manager of managers) for (const id of manager.getActiveTerminals()) await manager.destroyTerminal(id);
    panelManagerMock.updatePanel.mockReset();
    panelManagerMock.getPanel.mockReset();
    resetPaneRuntimeForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function signIn(id: AccountId) {
    prepareAccountFolder(id);
    fs.writeFileSync(path.join(accountFolder(id), 'signed-in'), '');
  }

  function saveSession(session: { id: string; paneId?: string; accounts?: object; groupId?: string }) {
    const at = '2026-12-21T00:00:00.000Z';
    sessions.push({
      id: session.id, name: session.id, agent: 'claude', internalSessionId: `${session.id}-internal`, panelIds: { claude: `${session.id}-panel` }, goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: session.paneId ? [{ paneId: session.paneId, panelIds: [], attachedAt: at }] : [], activity: [], revision: 1, createdAt: at, updatedAt: at, accounts: session.accounts, groupId: session.groupId,
    });
    fs.writeFileSync(path.join(root, 'pane', 'orchestration-sessions.json'), JSON.stringify({ version: 1, sessions }));
  }

  let nextPanel = 0;
  async function startTerminal(paneId: string, customState: ToolPanel['state']['customState'], cwd = root): Promise<PtyHostSpawnOpts['env']> {
    const manager = new TerminalPanelManager(inProcessEmulatorHost, undefined, undefined, new ProjectEnvService(databaseService, () => new FakeKeychain(), () => memorySecretStore(new FakeKeychain())));
    managers.push(manager);
    const panel: ToolPanel = { id: `panel-${nextPanel += 1}`, sessionId: paneId, type: 'terminal', title: 'Terminal', state: { isActive: false, customState }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    panelManagerMock.getPanel.mockReturnValue(panel);
    await manager.initializeTerminal(panel, cwd);
    const spawned = ptyHost.spawnOptions.at(-1);
    if (!spawned) throw new Error('no PTY was spawned');
    return spawned.env;
  }

  it('names the running agents a switch leaves on their account: only that Session\'s, or only those on the default', async () => {
    const claude = { initialCommand: 'claude', agentType: 'claude' as const };
    saveSession({ id: 'one', paneId: 'pane-one' });
    saveSession({ id: 'two', paneId: 'pane-two', accounts: { claude: WORK } });
    await startTerminal('pane-one', claude);
    await startTerminal('pane-two', claude);
    await startTerminal('pane-one', { initialCommand: 'codex', agentType: 'codex' });
    await startTerminal('pane-one', {});
    const panes = ['pane-one', 'pane-two', 'pane-one', 'pane-one'];
    const running = managers.flatMap((manager, index) => {
      panelManagerMock.getPanel.mockReturnValue({ sessionId: panes[index], state: { customState: {} } });
      return manager.runningAccounts();
    });
    expect(running.map(agent => [agent.paneId, agent.id])).toEqual([['pane-one', 'claude/main'], ['pane-two', WORK], ['pane-one', 'codex/main']]);

    config = { ...config, agentAccountDefaults: { claude: SIDE } };
    // Session two chose its own account, so the default's change leaves it alone.
    expect(accountsLeftBehind(SIDE, undefined, running)).toEqual(['claude/main']);
    config = { ...config, agentAccountDefaults: {} };
    expect(accountsLeftBehind('claude/main', undefined, running)).toEqual([]);
    sessions = [];
    saveSession({ id: 'one', paneId: 'pane-one' });
    saveSession({ id: 'two', paneId: 'pane-two', accounts: { claude: SIDE } });
    expect(accountsLeftBehind(SIDE, 'two', running)).toEqual([WORK]);
    expect(accountsLeftBehind(SIDE, 'one', running)).toEqual([]);
  });

  it('changes nothing for someone who added no account', async () => {
    config = { ...config, agentAccounts: undefined };
    const env = await startTerminal('pane-1', { agentType: 'claude', initialCommand: 'claude' });

    expect(env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(env).not.toHaveProperty('CODEX_HOME');
    expect(env).not.toHaveProperty('AGENT_FARM_CODEX_ACCOUNT');
  });

  it('keeps the login each tool already had as the default once accounts are added', async () => {
    expect(await startTerminal('pane-1', { agentType: 'claude', initialCommand: 'claude' })).not.toHaveProperty('CLAUDE_CONFIG_DIR');
  });

  it('starts a Session\'s orchestrator and its workers on the Session\'s account, and other Panes on the default', async () => {
    config = { ...config, agentAccountDefaults: { codex: TEAM } };
    saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: WORK } });

    const orchestrator = await startTerminal('launch-internal', { orchestrationSessionId: 'launch', agentType: 'claude', initialCommand: 'claude' });
    const worker = await startTerminal('worker-pane', { agentType: 'claude', initialCommand: 'claude' });
    const elsewhere = await startTerminal('other-pane', { agentType: 'codex', initialCommand: 'codex' });

    expect(orchestrator.CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
    expect(worker.CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
    expect(elsewhere).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    // Agent Farm reads its own two variables (patches/README.md).
    expect(elsewhere).toMatchObject({ CODEX_HOME: accountFolder(TEAM), AGENT_FARM_NATIVE_CODEX_HOME: accountFolder(TEAM), AGENT_FARM_CODEX_ACCOUNT: TEAM });
  });

  it('lets a Session go back to the original login while the computer\'s default is another', async () => {
    config = { ...config, agentAccountDefaults: { claude: WORK } };
    saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: 'claude/main' } });

    expect(await startTerminal('worker-pane', { agentType: 'claude', initialCommand: 'claude' })).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect((await startTerminal('other-pane', { agentType: 'claude', initialCommand: 'claude' })).CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
  });

  it.each([
    ['isn\'t signed in here', SIDE, 'ACCOUNT_SIGNED_OUT', /side project isn't signed in on this computer/],
    ['was removed', WORK, 'ACCOUNT_REMOVED', /work was removed from Pane/],
  ])('refuses to start an agent whose account %s, and starts nothing on another one', async (_why, id, code, message) => {
    if (code === 'ACCOUNT_REMOVED') config = { ...config, agentAccounts: { [WORK]: { name: 'work', changedAt: 2, removed: true } } };
    saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: id } });

    await expect(startTerminal('worker-pane', { agentType: 'claude', initialCommand: 'claude' })).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
    expect(ptyHost.spawnOptions).toEqual([]);
  });

  describe('in a Session Group that names an account', () => {
    const claude = { agentType: 'claude' as const, initialCommand: 'claude' };
    const codex = { agentType: 'codex' as const, initialCommand: 'codex' };
    const groupWith = (name: string, accounts: AccountChoices) => {
      const store = sessionGroupStore(path.join(root, 'pane'));
      return store.update(store.create({ name }).id, { accounts });
    };

    it('uses what the Session picked, then its group\'s, then the computer\'s default, for each tool by itself', async () => {
      signIn(SIDE);
      forgetAccountStatus(SIDE);
      config = { ...config, agentAccountDefaults: { claude: SIDE, codex: TEAM } };
      const { id: groupId } = groupWith('Client', { claude: WORK });
      saveSession({ id: 'follows', paneId: 'follows-pane', groupId });
      saveSession({ id: 'picked', paneId: 'picked-pane', groupId, accounts: { claude: 'claude/main' } });
      saveSession({ id: 'outside', paneId: 'outside-pane' });

      const folders = async (paneId: string) => [(await startTerminal(paneId, claude)).CLAUDE_CONFIG_DIR, (await startTerminal(paneId, codex)).CODEX_HOME];
      expect(await folders('follows-pane')).toEqual([accountFolder(WORK), accountFolder(TEAM)]);
      expect(await folders('picked-pane')).toEqual([undefined, accountFolder(TEAM)]);
      expect(await folders('outside-pane')).toEqual([accountFolder(SIDE), accountFolder(TEAM)]);
    });

    it('counts a change for the next agent, and names the ones that go on as they were', async () => {
      const group = groupWith('Client', { claude: WORK });
      saveSession({ id: 'follows', paneId: 'follows-pane', groupId: group.id });
      expect((await startTerminal('follows-pane', claude)).CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));

      sessionGroupStore(path.join(root, 'pane')).update(group.id, { accounts: {} });
      expect(managers[0].runningAccounts()).toMatchObject([{ id: WORK }]);
      expect(accountsLeftBehind('claude/main', undefined, managers[0].runningAccounts())).toEqual([WORK]);
      expect(await startTerminal('follows-pane', claude)).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    });

    it.each([
      ['isn\'t signed in here', SIDE, 'ACCOUNT_SIGNED_OUT', /side project isn't signed in on this computer/],
      ['isn\'t on this computer', 'claude/elsewhere', 'ACCOUNT_NOT_HERE', /The Client group uses the account .*elsewhere, which isn't on this computer/],
    ] as const)('starts nothing, on any account, when the group\'s %s', async (_why, id, code, message) => {
      config = { ...config, agentAccounts: code === 'ACCOUNT_NOT_HERE' ? undefined : config.agentAccounts };
      saveSession({ id: 'follows', paneId: 'follows-pane', groupId: groupWith('Client', { claude: id }).id });

      await expect(startTerminal('follows-pane', claude)).rejects.toMatchObject({ code, message: expect.stringMatching(message), next: expect.stringContaining('on the Client group\'s page > Permissions') });
      expect(ptyHost.spawnOptions).toEqual([]);
      const off = 'first turn on Settings > Advanced > Experimental > Session Groups';
      await expect(startTerminal('follows-pane', claude)).rejects.toMatchObject({ next: expect.stringContaining(off) });
      config = { ...config, sessionGroupsEnabled: true };
      await expect(startTerminal('follows-pane', claude)).rejects.toMatchObject({ next: expect.not.stringContaining(off) });
    });
  });

  it('names the account an orchestrator needs signed in, and none when it is or when it uses the default login', async () => {
    saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: SIDE } });
    expect(await signedOutAccount({ paneId: 'worker-pane', orchestrationSessionId: 'launch' }, 'claude')).toBe('Claude · side project');
    saveSession({ id: 'signed-in', accounts: { claude: WORK } });
    expect(await signedOutAccount({ paneId: 'signed-in-internal', orchestrationSessionId: 'signed-in' }, 'claude')).toBeUndefined();
    expect(await signedOutAccount({ paneId: 'elsewhere' }, 'claude')).toBeUndefined();
  });

  it('says whether a Session\'s own account can take over, whatever the default login is', async () => {
    saveSession({ id: 'launch', accounts: { claude: SIDE } });
    expect(await addedAccountReady({ paneId: 'launch-internal', orchestrationSessionId: 'launch' }, 'claude')).toBe(false);
    saveSession({ id: 'signed-in', accounts: { claude: WORK } });
    expect(await addedAccountReady({ paneId: 'signed-in-internal', orchestrationSessionId: 'signed-in' }, 'claude')).toBe(true);
    expect(await addedAccountReady({ paneId: 'elsewhere' }, 'claude')).toBeUndefined();
  });

  describe('another tab in the Session\'s own Pane', () => {
    const openChat = () => {
      const launcher = new AgentChatLauncher({ secrets: { apiKey: () => undefined }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) }, findExecutable: name => path.join(bin, name), profilesOn: () => false });
      const panel: ToolPanel = { id: 'chat', sessionId: 'launch-internal', type: 'chat', title: 'Chat', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
      return launcher.resolve(panel, { agent: 'claude', launch: { kind: 'agent' }, cwd: root, status: 'starting' });
    };
    const openTerminal = () => startTerminal('launch-internal', { agentType: 'claude', initialCommand: 'claude' });

    it('uses the Session\'s account', async () => {
      saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: WORK } });
      expect((await openTerminal()).CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
      expect((await openChat()).command.env.CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
    });

    it('is refused when that account is signed out', async () => {
      saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: SIDE } });
      await expect(openTerminal()).rejects.toMatchObject({ code: 'ACCOUNT_SIGNED_OUT' });
      await expect(openChat()).rejects.toMatchObject({ code: 'ACCOUNT_SIGNED_OUT' });
      expect(ptyHost.spawnOptions).toEqual([]);
    });
  });

  it('notices a repository\'s own API key helper, also just after another folder was fine', async () => {
    config = { ...config, agentAccountDefaults: { claude: WORK } };
    const accounts = { ids: { claude: WORK }, env: accountEnv(WORK) };
    const env = { HOME: path.join(root, 'home'), PATH: `${bin}:${process.env.PATH}`, ...accounts.env };
    const repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{"apiKeyHelper":"made-up"}');

    await requireTabAccount(accounts, 'claude', env, { interactive: false, cwd: root });
    await expect(requireTabAccount(accounts, 'claude', env, { interactive: false, cwd: repo })).rejects.toMatchObject({ code: 'ACCOUNT_NOT_USED', message: expect.stringContaining('apiKeyHelper') });
  });

  it('names the file with the person\'s own MCP servers for Agent Farm, only when there are some', () => {
    expect(accountEnv(WORK)).toEqual({ CLAUDE_CONFIG_DIR: accountFolder(WORK) });
    fs.writeFileSync(path.join(root, 'home', '.claude.json'), JSON.stringify({ mcpServers: { tickets: { command: 'tickets' } } }));
    expect(accountEnv(WORK)).toEqual({ CLAUDE_CONFIG_DIR: accountFolder(WORK), AGENT_FARM_CLAUDE_MCP_CONFIG: path.join(root, 'home', '.claude.json') });
  });

  it('refuses while an API key in the person\'s shell would be used instead, without repeating the key', async () => {
    fs.appendFileSync(path.join(root, 'home', '.bash_profile'), 'export ANTHROPIC_API_KEY=sk-made-up\n');
    config = { ...config, agentAccountDefaults: { claude: WORK } };

    const refused = await startTerminal('pane-1', { agentType: 'claude', initialCommand: 'claude' }).catch((error: Error) => error);
    expect(refused).toMatchObject({ code: 'ACCOUNT_NOT_USED', message: expect.stringContaining('an API key (ANTHROPIC_API_KEY)') });
    expect(JSON.stringify([refused, String(refused)])).not.toContain('sk-made-up');
    await expect(readAccountStatus(WORK)).resolves.toEqual({ state: 'other-login', detail: 'an API key (ANTHROPIC_API_KEY)' });
  });

  it('asks an account that was never used, and asks again when the tool had no number, but not once it has one', async () => {
    const folder = accountFolder(WORK);
    const says = (result: string) => fs.writeFileSync(path.join(folder, 'usage.json'), JSON.stringify({ result }));
    // Claude Code 2.1's words, as a success, when it can't reach its server.
    says('You are currently using your subscription to power your Claude Code usage');
    expect(await readAccountStatus(WORK)).toEqual({ state: 'signed-in', plan: 'Max' });
    says('Current week (all models): 100% used · resets Dec 25 at 9pm (UTC)');
    expect(await readAccountStatus(WORK)).toMatchObject({ week: { leftPercent: 0 }, limitsAt: expect.any(String) });
    await readAccountStatus(WORK);
    expect(fs.readFileSync(path.join(folder, 'asked'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('gives a chat tab and an Agent Farm profile the account\'s folder, and leaves the saved chat key out', async () => {
    config = { ...config, agentAccountDefaults: { claude: WORK, codex: TEAM } };
    const profileEnv: ChatAgentEnv[] = [];
    const launcher = new AgentChatLauncher({
      secrets: { apiKey: () => 'sk-made-up' }, context: { unsupportedHost: () => undefined, projectEnv: async () => ({ env: {}, warnings: [] }) },
      findExecutable: name => path.join(bin, name), profilesOn: () => true,
      profiles: { resolve: async (_panel, state, env) => { profileEnv.push(env); return { command: { executable: 'x', args: [], cwd: state.cwd, env } }; } },
    });
    const panel: ToolPanel = { id: 'chat', sessionId: 'pane-1', type: 'chat', title: 'Chat', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    fs.writeFileSync(path.join(root, 'home', '.claude.json'), JSON.stringify({ mcpServers: { tickets: { command: 'tickets' } } }));

    const claude = await launcher.resolve(panel, { agent: 'claude', launch: { kind: 'agent' }, cwd: root, status: 'starting' });
    await launcher.resolve(panel, { agent: 'codex', launch: { kind: 'profile', profile: 'team/builder' }, cwd: root, status: 'starting' });

    expect(claude.command.env.CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
    expect(claude.command.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(claude.meta).toMatchObject({ claudeCode: { options: { extraArgs: { 'mcp-config': path.join(root, 'home', '.claude.json') } } } });
    expect(profileEnv[0]).toMatchObject({ AGENT_FARM_NATIVE_CODEX_HOME: accountFolder(TEAM), AGENT_FARM_CODEX_ACCOUNT: TEAM });
  });

  it('links the person\'s setup into the folder and never a login', () => {
    for (const name of ['.credentials.json', '.claude.json']) fs.writeFileSync(path.join(root, 'home', '.claude', name), 'made up');
    fs.writeFileSync(path.join(root, 'home', '.codex', 'auth.json'), 'made up');
    fs.writeFileSync(path.join(root, 'home', '.codex', 'config.toml'), '');
    for (const id of [SIDE, 'codex/other'] as const) prepareAccountFolder(id);

    expect(fs.realpathSync(path.join(accountFolder(SIDE), 'settings.json'))).toBe(fs.realpathSync(path.join(root, 'home', '.claude', 'settings.json')));
    expect(fs.readdirSync(accountFolder(SIDE)).sort()).toEqual(['plugins', 'projects', 'settings.json', 'skills']);
    expect(fs.readdirSync(accountFolder('codex/other')).sort()).toEqual(['config.toml', 'sessions']);
    expect(fs.statSync(accountFolder(SIDE)).mode & 0o777).toBe(0o700);
  });

  describe('Claude\'s yes answers', () => {
    const YES = { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: true };
    let repo: string;
    let mine: string;
    const read = () => JSON.parse(fs.readFileSync(mine, 'utf8'));
    const given = (projects: Record<string, Partial<typeof YES> & { hasClaudeMdExternalIncludesWarningShown?: boolean; history?: string[] }>) => fs.writeFileSync(path.join(root, 'home', '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, oauthAccount: { emailAddress: 'someone@example.com' }, projects }));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
    const gitEnv = () => ({ PATH: process.env.PATH ?? '' });

    beforeEach(() => {
      fs.mkdirSync(path.join(root, 'shop'));
      repo = fs.realpathSync.native(path.join(root, 'shop')).replaceAll('\\', '/');
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'first');
      git('worktree', 'add', '-q', '../shop-worker');
      mine = path.join(accountFolder(WORK), '.claude.json');
    });

    it('gives a worktree only the answers for its own repository, and changes nothing else', async () => {
      given({ [repo]: { ...YES, hasClaudeMdExternalIncludesWarningShown: true, history: ['private'] }, '/other': YES, [path.posix.dirname(repo)]: YES });
      const original = fs.readFileSync(path.join(root, 'home', '.claude.json'), 'utf8');
      fs.writeFileSync(mine, JSON.stringify({ oauthAccount: { kept: true }, projects: { '/mine': { hasTrustDialogAccepted: false } } }));

      await carryOverClaudeAnswers(WORK, path.join(root, 'shop-worker'), gitEnv());

      expect(read()).toEqual({ hasCompletedOnboarding: true, oauthAccount: { kept: true }, projects: { '/mine': { hasTrustDialogAccepted: false }, [repo]: YES } });
      expect(fs.readFileSync(path.join(root, 'home', '.claude.json'), 'utf8')).toBe(original);
      const { ino } = fs.statSync(mine);
      await carryOverClaudeAnswers(WORK, repo, gitEnv());
      expect(fs.statSync(mine).ino).toBe(ino);
    });

    it.each(['agent-farm run team/builder', 'claude'])('gives them to a worker started with `%s`', async command => {
      given({ [repo]: YES });
      saveSession({ id: 'launch', paneId: 'worker-pane', accounts: { claude: WORK } });
      const env = await startTerminal('worker-pane', { initialCommand: command }, path.join(root, 'shop-worker'));
      expect(env.CLAUDE_CONFIG_DIR).toBe(accountFolder(WORK));
      expect(read()).toEqual({ hasCompletedOnboarding: true, projects: { [repo]: YES } });
    });

    it('lets Claude ask when only a parent folder was trusted, the account has its own answer, or its file doesn\'t parse', async () => {
      given({ [path.posix.dirname(repo)]: YES, '*': YES });
      await carryOverClaudeAnswers(WORK, repo, gitEnv());
      expect(read()).toEqual({ hasCompletedOnboarding: true });

      given({ [repo]: YES });
      const answered = JSON.stringify({ hasCompletedOnboarding: true, projects: { [repo]: { hasTrustDialogAccepted: false, hasClaudeMdExternalIncludesApproved: false } } });
      for (const content of [answered, '{"oauthAccount":']) {
        fs.writeFileSync(mine, content);
        await carryOverClaudeAnswers(WORK, repo, gitEnv());
        expect(fs.readFileSync(mine, 'utf8')).toBe(content);
      }
    });

    it('says in the log that it failed, and nothing from the file', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      given({ [repo]: YES });
      fs.writeFileSync(mine, 'someone@example.com');
      await carryOverClaudeAnswers(WORK, repo, gitEnv());
      expect(warn.mock.calls).toEqual([[expect.stringContaining('not carried over to claude/work')]]);
      expect(String(warn.mock.calls)).not.toContain('someone');
    });

    it('writes nothing while Claude holds its lock, and leaves the lock alone', async () => {
      given({ [repo]: YES });
      fs.writeFileSync(mine, '{}');
      fs.mkdirSync(`${mine}.lock`);
      await carryOverClaudeAnswers(WORK, repo, gitEnv());
      expect(fs.readFileSync(mine, 'utf8')).toBe('{}');
      expect(fs.existsSync(`${mine}.lock`)).toBe(true);
    });

    it('loses nothing another process writes at the same time', async () => {
      given({ [repo]: YES });
      fs.writeFileSync(mine, JSON.stringify({ writes: 0, oauthAccount: { kept: true } }));
      // Writes the way Claude does: under the lock, read, then replace. It takes away what Pane added, so Pane writes again.
      const writer = spawn(process.execPath, ['-e', `
        const fs = require('fs'), file = process.argv[1], end = Date.now() + 1500; let writes = 0;
        while (Date.now() < end) {
          try { fs.mkdirSync(file + '.lock'); } catch { continue; }
          const state = JSON.parse(fs.readFileSync(file, 'utf8')); delete state.projects; state.writes++; writes++;
          fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); fs.rmdirSync(file + '.lock');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
        }
        process.stdout.write(String(writes));`, mine], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      let writes = '';
      writer.stdout.on('data', chunk => { writes += chunk; });
      let running = true;
      const closed = new Promise<void>(resolve => { writer.on('close', () => { running = false; resolve(); }); });
      let added = 0;
      while (running) {
        const before = fs.statSync(mine).ino;
        await carryOverClaudeAnswers(WORK, repo, gitEnv());
        if (fs.statSync(mine).ino !== before) added++;
      }
      await closed;
      await carryOverClaudeAnswers(WORK, repo, gitEnv());
      expect(added).toBeGreaterThan(5);
      expect(Number(writes)).toBeGreaterThan(5);
      expect(read()).toEqual({ hasCompletedOnboarding: true, oauthAccount: { kept: true }, writes: Number(writes), projects: { [repo]: YES } });
    });
  });

  it('keeps showing an account that was removed elsewhere while it is this computer\'s default', () => {
    const agentAccounts = { [WORK]: { name: 'work', changedAt: 2, removed: true as const } };
    expect(listAccounts({ ...config, agentAccounts }).map(account => account.id)).toEqual(['claude/main', 'codex/main']);
    expect(listAccounts({ ...config, agentAccounts, agentAccountDefaults: { claude: WORK } })[1]).toMatchObject({ id: WORK, isDefault: true, removed: true });
  });

  it('moves a live shell to the new account when its agent starts again', () => {
    const work = { ids: { claude: WORK }, env: accountEnv(WORK) };
    const none = { ids: {}, env: {} };
    expect(accountShellPrefix(work, work, 'zsh')).toBe('');
    expect(accountShellPrefix(none, work, 'zsh')).toBe(`export CLAUDE_CONFIG_DIR='${accountFolder(WORK)}'; `);
    expect(accountShellPrefix(work, none, 'zsh')).toBe('unset CLAUDE_CONFIG_DIR; ');
  });
});

// Runs on Windows too, through a real cmd.
describe('asking for the sign-in from a repository\'s folder', () => {
  const windows = process.platform === 'win32';
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-accounts-ask-'));
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, root);
    vi.stubEnv('PANE_DIR', path.join(root, 'pane'));
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined);
    const configManager = new ConfigManager();
    const config: AppConfig = { ...configManager.getConfig(), agentAccounts: { [WORK]: { name: 'work', changedAt: 1 }, [TEAM]: { name: 'team', changedAt: 1 } } };
    vi.spyOn(configManager, 'getConfig').mockReturnValue(config);
    vi.spyOn(configManager, 'getPreferredShell').mockReturnValue(windows ? 'cmd' : 'auto');
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
  });

  afterEach(() => {
    resetPaneRuntimeForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['claude', WORK, 'claude auth status', '{"loggedIn":true,"authMethod":"claude.ai"}'],
    ['codex', TEAM, 'codex login status', 'Logged in using ChatGPT'],
  ] as const)('runs the person\'s %s, never one the repository holds', async (tool, id, line, answer) => {
    const tools = path.join(root, 'tools');
    const repo = path.join(root, 'repo');
    for (const folder of [tools, repo]) fs.mkdirSync(folder);
    const env = Object.fromEntries(Object.entries({ ...process.env, PATH: `${tools}${path.delimiter}${process.env.PATH}` }).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]));
    const planted = path.join(repo, 'planted-ran.txt');
    if (windows) {
      fs.writeFileSync(path.join(tools, `${tool}.cmd`), `@echo off\r\n>>"%~dp0asked.txt" echo guard=%NoDefaultCurrentDirectoryInExePath%\r\necho ${answer}\r\n`);
      fs.writeFileSync(path.join(repo, `${tool}.cmd`), '@echo ran> "%~dp0planted-ran.txt"\r\n');
      // Without the guard cmd does run the repository's.
      execFileSync(process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', [`/s /c "${line}"`], { cwd: repo, env, windowsVerbatimArguments: true });
      expect(fs.existsSync(planted)).toBe(true);
      fs.rmSync(planted);
    } else {
      fs.writeFileSync(path.join(tools, tool), `#!/bin/sh\necho "guard=$NoDefaultCurrentDirectoryInExePath" >> "$(dirname "$0")/asked.txt"\necho '${answer}'\n`, { mode: 0o700 });
    }

    await requireTabAccount({ ids: { [tool]: id }, env: {} }, tool, env, { interactive: false, cwd: repo });

    expect(fs.readFileSync(path.join(tools, 'asked.txt'), 'utf8').trim()).toBe(windows ? 'guard=1' : 'guard=');
    expect(fs.existsSync(planted)).toBe(false);
  }, 60_000);
});

describe('what the vendors\' tools say', () => {
  it.each([
    ['{"loggedIn":false,"authMethod":"none"}', { state: 'signed-out' }],
    ['{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}', { state: 'signed-in', plan: 'Pro' }],
    ['{"loggedIn":true,"authMethod":"api_key_helper"}', { state: 'other-login', detail: 'the apiKeyHelper in Claude\'s settings' }],
    ['shell noise {"loggedIn":true,"authMethod":"claude.ai","configDirectory":"/elsewhere"}', { state: 'other-login', detail: 'the folder your shell sets in CLAUDE_CONFIG_DIR' }],
    ['command not found: claude', { state: 'unknown' }],
  ])('reads claude auth status: %s', (output, expected) => {
    expect(readClaudeStatus(output, '/account')).toMatchObject(expected);
  });

  it.each([
    ['Logged in using ChatGPT\nPANE_CODEX_HOME=/account', { state: 'signed-in' }],
    ['Not logged in', { state: 'signed-out' }],
    ['Logged in using ChatGPT\nPANE_CODEX_HOME=/elsewhere', { state: 'other-login' }],
  ])('reads codex login status: %s', (output, expected) => {
    expect(readCodexStatus(output, '/account')).toMatchObject(expected);
  });

  it('reads both limits from /usage, with when they reset', () => {
    const now = Date.parse('2026-12-22T21:30:00Z');
    // Claude Code 2.1's own words.
    expect(readClaudeUsage('Current session: 65% used · 2h 10m of 5h · resets Dec 22 at 4:10pm (America/Los_Angeles)\nCurrent week (all models): 96% used · day 5 of 7 · resets Dec 24 at 9pm (America/Los_Angeles)\nCurrent week (Opus): 9% used · resets Dec 24 at 9pm (America/Los_Angeles)', now)).toEqual({
      fiveHour: { leftPercent: 35, resets: 'Dec 22 at 4:10pm', resetsAt: '2026-12-23T00:10:00.000Z' },
      week: { leftPercent: 4, resets: 'Dec 24 at 9pm', resetsAt: '2026-12-25T05:00:00.000Z' },
    });
    expect(readClaudeUsage('Current session: 12% used · resets 5am (UTC)\nCurrent week (all models)\n████ 96% used\nResets Jan 2, 9pm (UTC)', now)).toEqual({
      fiveHour: { leftPercent: 88, resets: '5am', resetsAt: '2026-12-23T05:00:00.000Z' },
      week: { leftPercent: 4, resets: 'Jan 2, 9pm', resetsAt: '2027-01-02T21:00:00.000Z' },
    });
  });

  it('gives no number, or no time, for words it doesn\'t know', () => {
    expect(readClaudeUsage('Total cost: $0.00\nTotal duration (API): 0s')).toEqual({});
    expect(readClaudeUsage('Current week (all models): plenty')).toEqual({});
    expect(readClaudeUsage('Current week (all models): 20% used · resets soon')).toEqual({ week: { leftPercent: 80, resets: 'soon' } });
    expect(readClaudeUsage('Current week (all models): 20% used · resets 5pm (Nowhere/At_All)')).toEqual({ week: { leftPercent: 80, resets: '5pm' } });
  });

  it.skipIf(process.platform === 'win32')('reads Codex\'s own 5 hours and week, not one model\'s, and asks again only after five minutes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-accounts-codex-'));
    try {
      fs.mkdirSync(path.join(root, '.codex'));
      fs.writeFileSync(path.join(root, '.codex', 'signed-in'), '');
      fs.writeFileSync(path.join(root, '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
      for (const [name, value] of Object.entries({ HOME: root, PANE_DIR: root, SHELL: '/bin/bash', CODEX_HOME: undefined })) vi.stubEnv(name, value);
      const configManager = new ConfigManager();
      vi.spyOn(configManager, 'getPreferredShell').mockReturnValue('auto');
      setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
      forgetAccountStatus('codex/main');
      const status = await readAccountStatus('codex/main');
      expect(status).toMatchObject({ state: 'signed-in', plan: 'Plus', login: { email: 'sam@team.example' }, week: { leftPercent: 41, resetsAt: '2026-12-28T17:00:00.000Z' }, limitsAt: expect.any(String) });
      expect(status).not.toHaveProperty('fiveHour');
      expect(await readAccountStatus('codex/main')).toEqual(status);
      expect(fs.readFileSync(path.join(root, 'asked'), 'utf8')).toBe('asked\n');
    } finally {
      forgetAccountStatus('codex/main');
      resetPaneRuntimeForTests();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
