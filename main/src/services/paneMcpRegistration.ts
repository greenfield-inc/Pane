import { getAppExecutablePath, getClaudeConfigDir, getCodexHomeDir } from '../utils/env';
import { execFile } from 'child_process';
import { constants } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import type { Project } from '../database/models';
import type { AppConfig } from '../types/config';
import { getAppDirectory } from '../utils/appDirectory';
import { getShellPath } from '../utils/shellPath';
import { escapeForBash, linuxToUNCPath, windowsPathToWSLMount } from '../utils/wslUtils';
import { parse as parseToml } from 'smol-toml';
import { syncPaneUserSkills, type UserSkillTarget } from './paneUserSkills';
import { PANE_MCP_SERVER_NAME } from './paneMcpNames';
import { isPanePluginEnabled } from './claudePanePlugin';
import { boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { windowsCommandShell } from '../utils/windowsProgram';
import { getRunpaneShimState, PANE_MANAGED_SHIM_MARKER } from './runpaneShim';

const execFileAsync = promisify(execFile);

// Codex stops waiting for a tool after 300 s by default; `notify` waits for a person for hours.
const CODEX_TOOL_TIMEOUT_SEC = 86_400;
/**
 * The calling panel, so `notify` can name its Pane and dock its card there. Claude Code passes its
 * whole environment to MCP servers; Codex and Cursor pass only the variables their entry names.
 */
const PANEL_ENV_VARS = ['PANE_SESSION_ID', 'PANE_PANEL_ID'];
const CLI_TIMEOUT_MS = 30_000;

export interface PaneMcpServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** One machine environment whose user-level agent configs Pane manages (the host, or a WSL distro). */
export interface McpRegistrationTarget {
  label: string;
  server: PaneMcpServerEntry;
  /**
   * A `pane` entry is Pane's own when its first argument is one of these (Pane's runpane copy), or
   * its command is `shimPath` and that file is Pane's managed shim. Pane rewrites those entries and
   * leaves any other `pane` entry alone.
   */
  ownedPaths: string[];
  shimPath?: string;
  /**
   * Present when Claude Code is installed. Writes go through its CLI, which owns ~/.claude.json.
   * `settingsPath` is its user settings.json: while Pane's Claude plugin is on there, the plugin
   * brings the server, so Pane removes its own entry.
   */
  claude?: { configPath: string; settingsPath?: string; run: (args: string[]) => Promise<void> };
  /** Present when Codex is installed. */
  codex?: { configPath: string };
  /** Present when Cursor is installed. */
  cursor?: { configPath: string };
  userSkills?: UserSkillTarget[];
  /** Skill folders where Pane removes its copy whatever the setting, because Pane's Claude plugin carries the skill. */
  retiredUserSkills?: UserSkillTarget[];
}

type RegistrationAction = 'added' | 'updated' | 'removed' | 'unchanged' | 'skipped';

export interface RegistrationOutcome {
  client: 'Claude Code' | 'Codex' | 'Cursor';
  action: RegistrationAction;
  detail?: string;
}

/** Adds, repairs, or removes the `pane` MCP server in every agent config the target has. */
export async function syncMcpRegistration(target: McpRegistrationTarget, enabled: boolean): Promise<RegistrationOutcome[]> {
  const outcomes: RegistrationOutcome[] = [];
  const { claude, codex, cursor } = target;
  if (claude) {
    outcomes.push(await settle('Claude Code', () => syncClaude(claude, target, enabled)));
  }
  if (codex) {
    outcomes.push(await settle('Codex', () => syncCodex(codex.configPath, target.server, enabled)));
  }
  if (cursor) {
    outcomes.push(await settle('Cursor', () => syncCursor(cursor.configPath, target, enabled)));
  }
  return outcomes;
}

async function settle(
  client: RegistrationOutcome['client'],
  sync: () => Promise<Omit<RegistrationOutcome, 'client'>>,
): Promise<RegistrationOutcome> {
  try {
    return { client, ...await sync() };
  } catch (error) {
    return { client, action: 'skipped', detail: error instanceof Error ? error.message : String(error) };
  }
}

async function isPaneEntry(entry: ClaudeEntry, target: McpRegistrationTarget): Promise<boolean> {
  if (entry.args?.[0] !== undefined && target.ownedPaths.includes(entry.args[0])) return true;
  if (!target.shimPath || entry.command !== target.shimPath) return false;
  // A file of that name Pane did not write (the installer leaves it alone) is the user's own command.
  return (await readIfExists(target.shimPath).catch(() => undefined))?.includes(PANE_MANAGED_SHIM_MARKER) === true;
}

async function syncClaude(
  claude: NonNullable<McpRegistrationTarget['claude']>,
  target: McpRegistrationTarget,
  enabled: boolean,
): Promise<Omit<RegistrationOutcome, 'client'>> {
  const { server } = target;
  const current = await readClaudeEntry(claude.configPath);
  // Pane owns only an entry that runs its own runpane; anything else was added by hand.
  if (current && !await isPaneEntry(current, target)) {
    return { action: 'skipped', detail: `${claude.configPath} has a "pane" MCP server that Pane did not add; left it unchanged` };
  }
  const remove = ['mcp', 'remove', PANE_MCP_SERVER_NAME, '--scope', 'user'];
  const plugin = enabled && claude.settingsPath !== undefined && await isPanePluginEnabled(claude.settingsPath);
  if (!enabled || plugin) {
    if (!current) return { action: 'unchanged' };
    await claude.run(remove);
    return plugin ? { action: 'removed', detail: "Pane's Claude plugin is on and brings the server" } : { action: 'removed' };
  }
  if (current && sameClaudeEntry(current, server)) return { action: 'unchanged' };
  // `claude mcp add` refuses to overwrite, so an update is remove + add, with the old entry restored on failure.
  if (current) await claude.run(remove);
  try {
    await claude.run(claudeAddArgs(server));
  } catch (error) {
    const previous = current && claudeEntryAsServer(current);
    if (previous) await claude.run(claudeAddArgs(previous)).catch(() => undefined);
    throw error;
  }
  return { action: current ? 'updated' : 'added' };
}

function claudeAddArgs(server: PaneMcpServerEntry): string[] {
  return [
    'mcp', 'add', PANE_MCP_SERVER_NAME, '--scope', 'user',
    ...Object.entries(server.env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    '--', server.command, ...server.args,
  ];
}

const claudeEntrySchema = boundary.object({
  type: boundary.optional(boundary.string),
  command: boundary.optional(boundary.string),
  args: boundary.optional(boundary.array(boundary.string)),
  env: boundary.optional(boundary.jsonObject),
});
type ClaudeEntry = ReturnType<typeof claudeEntrySchema.decode>;

function claudeEntryAsServer(entry: ClaudeEntry): PaneMcpServerEntry | undefined {
  if (!entry.command) return undefined;
  return {
    command: entry.command,
    args: entry.args ?? [],
    env: Object.fromEntries(Object.entries(entry.env ?? {}).map(([key, value]) => [key, String(value)])),
  };
}

async function readClaudeEntry(configPath: string): Promise<ClaudeEntry | undefined> {
  const text = await readIfExists(configPath);
  if (!text) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const servers = decodeOptionalBoundary(parsed, boundary.object({ mcpServers: boundary.optional(boundary.jsonObject) }))?.mcpServers;
  return servers && decodeOptionalBoundary(servers[PANE_MCP_SERVER_NAME], claudeEntrySchema);
}

function sameClaudeEntry(entry: ClaudeEntry, server: PaneMcpServerEntry): boolean {
  const sortedEnv = (env: JsonObject) => JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b)));
  return (entry.type === undefined || entry.type === 'stdio')
    && entry.command === server.command
    && JSON.stringify(entry.args ?? []) === JSON.stringify(server.args)
    && sortedEnv(entry.env ?? {}) === sortedEnv(server.env);
}

