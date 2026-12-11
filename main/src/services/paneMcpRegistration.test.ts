import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { parse as parseToml } from 'smol-toml';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { clearShellPathCache } from '../utils/shellPath';
import {
  syncPaneMcpForApp,
  syncMcpRegistration,
  type McpRegistrationTarget,
  type PaneMcpServerEntry,
} from './paneMcpRegistration';
import { installRunpaneShim } from './runpaneShim';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-mcp-registration-'));
  tempDirs.push(dir);
  return dir;
}

const server: PaneMcpServerEntry = {
  command: '/Applications/Pane.app/Contents/MacOS/Pane',
  args: ['/Users/me/.pane/mcp/runpane/dist/cli.js', 'mcp'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
};

/** Pane's runpane copy: an entry whose first argument it is was written by Pane. */
const ownedPaths = ['/Users/me/.pane/mcp/runpane/dist/cli.js'];

/** A shim file at `dir`/runpane: Pane's own (with its marker) or a script the user wrote. */
async function shimFile(dir: string, owner: 'pane' | 'user'): Promise<string> {
  const shimPath = path.join(dir, 'runpane');
  await fs.writeFile(shimPath, owner === 'pane'
    ? '#!/bin/sh\n# pane-managed-runpane-shim v1: Pane rewrites this file at startup; edits are lost.\nexec node runpane.cjs "$@"\n'
    : '#!/bin/sh\nexec npx --yes runpane@latest "$@"\n');
  return shimPath;
}

const userCodexConfig = [
  'model = "gpt-5"',
  '',
  '[mcp_servers.docs]',
  'url = "https://example.test/mcp"',
  '',
  '[projects."/work/app"]',
  'trust_level = "trusted"',
  '',
].join('\n');

/** Stands in for `claude mcp add|remove --scope user`, which edits ~/.claude.json. */
function fakeClaudeCli(configPath: string) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const config = JSON.parse(await fs.readFile(configPath, 'utf8').catch(() => '{}'));
    config.mcpServers ??= {};
    const [, action, name] = args;
    if (action === 'remove') {
      delete config.mcpServers[name];
    } else {
      const separator = args.indexOf('--');
      const env = Object.fromEntries(args.slice(0, separator).flatMap((arg, index) =>
        args[index - 1] === '-e' ? [arg.split('=')] : []));
      const [command, ...rest] = args.slice(separator + 1);
      config.mcpServers[name] = { type: 'stdio', command, args: rest, env };
    }
    await fs.writeFile(configPath, JSON.stringify(config));
  };
  return { calls, run };
}