async function syncCursor(configPath: string, target: McpRegistrationTarget, enabled: boolean): Promise<Omit<RegistrationOutcome, 'client'>> {
  const { server } = target;
  // Cursor expands ${env:NAME} from the agent's environment when it starts the server.
  const cursorServer: PaneMcpServerEntry = {
    ...server,
    env: { ...server.env, ...Object.fromEntries(PANEL_ENV_VARS.map(name => [name, `\${env:${name}}`])) },
  };
  const current = await readIfExists(configPath);
  let config: JsonObject = {};
  if (current !== undefined && current.trim() !== '') {
    try {
      config = decodeBoundary(JSON.parse(current), boundary.jsonObject);
    } catch {
      return { action: 'skipped', detail: `${configPath} is not valid JSON; left it unchanged` };
    }
  }
  const servers = config.mcpServers === undefined ? {} : decodeOptionalBoundary(config.mcpServers, boundary.jsonObject);
  if (!servers) return { action: 'skipped', detail: `${configPath} has an invalid mcpServers object; left it unchanged` };
  const existing = servers[PANE_MCP_SERVER_NAME];
  if (existing !== undefined) {
    const entry = decodeOptionalBoundary(existing, claudeEntrySchema);
    if (!entry || !await isPaneEntry(entry, target)) {
      return { action: 'skipped', detail: `${configPath} has a "pane" MCP server that Pane did not add; left it unchanged` };
    }
    if (enabled && sameClaudeEntry(entry, cursorServer) && entry.type === 'stdio') return { action: 'unchanged' };
  } else if (!enabled) return { action: 'unchanged' };

  const nextServers = { ...servers };
  if (enabled) nextServers[PANE_MCP_SERVER_NAME] = { type: 'stdio', ...cursorServer };
  else delete nextServers[PANE_MCP_SERVER_NAME];
  config.mcpServers = nextServers;
  await writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { action: enabled ? (existing === undefined ? 'added' : 'updated') : 'removed' };
}

const CODEX_MANAGED_MARKER = '# Managed by Pane (Settings > AI & Agents). Pane rewrites this table on launch.';

async function syncCodex(configPath: string, server: PaneMcpServerEntry, enabled: boolean): Promise<Omit<RegistrationOutcome, 'client'>> {
  const current = await readIfExists(configPath) ?? '';
  const before = parseTomlConfig(current);
  if (!before) return { action: 'skipped', detail: `${configPath} is not valid TOML; left it unchanged` };
  const table = findManagedCodexTable(current);
  if (!table && before.paneEntry !== undefined) {
    return { action: 'skipped', detail: `${configPath} has a "pane" MCP server that Pane did not write; left it unchanged` };
  }
  const next = enabled ? upsertCodexServer(current, server, table) : removeCodexServer(current, table);
  if (next === current) return { action: 'unchanged' };
  const after = parseTomlConfig(next);
  const expected = enabled ? JSON.stringify(codexEntry(server)) : undefined;
  // Text edits keep the user's comments and formatting; parsing the result proves they changed nothing else.
  if (!after || after.rest !== before.rest || (after.paneEntry && JSON.stringify(after.paneEntry)) !== expected) {
    return { action: 'skipped', detail: `editing ${configPath} would have changed more than Pane's entry; left it unchanged` };
  }
  await writeFileAtomic(configPath, next);
  if (!enabled) return { action: 'removed' };
  return { action: table ? 'updated' : 'added' };
}

function codexEntry(server: PaneMcpServerEntry) {
  return { command: server.command, args: server.args, env: server.env, env_vars: PANEL_ENV_VARS, tool_timeout_sec: CODEX_TOOL_TIMEOUT_SEC };
}

/** The `pane` MCP entry and a JSON fingerprint of everything else, or undefined when the text is not valid TOML. */
function parseTomlConfig(text: string): { paneEntry: JsonValue | undefined; rest: string } | undefined {
  let config: JsonObject;
  try {
    config = decodeBoundary(JSON.parse(JSON.stringify(parseToml(text))), boundary.jsonObject);
  } catch {
    return undefined;
  }
  const servers = decodeOptionalBoundary(config.mcp_servers, boundary.jsonObject);
  const paneEntry = servers?.[PANE_MCP_SERVER_NAME];
  if (servers) {
    const others = { ...servers };
    delete others[PANE_MCP_SERVER_NAME];
    if (Object.keys(others).length > 0) config.mcp_servers = others;
    else delete config.mcp_servers;
  }
  return { paneEntry, rest: JSON.stringify(config) };
}