describe('syncMcpRegistration', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it('adds a Codex entry once, keeps the rest of config.toml, and removes it cleanly', async () => {
    const configPath = path.join(await tempDir(), 'config.toml');
    await fs.writeFile(configPath, userCodexConfig);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, codex: { configPath } };

    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Codex', action: 'added' }]);
    const registered = await fs.readFile(configPath, 'utf8');
    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Codex', action: 'unchanged' }]);

    expect(registered.startsWith(userCodexConfig)).toBe(true);
    expect(registered.match(/^\[mcp_servers\.pane\]$/gm)).toHaveLength(1);
    expect(registered).toContain('command = "/Applications/Pane.app/Contents/MacOS/Pane"');
    expect(registered).toContain('args = ["/Users/me/.pane/mcp/runpane/dist/cli.js", "mcp"]');
    expect(registered).toContain('env = { ELECTRON_RUN_AS_NODE = "1" }');
    expect(await fs.readFile(configPath, 'utf8')).toBe(registered);

    expect(await syncMcpRegistration(target, false)).toEqual([{ client: 'Codex', action: 'removed' }]);
    expect(await fs.readFile(configPath, 'utf8')).toBe(userCodexConfig);
  });

  it('repairs a stale Pane entry in place and keeps the comment that introduces the next table', async () => {
    const configPath = path.join(await tempDir(), 'config.toml');
    await fs.writeFile(configPath, [
      '[mcp_servers.pane]',
      '# Managed by Pane (Settings > AI & Agents). Pane rewrites this table on launch.',
      'command = "/Volumes/Old/Pane.app/Contents/MacOS/Pane"',
      'args = ["/Users/me/.pane/mcp/runpane/dist/cli.js", "mcp"]',
      'env = { ELECTRON_RUN_AS_NODE = "1" }',
      'tool_timeout_sec = 600',
      '',
      '# Docs server for the team',
      '[mcp_servers.docs]',
      'url = "https://example.test/mcp"',
      '',
    ].join('\n'));
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, codex: { configPath } };

    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Codex', action: 'updated' }]);
    const text = await fs.readFile(configPath, 'utf8');
    expect(text).not.toContain('/Volumes/Old');
    // notify waits for a person for hours and needs the calling panel's variables.
    expect(text).toContain('env_vars = ["PANE_SESSION_ID", "PANE_PANEL_ID"]\ntool_timeout_sec = 86400\n');
    expect(text.match(/^\[mcp_servers\.pane\]$/gm)).toHaveLength(1);
    expect(text).toContain('\n\n# Docs server for the team\n[mcp_servers.docs]\nurl = "https://example.test/mcp"\n');

    expect(await syncMcpRegistration(target, false)).toEqual([{ client: 'Codex', action: 'removed' }]);
    expect(await fs.readFile(configPath, 'utf8')).toBe('# Docs server for the team\n[mcp_servers.docs]\nurl = "https://example.test/mcp"\n');
  });

  it('keeps blank lines inside a multi-line string when adding and removing its entry', async () => {
    const configPath = path.join(await tempDir(), 'config.toml');
    const original = 'developer_instructions = """first\n\n\n\nlast"""\n';
    await fs.writeFile(configPath, original);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, codex: { configPath } };

    await syncMcpRegistration(target, true);
    expect(await fs.readFile(configPath, 'utf8')).toContain('"""first\n\n\n\nlast"""');
    await syncMcpRegistration(target, false);

    expect(await fs.readFile(configPath, 'utf8')).toBe(original);
  });

  it.each([
    ['a hand-written table', '[mcp_servers.pane]\ncommand = "npx"\nargs = ["--yes", "runpane@latest", "mcp"]\n'],
    ['an inline table under [mcp_servers]', '[mcp_servers]\npane = { command = "npx", args = ["runpane", "mcp"] }\n'],
    ['a top-level inline table', 'mcp_servers = { pane = { command = "npx", args = ["runpane", "mcp"] } }\n'],
    ['a quoted table header', "[mcp_servers.'pane']\ncommand = \"npx\"\n"],
    ['a table split around another table', '[mcp_servers.pane]\ncommand = "npx"\n\n[model_providers.x]\nname = "x"\n\n[mcp_servers.pane.env]\nA = "1"\n'],
  ])('leaves %s alone when enabling and disabling', async (_form, userWritten) => {
    const configPath = path.join(await tempDir(), 'config.toml');
    await fs.writeFile(configPath, userWritten);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, codex: { configPath } };

    const [enabled] = await syncMcpRegistration(target, true);
    const [disabled] = await syncMcpRegistration(target, false);

    expect(enabled.action).toBe('skipped');
    expect(disabled.action).toBe('skipped');
    expect(await fs.readFile(configPath, 'utf8')).toBe(userWritten);
  });

  it('refuses to edit a config.toml that does not parse', async () => {
    const configPath = path.join(await tempDir(), 'config.toml');
    const broken = 'model = "gpt-5\n';
    await fs.writeFile(configPath, broken);

    const [outcome] = await syncMcpRegistration({ label: 'test', server, ownedPaths, codex: { configPath } }, true);

    expect(outcome.action).toBe('skipped');
    expect(await fs.readFile(configPath, 'utf8')).toBe(broken);
  });

  it('writes through a symlinked config.toml', async () => {
    const dir = await tempDir();
    const realPath = path.join(dir, 'dotfiles-config.toml');
    const configPath = path.join(dir, 'config.toml');
    await fs.writeFile(realPath, userCodexConfig);
    await fs.symlink(realPath, configPath);

    await syncMcpRegistration({ label: 'test', server, ownedPaths, codex: { configPath } }, true);

    expect((await fs.lstat(configPath)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(realPath, 'utf8')).toContain('[mcp_servers.pane]');
  });

  // Cursor passes the agent's environment only through ${env:NAME} references in the entry.
  const cursorEntry = (entry: typeof server) => ({
    type: 'stdio',
    ...entry,
    env: { ...entry.env, PANE_SESSION_ID: '${env:PANE_SESSION_ID}', PANE_PANEL_ID: '${env:PANE_PANEL_ID}' },
  });

  it('adds Cursor with stdio, preserves other settings, updates toolsets, and removes only Pane', async () => {
    const configPath = path.join(await tempDir(), 'mcp.json');
    const original = { inputs: [{ id: 'token' }], mcpServers: { docs: { url: 'https://example.test/mcp' } } };
    await fs.writeFile(configPath, JSON.stringify(original));
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, cursor: { configPath } };
    const readConfig = async () => JSON.parse(await fs.readFile(configPath, 'utf8'));

    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Cursor', action: 'added' }]);
    expect(await readConfig()).toEqual({ ...original, mcpServers: { ...original.mcpServers, pane: cursorEntry(server) } });
    const firstWrite = await fs.readFile(configPath, 'utf8');
    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Cursor', action: 'unchanged' }]);
    expect(await fs.readFile(configPath, 'utf8')).toBe(firstWrite);

    const updatedServer = { ...server, args: [...server.args, '--toolsets', 'all'], env: { ...server.env, PANE_DIR: '/tmp/pane' } };
    expect(await syncMcpRegistration({ ...target, server: updatedServer }, true)).toEqual([{ client: 'Cursor', action: 'updated' }]);
    expect((await readConfig()).mcpServers.pane).toEqual(cursorEntry(updatedServer));
    expect(await syncMcpRegistration({ ...target, server: updatedServer }, false)).toEqual([{ client: 'Cursor', action: 'removed' }]);
    expect(await readConfig()).toEqual(original);
  });

  it('creates Cursor config and follows a symlinked mcp.json', async () => {
    const dir = await tempDir();
    const emptyPath = path.join(dir, 'empty.json');
    await fs.writeFile(emptyPath, '  \n');
    expect(await syncMcpRegistration({ label: 'test', server, ownedPaths, cursor: { configPath: emptyPath } }, true)).toEqual([{ client: 'Cursor', action: 'added' }]);
    expect(JSON.parse(await fs.readFile(emptyPath, 'utf8')).mcpServers.pane).toEqual(cursorEntry(server));

    const configPath = path.join(dir, '.cursor', 'mcp.json');
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, cursor: { configPath } };
    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Cursor', action: 'added' }]);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).mcpServers.pane).toEqual(cursorEntry(server));

    const realPath = path.join(dir, 'dotfiles-mcp.json');
    await fs.rename(configPath, realPath);
    await fs.symlink(realPath, configPath);
    expect(await syncMcpRegistration({ ...target, server: { ...server, command: '/new/Pane' } }, true)).toEqual([{ client: 'Cursor', action: 'updated' }]);
    expect((await fs.lstat(configPath)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await fs.readFile(realPath, 'utf8')).mcpServers.pane.command).toBe('/new/Pane');
  });

  it('leaves hand-added and invalid Cursor configs unchanged', async () => {
    const configPath = path.join(await tempDir(), 'mcp.json');
    for (const content of [
      JSON.stringify({ mcpServers: { pane: { command: 'npx', args: ['--yes', 'runpane@latest', 'mcp'] } } }),
      '{ "mcpServers":',
      JSON.stringify({ mcpServers: [] }),
    ]) {
      await fs.writeFile(configPath, content);
      const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, cursor: { configPath } };
      expect((await syncMcpRegistration(target, true))[0].action).toBe('skipped');
      expect((await syncMcpRegistration(target, false))[0].action).toBe('skipped');
      expect(await fs.readFile(configPath, 'utf8')).toBe(content);
    }
  });

  it('registers with Claude Code once, repairs a moved app, and unregisters', async () => {
    const configPath = path.join(await tempDir(), '.claude.json');
    const other = { type: 'http', url: 'https://example.test/mcp' };
    await fs.writeFile(configPath, JSON.stringify({ numStartups: 3, mcpServers: { docs: other } }));
    const claude = fakeClaudeCli(configPath);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, claude: { configPath, run: claude.run } };
    const readConfig = async () => JSON.parse(await fs.readFile(configPath, 'utf8'));

    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Claude Code', action: 'added' }]);
    const callsAfterAdd = claude.calls.length;
    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Claude Code', action: 'unchanged' }]);
    expect(claude.calls.length).toBe(callsAfterAdd);
    expect((await readConfig()).mcpServers).toEqual({ docs: other, pane: { type: 'stdio', ...server } });

    const moved = { ...target, server: { ...server, command: '/Users/me/Applications/Pane.app/Contents/MacOS/Pane' } };
    expect(await syncMcpRegistration(moved, true)).toEqual([{ client: 'Claude Code', action: 'updated' }]);
    expect((await readConfig()).mcpServers.pane.command).toBe('/Users/me/Applications/Pane.app/Contents/MacOS/Pane');

    expect(await syncMcpRegistration(moved, false)).toEqual([{ client: 'Claude Code', action: 'removed' }]);
    expect(await readConfig()).toEqual({ numStartups: 3, mcpServers: { docs: other } });
  });

  it('steps aside for the pane Claude plugin while it is on, and registers again once it is off', async () => {
    const dir = await tempDir();
    const configPath = path.join(dir, '.claude.json');
    const settingsPath = path.join(dir, 'settings.json');
    const claude = fakeClaudeCli(configPath);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, claude: { configPath, settingsPath, run: claude.run } };
    const registered = async () => Object.keys(JSON.parse(await fs.readFile(configPath, 'utf8')).mcpServers);
    const plugins = (enabledPlugins: Record<string, boolean>) => fs.writeFile(settingsPath, JSON.stringify({ model: 'opus', enabledPlugins }));

    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Claude Code', action: 'added' }]);
    for (const id of ['pane@claude-plugins-official', 'pane@synced']) {
      await plugins({ [id]: true, 'grain@grain-plugins': true });
      expect((await syncMcpRegistration(target, true))[0]).toMatchObject({ client: 'Claude Code', action: 'removed' });
      expect(await registered()).toEqual([]);
      await plugins({ [id]: false });
      expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Claude Code', action: 'added' }]);
    }
    await plugins({ 'panes@other': true });
    expect(await syncMcpRegistration(target, true)).toEqual([{ client: 'Claude Code', action: 'unchanged' }]);
    expect(await registered()).toEqual(['pane']);
  });

  it('leaves a pane server the user added to Claude Code by hand alone', async () => {
    const configPath = path.join(await tempDir(), '.claude.json');
    const handAdded = { type: 'stdio', command: 'npx', args: ['--yes', 'runpane@latest', 'mcp'], env: {} };
    await fs.writeFile(configPath, JSON.stringify({ mcpServers: { pane: handAdded } }));
    const claude = fakeClaudeCli(configPath);
    const target: McpRegistrationTarget = { label: 'test', server, ownedPaths, claude: { configPath, run: claude.run } };

    expect((await syncMcpRegistration(target, true))[0].action).toBe('skipped');
    expect((await syncMcpRegistration(target, false))[0].action).toBe('skipped');
    expect(claude.calls).toEqual([]);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).mcpServers.pane).toEqual(handAdded);
  });

  it('restores the previous Claude Code entry when re-adding fails', async () => {
    const configPath = path.join(await tempDir(), '.claude.json');
    await fs.writeFile(configPath, JSON.stringify({ mcpServers: { pane: { type: 'stdio', ...server } } }));
    const claude = fakeClaudeCli(configPath);
    const moved = { ...server, command: '/Users/me/Applications/Pane.app/Contents/MacOS/Pane' };
    const run = async (args: string[]) => {
      if (args[1] === 'add' && args.includes(moved.command)) throw new Error('claude: add failed');
      await claude.run(args);
    };

    const [outcome] = await syncMcpRegistration({ label: 'test', server: moved, ownedPaths, claude: { configPath, run } }, true);

    expect(outcome).toEqual({ client: 'Claude Code', action: 'skipped', detail: 'claude: add failed' });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).mcpServers.pane).toEqual({ type: 'stdio', ...server });
  });

  it('reports a failing client without blocking the other', async () => {
    const dir = await tempDir();
    const target: McpRegistrationTarget = {
      label: 'test',
      server,
      ownedPaths,
      claude: { configPath: path.join(dir, '.claude.json'), run: async () => { throw new Error('claude: command failed'); } },
      codex: { configPath: path.join(dir, 'codex', 'config.toml') },
    };

    const outcomes = await syncMcpRegistration(target, true);

    expect(outcomes).toEqual([
      { client: 'Claude Code', action: 'skipped', detail: 'claude: command failed' },
      { client: 'Codex', action: 'added' },
    ]);
  });

  it('moves a registration of the Pane binary to the runpane shim in every client', async () => {
    const dir = await tempDir();
    const claudePath = path.join(dir, '.claude.json');
    const codexPath = path.join(dir, 'config.toml');
    const cursorPath = path.join(dir, 'mcp.json');
    await fs.writeFile(claudePath, JSON.stringify({ mcpServers: { pane: { type: 'stdio', ...server } } }));
    await fs.writeFile(codexPath, [
      '[mcp_servers.pane]',
      '# Managed by Pane (Settings > AI & Agents). Pane rewrites this table on launch.',
      'command = "/Applications/Pane.app/Contents/MacOS/Pane"',
      'args = ["/Users/me/.pane/mcp/runpane/dist/cli.js", "mcp"]',
      'env = { ELECTRON_RUN_AS_NODE = "1" }',
      '',
    ].join('\n'));
    await fs.writeFile(cursorPath, JSON.stringify({ mcpServers: { pane: cursorEntry(server) } }));
    const shimPath = await shimFile(dir, 'pane');
    const shim = { command: shimPath, args: ['mcp'], env: {} };
    const claude = fakeClaudeCli(claudePath);
    const target: McpRegistrationTarget = {
      label: 'test',
      server: shim,
      ownedPaths,
      shimPath,
      claude: { configPath: claudePath, run: claude.run },
      codex: { configPath: codexPath },
      cursor: { configPath: cursorPath },
    };

    expect((await syncMcpRegistration(target, true)).map(({ action }) => action)).toEqual(['updated', 'updated', 'updated']);

    expect(JSON.parse(await fs.readFile(claudePath, 'utf8')).mcpServers.pane)
      .toEqual({ type: 'stdio', command: shimPath, args: ['mcp'], env: {} });
    const codex = await fs.readFile(codexPath, 'utf8');
    expect(codex).toContain(`command = ${JSON.stringify(shimPath)}\nargs = ["mcp"]\nenv = {}\n`);
    expect(JSON.parse(await fs.readFile(cursorPath, 'utf8')).mcpServers.pane).toEqual({
      type: 'stdio',
      command: shimPath,
      args: ['mcp'],
      env: { PANE_SESSION_ID: '${env:PANE_SESSION_ID}', PANE_PANEL_ID: '${env:PANE_PANEL_ID}' },
    });
    expect((await syncMcpRegistration(target, true)).map(({ action }) => action)).toEqual(['unchanged', 'unchanged', 'unchanged']);
  });

  it('leaves an entry alone when the file at the shim path is the user\'s own script', async () => {
    const dir = await tempDir();
    const shimPath = await shimFile(dir, 'user');
    const claudePath = path.join(dir, '.claude.json');
    const cursorPath = path.join(dir, 'mcp.json');
    const handAdded = { type: 'stdio', command: shimPath, args: ['mcp', '--read-only'], env: {} };
    await fs.writeFile(claudePath, JSON.stringify({ mcpServers: { pane: handAdded } }));
    await fs.writeFile(cursorPath, JSON.stringify({ mcpServers: { pane: handAdded } }));
    const claude = fakeClaudeCli(claudePath);
    const target: McpRegistrationTarget = {
      label: 'test', server, ownedPaths, shimPath, claude: { configPath: claudePath, run: claude.run }, cursor: { configPath: cursorPath },
    };

    expect((await syncMcpRegistration(target, true)).map(({ action }) => action)).toEqual(['skipped', 'skipped']);
    expect((await syncMcpRegistration(target, false)).map(({ action }) => action)).toEqual(['skipped', 'skipped']);
    expect(claude.calls).toEqual([]);
    expect(JSON.parse(await fs.readFile(claudePath, 'utf8')).mcpServers.pane).toEqual(handAdded);
    expect(JSON.parse(await fs.readFile(cursorPath, 'utf8')).mcpServers.pane).toEqual(handAdded);
  });
});