/** Returns config.toml with Pane's table written in place, or appended when there is none. */
function upsertCodexServer(toml: string, server: PaneMcpServerEntry, table: LineRange | undefined): string {
  const block = renderCodexTable(server);
  if (table) {
    const lines = toml.split('\n');
    return [...lines.slice(0, table.start), ...block, ...lines.slice(table.end)].join('\n');
  }
  if (toml.trim().length === 0) return `${block.join('\n')}\n`;
  const separator = toml.endsWith('\n') ? '\n' : '\n\n';
  return `${toml}${separator}${block.join('\n')}\n`;
}

/** Returns config.toml without Pane's table, collapsing only the blank lines left where it was. */
function removeCodexServer(toml: string, table: LineRange | undefined): string {
  if (!table) return toml;
  const lines = toml.split('\n');
  lines.splice(table.start, table.end - table.start);
  const junction = table.start;
  const blankAt = (index: number) => index < lines.length && lines[index].trim() === '';
  // Drop the separator blank lines Pane's table leaves behind: doubled ones mid-file, leading ones at the top.
  while (blankAt(junction) && (junction === 0 ? lines.length > 1 : blankAt(junction - 1))) {
    lines.splice(junction, 1);
  }
  return lines.join('\n');
}

function renderCodexTable(server: PaneMcpServerEntry): string[] {
  const entry = codexEntry(server);
  const env = Object.entries(entry.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ');
  return [
    `[mcp_servers.${PANE_MCP_SERVER_NAME}]`,
    CODEX_MANAGED_MARKER,
    `command = ${JSON.stringify(entry.command)}`,
    `args = [${entry.args.map((arg) => JSON.stringify(arg)).join(', ')}]`,
    `env = ${env ? `{ ${env} }` : '{}'}`,
    `env_vars = [${entry.env_vars.map((name) => JSON.stringify(name)).join(', ')}]`,
    `tool_timeout_sec = ${entry.tool_timeout_sec}`,
  ];
}

interface LineRange { start: number; end: number }

const PANE_TABLE_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*pane\s*\]\s*$/;
const ANY_TABLE_HEADER = /^\s*\[/;

/**
 * Line range [start, end) of the `[mcp_servers.pane]` table Pane wrote (header followed by its marker),
 * ending at the table's last key so comments that introduce the next table stay put.
 */
function findManagedCodexTable(toml: string): LineRange | undefined {
  const lines = toml.split('\n');
  const start = lines.findIndex((line, index) => PANE_TABLE_HEADER.test(line) && lines[index + 1]?.trim() === CODEX_MANAGED_MARKER);
  if (start === -1) return undefined;
  let end = start + 2;
  while (end < lines.length && !ANY_TABLE_HEADER.test(lines[end])) end++;
  while (end > start + 2 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
  return { start, end };
}

/** Replaces the file in one rename so a crash or a concurrent reader never sees half a config. Follows symlinks. */
async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  const target = await fs.realpath(filePath).catch(() => filePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const mode = (await fs.stat(target).catch(() => undefined))?.mode;
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temp, content, mode === undefined ? undefined : { mode });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (decodeOptionalBoundary(error, boundary.object({ code: boundary.literal('ENOENT') }))) return undefined;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Targets for this machine

interface PaneMcpHost {
  /** The Pane binary, which runs the MCP script as Node with ELECTRON_RUN_AS_NODE. */
  executable: string;
  /** Stable path of the runpane entrypoint Pane copies out of the app bundle for that command. */
  scriptPath: string;
  /**
   * `<PANE_DIR>/bin/runpane`, which sets Node mode itself, so a client that drops the entry's env
   * still gets a Node process and never a Pane app process. Absent on Windows and when Pane could
   * not install it this launch.
   */
  shimPath?: string;
  /** Pane data directory; passed as PANE_DIR when it is not the default. */
  paneDir: string;
  /** `runpane mcp --toolsets`; the server's default (core) when absent. */
  toolsets?: string[];
  claudeExecutablePath?: string;
}

function mcpArgs(host: PaneMcpHost): string[] {
  return host.toolsets && host.toolsets.length > 0 ? ['mcp', '--toolsets', host.toolsets.join(',')] : ['mcp'];
}

/** The Pane binary in Node mode running Pane's runpane copy: for Windows, WSL, and a host without the shim. */
function binaryServer(host: PaneMcpHost, executable: string, forWsl: boolean): PaneMcpServerEntry {
  return { command: executable, args: [host.scriptPath, ...mcpArgs(host)], env: serverEnv(host.paneDir, { runAsNode: true, forWsl }) };
}

/** The host's own agent configs. */
async function buildHostTarget(host: PaneMcpHost): Promise<McpRegistrationTarget> {
  const target: McpRegistrationTarget = {
    label: 'this machine',
    server: host.shimPath
      ? { command: host.shimPath, args: mcpArgs(host), env: serverEnv(host.paneDir, { runAsNode: false, forWsl: false }) }
      : binaryServer(host, host.executable, false),
    // Entries in either form are Pane's, so each launch moves the registration to the current form.
    ownedPaths: [host.scriptPath],
    shimPath: process.platform === 'win32' ? undefined : path.join(host.paneDir, 'bin', 'runpane'),
    userSkills: [],
  };

  const claude = host.claudeExecutablePath || await findExecutable('claude');
  if (claude) {
    const claudeDir = getClaudeConfigDir();
    const settingsPath = path.join(claudeDir, 'settings.json');
    target.claude = {
      configPath: path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || os.homedir(), '.claude.json'),
      settingsPath,
      run: (args) => runHostCli(claude, args),
    };
    // Pane's Claude plugin carries this skill too, so Pane's copy steps aside while the plugin is on.
    if (!await isPanePluginEnabled(settingsPath)) target.userSkills?.push({ client: 'Claude Code', skillsRoot: path.join(claudeDir, 'skills') });
    else target.retiredUserSkills = [{ client: 'Claude Code', skillsRoot: path.join(claudeDir, 'skills') }];
  }
  const codexHome = getCodexHomeDir();
  if (await exists(codexHome) || await findExecutable('codex')) {
    target.codex = { configPath: path.join(codexHome, 'config.toml') };
    target.userSkills?.push({ client: 'Codex', skillsRoot: path.join(codexHome, 'skills') });
  }
  const cursorHome = path.join(os.homedir(), '.cursor');
  if (await exists(cursorHome) || await findExecutable('cursor') || await findExecutable('agent') || await findExecutable('cursor-agent')) {
    target.cursor = { configPath: path.join(cursorHome, 'mcp.json') };
    target.userSkills?.push({ client: 'Cursor', skillsRoot: path.join(cursorHome, 'skills') });
  }
  return target;
}

/**
 * A WSL distro's configs. Agents there run the Windows Pane binary through WSL
 * interop, so the MCP server talks to the Windows Pane daemon.
 */
async function buildWslTarget(host: PaneMcpHost, distro: string): Promise<McpRegistrationTarget | undefined> {
  const probe = await runWsl(distro, [
    'command -v claude >/dev/null && echo claude=1',
    '{ [ -d "${CODEX_HOME:-$HOME/.codex}" ] || command -v codex >/dev/null; } && echo codex=1',
    '{ [ -d "$HOME/.cursor" ] || command -v cursor >/dev/null || command -v agent >/dev/null || command -v cursor-agent >/dev/null; } && echo cursor=1',
    'echo "cursorHome=$HOME/.cursor"',
    'echo "codexHome=${CODEX_HOME:-$HOME/.codex}"',
    'echo "claudeHome=${CLAUDE_CONFIG_DIR:-$HOME}"',
    'echo "claudeSkillsHome=${CLAUDE_CONFIG_DIR:-$HOME/.claude}"',
    `echo "exe=$(wslpath -u ${escapeForBash(host.executable)})"`,
  ].join('; ')).catch(() => undefined);
  if (probe === undefined) return undefined;
  const values = Object.fromEntries(probe.split('\n').map((line) => line.trim().split('=')).filter((pair) => pair.length >= 2)
    .map(([key, ...rest]) => [key, rest.join('=')]));

  const target: McpRegistrationTarget = {
    label: `WSL (${distro})`,
    // wslpath honors a custom automount root; /mnt/<drive> is the default if it is unavailable.
    server: binaryServer(host, values.exe?.startsWith('/') ? values.exe : windowsPathToWSLMount(host.executable), true),
    ownedPaths: [host.scriptPath],
    userSkills: [],
  };
  if (values.claude === '1' && values.claudeHome?.startsWith('/')) {
    target.claude = {
      configPath: linuxToUNCPath(`${values.claudeHome}/.claude.json`, distro),
      run: async (args) => { await runWsl(distro, ['claude', ...args].map(escapeForBash).join(' ')); },
    };
    if (values.claudeSkillsHome?.startsWith('/')) {
      target.userSkills?.push({ client: 'Claude Code', skillsRoot: linuxToUNCPath(`${values.claudeSkillsHome}/skills`, distro) });
    }
  }
  if (values.codex === '1' && values.codexHome?.startsWith('/')) {
    target.codex = { configPath: linuxToUNCPath(`${values.codexHome}/config.toml`, distro) };
    target.userSkills?.push({ client: 'Codex', skillsRoot: linuxToUNCPath(`${values.codexHome}/skills`, distro) });
  }
  if (values.cursor === '1' && values.cursorHome?.startsWith('/')) {
    target.cursor = { configPath: linuxToUNCPath(`${values.cursorHome}/mcp.json`, distro) };
    target.userSkills?.push({ client: 'Cursor', skillsRoot: linuxToUNCPath(`${values.cursorHome}/skills`, distro) });
  }
  return target;
}

/**
 * ELECTRON_RUN_AS_NODE runs the Pane binary as Node; WSLENV carries the variables across WSL interop to Pane.exe.
 * This relies on Electron's RunAsNode fuse staying enabled: flipping it off breaks every registration.
 */
function serverEnv(paneDir: string, options: { runAsNode: boolean; forWsl: boolean }): PaneMcpServerEntry['env'] {
  const entries: [string, string][] = options.runAsNode ? [['ELECTRON_RUN_AS_NODE', '1']] : [];
  if (!isDefaultPaneDir(paneDir)) entries.push(['PANE_DIR', paneDir]);
  if (options.forWsl) entries.push(['WSLENV', [...entries.map(([name]) => name), ...PANEL_ENV_VARS].join(':')]);
  return Object.fromEntries(entries);
}

function isDefaultPaneDir(paneDir: string): boolean {
  return path.resolve(paneDir) === path.resolve(os.homedir(), '.pane');
}

async function runHostCli(executable: string, args: string[]): Promise<void> {
  const env = { ...process.env, PATH: getShellPath() };
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    // npm installs claude as a .cmd shim, which only cmd.exe can run. Arguments are paths and
    // KEY=value pairs without quotes, so wrapping each in double quotes is enough.
    const line = [executable, ...args].map((arg) => `"${arg}"`).join(' ');
    await execFileAsync(windowsCommandShell(), ['/d', '/s', '/c', `"${line}"`], { env, timeout: CLI_TIMEOUT_MS, windowsHide: true, windowsVerbatimArguments: true });
    return;
  }
  await execFileAsync(executable, args, { env, timeout: CLI_TIMEOUT_MS, windowsHide: true });
}

async function runWsl(distro: string, command: string): Promise<string> {
  // A login shell loads the PATH where claude and codex usually live (~/.local/bin, nvm).
  const { stdout } = await execFileAsync('wsl.exe', ['-d', distro, '--', 'bash', '-lc', command], {
    timeout: CLI_TIMEOUT_MS,
    windowsHide: true,
    encoding: 'utf8',
  });
  return stdout;
}

async function findExecutable(name: string): Promise<string | undefined> {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of getShellPath().split(path.delimiter).filter(Boolean)) {
    for (const candidate of names) {
      const fullPath = path.join(dir, candidate);
      try {
        await fs.access(fullPath, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
        return fullPath;
      } catch {
        // keep searching
      }
    }
  }
  return undefined;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// App entry point

/** Where main's build puts the bundled runpane CLI (see main/build-runpane.js). */
const BUNDLED_RUNPANE_DIR = path.join(__dirname, '..', '..', '..', 'runpane');

let syncQueue: Promise<void> = Promise.resolve();

/**
 * Applies the "Register Pane tools" setting to every installed Claude Code, Codex, and Cursor on this
 * machine, one sync at a time so a settings toggle cannot interleave with the launch sync.
 * Only packaged builds register: a dev build would point every agent at a worktree.
 */
export function syncPaneMcpForApp(options: {
  isPackaged: boolean;
  config: Pick<AppConfig, 'agentContext' | 'claudeExecutablePath'>;
  /** Saved repositories; their WSL distros get registrations on Windows. */
  getProjects: () => Pick<Project, 'wsl_enabled' | 'wsl_distribution'>[];
}): Promise<void> {
  if (!options.isPackaged) return syncQueue;
  syncQueue = syncQueue
    .then(() => syncRegistrations(options.config.agentContext?.registerMcp !== false, options))
    .catch((error) => console.warn('[PaneMcp] Registration sync failed:', error));
  return syncQueue;
}

async function syncRegistrations(
  enabled: boolean,
  options: Pick<Parameters<typeof syncPaneMcpForApp>[0], 'config' | 'getProjects'>,
): Promise<void> {
  const paneDir = getAppDirectory();
  // A stable copy outside the app bundle survives app updates and AppImage remounts.
  const scriptPath = path.join(paneDir, 'mcp', 'runpane', 'dist', 'cli.js');
  // Startup installs the shim before this first runs. Windows keeps the binary: Claude Code there
  // would need `cmd /c` to start runpane.cmd, and WSL agents need the Windows binary anyway.
  const shim = process.platform === 'win32' ? null : getRunpaneShimState();
  if (enabled && !shim) await installRunpaneCopy(path.join(paneDir, 'mcp', 'runpane'));
  const host: PaneMcpHost = {
    // An AppImage's execPath is a per-launch mount; APPIMAGE is the stable file.
    executable: getAppExecutablePath(),
    scriptPath,
    shimPath: shim?.shimPath,
    paneDir,
    toolsets: options.config.agentContext?.mcpToolsets,
    claudeExecutablePath: options.config.claudeExecutablePath,
  };
  // Remember which distros were registered so turning the setting off also cleans a distro whose repos are gone.
  const distroRecord = path.join(paneDir, 'mcp', 'wsl-distros.json');
  const wslDistros = new Set<string>();
  if (process.platform === 'win32') {
    for (const project of options.getProjects()) {
      if (project.wsl_enabled && project.wsl_distribution) wslDistros.add(project.wsl_distribution);
    }
    if (!enabled) for (const distro of await readDistroRecord(distroRecord)) wslDistros.add(distro);
  }
  const wslTargets = await Promise.all([...wslDistros].map((distro) => buildWslTarget(host, distro)));
  const targets = [await buildHostTarget(host), ...wslTargets];
  if (process.platform === 'win32') {
    const registered = enabled ? [...wslDistros].filter((_, index) => wslTargets[index]) : [];
    await writeFileAtomic(distroRecord, `${JSON.stringify(registered)}\n`);
  }
  await Promise.all(targets.map(async (target) => {
    if (!target) return;
    await syncPaneUserSkills(target.userSkills ?? [], enabled);
    await syncPaneUserSkills(target.retiredUserSkills ?? [], false);
    for (const outcome of await syncMcpRegistration(target, enabled)) {
      if (outcome.action === 'unchanged') continue;
      const detail = outcome.detail ? `: ${outcome.detail}` : '';
      console.log(`[PaneMcp] ${outcome.client} on ${target.label}: ${outcome.action} the "${PANE_MCP_SERVER_NAME}" MCP server${detail}`);
    }
  }));
}

async function installRunpaneCopy(destination: string): Promise<void> {
  for (const file of ['package.json', path.join('dist', 'cli.js'), path.join('dist', 'docs-index.json')]) {
    const source = await fs.readFile(path.join(BUNDLED_RUNPANE_DIR, file));
    const target = path.join(destination, file);
    const current = await fs.readFile(target).catch(() => undefined);
    if (current && current.equals(source)) continue;
    // Atomic, so an agent starting the MCP server mid-update never loads half a file.
    await writeFileAtomic(target, source);
  }
}

async function readDistroRecord(recordPath: string): Promise<string[]> {
  const text = await readIfExists(recordPath).catch(() => undefined);
  if (!text) return [];
  try {
    return decodeBoundary(JSON.parse(text), boundary.array(boundary.string));
  } catch {
    return [];
  }
}