describe.skipIf(process.platform === 'win32')('packaged Pane on macOS and Linux', () => {
  const savedEnv = { ...process.env };
  afterEach(async () => {
    process.env = { ...savedEnv };
    clearShellPathCache();
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it('registers the runpane shim, which starts runpane mcp as Node when the client drops the entry env', async () => {
    const root = await tempDir();
    const paneDir = path.join(root, 'pane-data');
    const codexHome = path.join(root, 'home', '.codex');
    await fs.mkdir(codexHome, { recursive: true });
    // Stands in for the bundled runpane: reports how it was started.
    const cli = path.join(root, 'cli.cjs');
    await fs.writeFile(cli, 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE, paneDir: process.env.PANE_DIR }))');
    // Startup installs the shim before the registration sync runs.
    installRunpaneShim({ appDirectory: paneDir, bundledCliPath: cli, execPath: process.execPath });
    // Agent detection reads the login-shell PATH: keep this machine's claude, codex, and cursor out of it.
    Object.assign(process.env, {
      PANE_DIR: paneDir, HOME: path.join(root, 'home'), CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: path.join(root, 'home', '.claude'),
      PATH: '/usr/bin:/bin', SHELL: '/bin/sh',
    });
    clearShellPathCache();

    await syncPaneMcpForApp({
      isPackaged: true,
      config: { agentContext: { registerMcp: true, mcpToolsets: ['all'] }, claudeExecutablePath: undefined },
      getProjects: () => [],
    });

    const entry = decodeBoundary(
      JSON.parse(JSON.stringify(parseToml(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8')))),
      boundary.object({ mcp_servers: boundary.object({ pane: boundary.object({ command: boundary.string, args: boundary.array(boundary.string) }) }) }),
    ).mcp_servers.pane;
    expect(entry.command).toBe(path.join(paneDir, 'bin', 'runpane'));
    const clientEnv = { ...savedEnv };
    delete clientEnv.ELECTRON_RUN_AS_NODE;
    delete clientEnv.PANE_DIR;
    const { stdout } = await promisify(execFile)(entry.command, entry.args, { env: clientEnv });
    expect(JSON.parse(stdout)).toEqual({ args: ['mcp', '--toolsets', 'all'], runAsNode: '1', paneDir });
  });
});

it('does not sync user-home registrations or skills in development', () => {
  syncPaneMcpForApp({
    isPackaged: false,
    config: { agentContext: { registerMcp: true }, claudeExecutablePath: undefined },
    getProjects: () => { throw new Error('development sync must not inspect projects'); },
  });
});
