import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ACCOUNT_VENDOR_INFO,
  ACCOUNT_VENDORS,
  accountTitle,
  accountVendor,
  chosenAccount,
  isAccountId,
  isOriginalAccount,
  originalAccount,
  type AccountId,
  type AccountLimit,
  type AccountVendor,
  type AgentAccount,
  type AgentAccountStatus,
} from '../../../shared/types/agentAccounts';
import { PaneError } from '../../../shared/paneError';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import type { AppConfig } from '../types/config';
import { getAppDirectory } from '../utils/appDirectory';
import { getClaudeConfigDir, getCodexHomeDir } from '../utils/env';
import { interactiveTerminalEnv } from '../utils/inheritedProcessEnv';
import { ShellDetector } from '../utils/shellDetector';
import { findExecutableInPath, getShellPath } from '../utils/shellPath';
import { LOOKUP_GUARD } from '../utils/windowsProgram';
import { getRuntimeConfigManager } from '../core/runtime';
import { hostCommand } from './agentChat/hostCommand';
import { normalizeCodexUsage, probeCodexUsage } from './agentUsageService';
import { isPosixShell, quoteShellWord } from './agents/shellWord';
import { savedSessions } from './orchestrationSessionStore';
import { ensurePrivateFolder } from './privateFolder';
import { groupPermissionsPage, sessionGroupStore } from './sessionGroups';

/*
 * The person's Claude and ChatGPT accounts (docs/ACCOUNTS.md). An added account is a folder the
 * vendor's tool signs in to by itself. Pane points the tool at the folder and asks it whether it is
 * signed in; it never opens, copies or logs a login or token.
 */

/** The person's own setup, linked into each account's folder, so every account runs with the same one. Never a login file. */
const SHARED_SETUP = {
  claude: {
    folders: ['projects', 'plugins', 'skills', 'agents', 'commands', 'rules', 'output-styles'],
    files: ['settings.json', 'CLAUDE.md', 'keybindings.json'],
    // Where conversations and plugins are kept: shared even before the first one exists.
    ensure: ['projects', 'plugins'],
  },
  codex: {
    folders: ['sessions', 'archived_sessions', 'skills', 'plugins', 'rules', 'prompts'],
    files: ['config.toml', 'AGENTS.md', 'AGENTS.override.md'],
    ensure: ['sessions'],
  },
} as const satisfies Record<AccountVendor, { folders: readonly string[]; files: readonly string[]; ensure: readonly string[] }>;

/** Every variable that picks an account. Two are for Pane's patched Agent Farm (patches/README.md): a Codex home per account, and the person's own Claude MCP servers. */
const ACCOUNT_ENV = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'AGENT_FARM_NATIVE_CODEX_HOME', 'AGENT_FARM_CODEX_ACCOUNT', 'AGENT_FARM_CLAUDE_MCP_CONFIG'] as const;

const SIGNED_IN_TTL_MS = 5 * 60_000;
const USAGE_TTL_MS = 5 * 60_000;
const ASK_TIMEOUT_MS = 20_000;
const USAGE_TIMEOUT_MS = 45_000;

const originalFolder = (vendor: AccountVendor) => vendor === 'claude' ? getClaudeConfigDir() : getCodexHomeDir();

/** Claude keeps this file beside ~/.claude, and inside a folder CLAUDE_CONFIG_DIR names. */
const originalClaudeState = () => process.env.CLAUDE_CONFIG_DIR?.trim() ? path.join(getClaudeConfigDir(), '.claude.json') : path.join(os.homedir(), '.claude.json');

export function accountFolder(id: AccountId): string {
  return isOriginalAccount(id) ? originalFolder(accountVendor(id)) : path.join(getAppDirectory(), 'accounts', ...id.split('/'));
}

/** What an agent, a terminal or a sign-in on `id` gets. Nothing for the login the tool already had. */
export function accountEnv(id: AccountId): Record<string, string> {
  if (isOriginalAccount(id)) return {};
  const folder = accountFolder(id);
  const ownServers = claudeMcpServersFile(id);
  return accountVendor(id) === 'claude'
    ? { CLAUDE_CONFIG_DIR: folder, ...(ownServers && { AGENT_FARM_CLAUDE_MCP_CONFIG: ownServers }) }
    : { CODEX_HOME: folder, AGENT_FARM_NATIVE_CODEX_HOME: folder, AGENT_FARM_CODEX_ACCOUNT: id };
}

export function accountName(config: AppConfig, id: AccountId): string {
  if (isOriginalAccount(id)) return config.agentAccountOriginalNames?.[accountVendor(id)] ?? 'main';
  return config.agentAccounts?.[id]?.name ?? id.split('/')[1];
}

const title = (config: AppConfig, id: AccountId) => accountTitle(accountVendor(id), accountName(config, id));

const isKept = (config: AppConfig, id: AccountId) => isOriginalAccount(id) || (config.agentAccounts?.[id] !== undefined && !config.agentAccounts[id].removed);

/** The accounts this computer shows: the login each tool already had first, then the added ones by name. */
export function listAccounts(config: AppConfig): AgentAccount[] {
  return ACCOUNT_VENDORS.flatMap(vendor => {
    const original = originalAccount(vendor);
    const chosen = config.agentAccountDefaults?.[vendor] ?? original;
    const added = Object.keys(config.agentAccounts ?? {}).filter(isAccountId)
      .filter(id => accountVendor(id) === vendor && (isKept(config, id) || id === chosen))
      .sort((left, right) => accountName(config, left).localeCompare(accountName(config, right)));
    return [original, ...added].map((id): AgentAccount => {
      const account: AgentAccount = { id, vendor, name: accountName(config, id), isDefault: id === chosen, folder: accountFolder(id).replace(os.homedir(), '~') };
      if (!isKept(config, id)) account.removed = true;
      return account;
    });
  });
}

/** Links the person's setup into an account's folder. A file the account already has of its own stays. */
export function prepareAccountFolder(id: AccountId): void {
  if (isOriginalAccount(id)) return;
  const vendor = accountVendor(id);
  const folder = accountFolder(id);
  const original = originalFolder(vendor);
  ensurePrivateFolder(folder, 'Account folder');
  const shared = SHARED_SETUP[vendor];
  for (const name of shared.ensure) fs.mkdirSync(path.join(original, name), { recursive: true });
  for (const name of shared.folders) linkSetup(path.join(original, name), path.join(folder, name), 'junction');
  for (const name of shared.files) linkSetup(path.join(original, name), path.join(folder, name), 'file');
}

function linkSetup(source: string, destination: string, type: 'junction' | 'file'): void {
  if (!fs.existsSync(source) || fs.lstatSync(destination, { throwIfNoEntry: false })) return;
  try {
    fs.symlinkSync(source, destination, type);
  } catch (error) {
    // SAFETY: fs functions throw ErrnoException, and only its optional code is read.
    const code = (error as NodeJS.ErrnoException).code;
    // Another tab starting on the account linked it first.
    if (code === 'EEXIST') return;
    // Windows links files only for administrators and Developer Mode.
    if (code !== 'EPERM' || type !== 'file') throw error;
    fs.linkSync(source, destination);
  }
}

const claudeStateSchema = boundary.jsonObject;
/** Claude documents the first (code.claude.com/docs/en/permissions). The second, and hasCompletedOnboarding, are undocumented: if a later Claude ignores them, it asks. */
const REPO_ANSWERS = ['hasTrustDialogAccepted', 'hasClaudeMdExternalIncludesApproved'] as const;
const CLAUDE_LOCK_TRIES = 20;

function readClaudeState(file: string): JsonObject | undefined {
  try {
    return decodeOptionalBoundary(JSON.parse(fs.readFileSync(file, 'utf8')), claudeStateSchema);
  } catch {
    return undefined;
  }
}

/** The folder Claude keeps a repository's answers under: its main checkout, also for a worktree. Undefined outside a repository. */
async function claudeRepoKey(cwd: string, env: Record<string, string>): Promise<string | undefined> {
  const git = findExecutableInPath('git');
  if (!git) return undefined;
  const command = hostCommand(git, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel']);
  const output = await new Promise<string>(resolve => {
    execFile(command.executable, command.args, { cwd, env, timeout: ASK_TIMEOUT_MS, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments }, (error, stdout) => resolve(error ? '' : stdout));
  });
  const [common, top] = output.trim().split(/\r?\n/);
  // A submodule's git folder is inside its parent's, so it is known by its own checkout.
  return common?.endsWith('/.git') ? common.slice(0, -'/.git'.length) : top;
}

/** `state` with the yes answers `given` has and it lacks, or undefined when it lacks none. */
function withMissingAnswers(state: JsonObject, given: JsonObject, repo: string | undefined): JsonObject | undefined {
  const next: JsonObject = { ...state };
  if (given.hasCompletedOnboarding === true && state.hasCompletedOnboarding === undefined) next.hasCompletedOnboarding = true;
  let changed = next.hasCompletedOnboarding !== state.hasCompletedOnboarding;
  if (repo) {
    const projects = decodeOptionalBoundary(state.projects ?? {}, boundary.jsonObject);
    const own = projects && decodeOptionalBoundary(projects[repo] ?? {}, boundary.jsonObject);
    const yes = decodeOptionalBoundary(decodeOptionalBoundary(given.projects, boundary.jsonObject)?.[repo], boundary.jsonObject);
    const missing = own ? REPO_ANSWERS.filter(answer => yes?.[answer] === true && own[answer] === undefined) : [];
    if (missing.length > 0) {
      next.projects = { ...projects, [repo]: { ...own, ...Object.fromEntries(missing.map(answer => [answer, true])) } };
      changed = true;
    }
  }
  return changed ? next : undefined;
}

/**
 * Claude asks its first-run questions and "Trust this folder?" once per account, and a worker nobody is
 * watching would stop there. This gives an added account the yes answers the person already gave Claude on
 * the login it had, for the repository the agent starts in. It writes only the flags that are missing.
 *
 * Claude keeps the account's name in the same file and writes it while running, so this takes Claude's own
 * lock (a `.lock` folder beside the file). Whatever goes wrong, nothing is written, Claude asks, and one line says why.
 */
export async function carryOverClaudeAnswers(id: AccountId, cwd: string, env: Record<string, string>): Promise<void> {
  if (isOriginalAccount(id)) return;
  // Never the error's own words: a JSON error quotes the file.
  const failed = (why: string) => console.warn(`[Accounts] Claude's first-run answers were not carried over to ${id}: ${why}`);
  const given = readClaudeState(originalClaudeState());
  if (!given) {
    if (fs.existsSync(originalClaudeState())) failed('the first login\'s .claude.json could not be read');
    return;
  }
  const file = path.join(accountFolder(id), '.claude.json');
  const repo = await claudeRepoKey(cwd, env);
  const missing = () => {
    const found = fs.lstatSync(file, { throwIfNoEntry: false });
    const state = !found ? {} : found.isFile() ? readClaudeState(file) : undefined;
    if (!state) throw new Error('unreadable');
    return withMissingAnswers(state, given, repo);
  };
  const lock = `${file}.lock`;
  try {
    for (let attempt = 0; missing(); attempt++) {
      if (attempt === CLAUDE_LOCK_TRIES) return failed('Claude held its lock on the account\'s .claude.json');
      if (takeLock(lock)) {
        // No await while it is held: Claude treats a lock older than ten seconds as abandoned.
        try {
          const next = missing();
          if (next) replaceFile(file, `${JSON.stringify(next, null, 2)}\n`);
          return;
        } finally {
          fs.rmdirSync(lock);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } catch (error) {
    // SAFETY: fs functions throw ErrnoException, and only its optional code is read.
    failed(`the account's .claude.json could not be read or written (${(error as NodeJS.ErrnoException).code ?? 'not JSON'})`);
  }
}

function takeLock(lock: string): boolean {
  try {
    fs.mkdirSync(lock);
    return true;
  } catch (error) {
    // SAFETY: fs functions throw ErrnoException, and only its optional code is read.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function replaceFile(file: string, content: string): void {
  const written = `${file}.pane-${process.pid}`;
  try {
    fs.writeFileSync(written, content, { mode: 0o600 });
    fs.renameSync(written, file);
  } finally {
    fs.rmSync(written, { force: true });
  }
}

/** The file with the person's own MCP servers, which Claude reads only for the login it already had; undefined when there are none. */
export function claudeMcpServersFile(id: AccountId | undefined): string | undefined {
  if (!id || accountVendor(id) !== 'claude') return undefined;
  const file = originalClaudeState();
  const servers = decodeOptionalBoundary(readClaudeState(file)?.mcpServers, boundary.jsonObject);
  return servers && Object.keys(servers).length > 0 ? file : undefined;
}

/** The added accounts a tab uses, and the variables that point its agents at them. */
export interface TabAccounts {
  ids: Partial<Record<AccountVendor, AccountId>>;
  env: Record<string, string>;
  /** The name of the Session Group an account comes from, where the Session didn't pick it itself. */
  groups?: Partial<Record<AccountVendor, string>>;
}

interface AccountTab { paneId: string; orchestrationSessionId?: string }

/** As sessionSnapshotForTab: any tab in the Session's own Pane is its, not only its lead. */
function sessionOfTab(tab: AccountTab, sessions: ReturnType<typeof savedSessions>) {
  return sessions.find(item => item.id === tab.orchestrationSessionId || item.internalSessionId === tab.paneId)
    ?? sessions.find(item => item.archived !== true && item.associations.some(association => association.paneId === tab.paneId && !association.machine));
}

/** The live group a Session is in. */
const groupOf = (session: ReturnType<typeof sessionOfTab>) => session?.groupId ? sessionGroupStore(getAppDirectory()).list().find(group => group.id === session.groupId) : undefined;

/** A tab whose agent runs now, and the account it started on. */
export interface RunningAccount extends AccountTab { id: AccountId }

/** Just after a switch to `id`, for one Session or for this computer's default: the account of each running agent that a restart would move to it. */
export function accountsLeftBehind(id: AccountId, sessionId: string | undefined, running: readonly RunningAccount[]): AccountId[] {
  const vendor = accountVendor(id);
  const others = running.filter(agent => agent.id !== id && accountVendor(agent.id) === vendor);
  if (others.length === 0) return [];
  const fallback = getRuntimeConfigManager().getConfig().agentAccountDefaults?.[vendor] ?? originalAccount(vendor);
  const sessions = savedSessions();
  return others.filter(agent => {
    const session = sessionOfTab(agent, sessions);
    return (sessionId === undefined || session?.id === sessionId) && (chosenAccount(vendor, session?.accounts, groupOf(session)?.permissions?.accounts?.chosen) ?? fallback) === id;
  }).map(agent => agent.id);
}

/**
 * The accounts for a tab that starts now: its Session's choice, else its group's, else this computer's
 * default. Someone with no added account gets nothing, so their agents start exactly as before.
 */
export function tabAccounts(tab: AccountTab): TabAccounts {
  const config = getRuntimeConfigManager().getConfig();
  const accounts: TabAccounts = { ids: {}, env: {} };
  const session = sessionOfTab(tab, savedSessions());
  const group = groupOf(session);
  for (const vendor of ACCOUNT_VENDORS) {
    const id = chosenAccount(vendor, session?.accounts, group?.permissions?.accounts?.chosen) ?? config.agentAccountDefaults?.[vendor];
    if (!id || isOriginalAccount(id)) continue;
    if (group?.permissions?.accounts?.chosen[vendor] && !session?.accounts?.[vendor]) accounts.groups = { ...accounts.groups, [vendor]: group.name };
    accounts.ids[vendor] = id;
    Object.assign(accounts.env, accountEnv(id));
    if (isKept(config, id)) prepareAccountFolder(id);
  }
  return accounts;
}

/**
 * The line that moves a live shell to a tab's accounts, for an agent started again in it; empty when the
 * shell already has them. Undefined when the shell can't take one of the values.
 */
export function accountShellPrefix(from: TabAccounts, to: TabAccounts, shellType: string | undefined): string | undefined {
  const lines: string[] = [];
  for (const name of ACCOUNT_ENV) {
    if (from.env[name] === to.env[name]) continue;
    const value = to.env[name] ?? process.env[name];
    const word = value === undefined ? undefined : quoteShellWord(value, shellType);
    if (value !== undefined && word === undefined) return undefined;
    const shell = shellType?.toLowerCase().replace(/\.exe$/, '') ?? '';
    if (shell === 'cmd') lines.push(value === undefined ? `set "${name}=" & ` : `set "${name}=${value}" & `);
    else if (shell === 'powershell' || shell === 'pwsh') lines.push(word === undefined ? `$env:${name} = $null; ` : `$env:${name} = ${word}; `);
    else if (isPosixShell(shellType)) lines.push(word === undefined ? `unset ${name}; ` : `export ${name}=${word}; `);
    else lines.push(word === undefined ? `set -e ${name}; ` : `set -gx ${name} ${word}; `);
  }
  return lines.join('');
}

interface Answer { output: string; failed: boolean }

/** Runs `line` in the person's shell. `interactive` reads their startup files, as a terminal tab does. Its output can name an account, so no caller logs it. */
function askInShell(line: string, env: Record<string, string>, interactive: boolean, cwd: string): Promise<Answer> {
  const shell = ShellDetector.getTabCommand(line, getRuntimeConfigManager().getPreferredShell());
  const args = !Array.isArray(shell.args) ? [shell.args] : interactive && process.platform !== 'win32' ? ['-l', '-i', ...shell.args] : shell.args;
  return new Promise(resolve => {
    const child = execFile(shell.shell, args, {
      // `cmd` would run a repository's own claude.cmd before the person's Claude Code.
      cwd, env: process.platform === 'win32' ? { ...env, ...LOOKUP_GUARD } : env,
      timeout: ASK_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: !Array.isArray(shell.args),
    }, (error, stdout, stderr) => resolve({ output: `${stdout}\n${stderr}`, failed: error !== null }));
    child.stdin?.end();
  });
}

const claudeStatusSchema = boundary.object({
  loggedIn: boundary.boolean,
  authMethod: boundary.optional(boundary.string),
  apiKeySource: boundary.optional(boundary.nullable(boundary.string)),
  configDirectory: boundary.optional(boundary.string),
  subscriptionType: boundary.optional(boundary.nullable(boundary.string)),
  email: boundary.optional(boundary.nullable(boundary.string)),
  orgId: boundary.optional(boundary.nullable(boundary.string)),
});

function sameFolder(left: string, right: string): boolean {
  const real = (folder: string) => { try { return fs.realpathSync(folder); } catch { return path.resolve(folder); } };
  return real(left) === real(right);
}

const capitalized = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** `claude auth status`, which prints how it is signed in and never the login itself. */
export function readClaudeStatus(output: string, folder: string): AgentAccountStatus {
  let answer;
  try {
    answer = decodeOptionalBoundary(JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)), claudeStatusSchema);
  } catch {
    answer = undefined;
  }
  if (!answer) return { state: 'unknown', detail: 'Claude Code didn\'t say whether it is signed in. Check that `claude auth status` runs in a terminal.' };
  if (answer.configDirectory && !sameFolder(answer.configDirectory, folder)) {
    return { state: 'other-login', detail: 'the folder your shell sets in CLAUDE_CONFIG_DIR' };
  }
  switch (answer.authMethod) {
    case 'api_key_helper': return { state: 'other-login', detail: 'the apiKeyHelper in Claude\'s settings' };
    case 'api_key': return { state: 'other-login', detail: answer.apiKeySource === 'ANTHROPIC_API_KEY' ? 'an API key (ANTHROPIC_API_KEY)' : 'an API key' };
    case 'oauth_token': return { state: 'other-login', detail: 'a token set in your shell or Claude\'s settings' };
    case 'third_party': return { state: 'other-login', detail: 'the cloud provider set in your shell or Claude\'s settings' };
  }
  if (!answer.loggedIn) return { state: 'signed-out' };
  const status: AgentAccountStatus = { state: 'signed-in' };
  if (answer.subscriptionType) status.plan = capitalized(answer.subscriptionType);
  if (answer.email) status.login = answer.orgId ? { email: answer.email, organization: answer.orgId } : { email: answer.email };
  return status;
}

/** `codex login status`, one line of words, then the folder the shell left it with. */
export function readCodexStatus(output: string, folder: string): AgentAccountStatus {
  const home = /^PANE_CODEX_HOME=(.+)$/m.exec(output)?.[1];
  if (home && !sameFolder(home, folder)) return { state: 'other-login', detail: 'the folder your shell sets in CODEX_HOME' };
  if (/\bnot logged in\b/i.test(output)) return { state: 'signed-out' };
  if (!/\blogged in\b/i.test(output)) return { state: 'unknown', detail: 'Codex didn\'t say whether it is signed in. Check that `codex login status` runs in a terminal.' };
  let config = '';
  try { config = fs.readFileSync(path.join(folder, 'config.toml'), 'utf8'); } catch { /* No config: Codex's own provider. */ }
  const provider = /^\s*model_provider\s*=\s*["']([^"']+)["']/m.exec(config.split(/^\s*\[/m)[0])?.[1];
  return provider && provider !== 'openai' ? { state: 'other-login', detail: `the provider "${provider}" set in Codex's config.toml` } : { state: 'signed-in' };
}

/** What an account's tool answers when Pane asks for its usage. */
type AccountUsage = Pick<AgentAccountStatus, 'fiveHour' | 'week' | 'plan' | 'login'>;

/** `Dec 29 at 8:59pm`, `Dec 29, 8am`, or `5pm` for the next time the clock says so. */
const CLAUDE_RESET = /^(?:([A-Z][a-z]{2}) (\d{1,2})(?:,| at) )?(\d{1,2})(?::(\d{2}))? ?([ap])m$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_MS = 86_400_000;

/** What a clock in `zone` shows at `at`, as if it were UTC. */
function wallClock(at: number, zone: string | undefined): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(at).map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/** Claude's reset, which leaves out the year (and near the reset the day), as an ISO time; undefined for words or a zone Pane doesn't know. */
function claudeResetAt(words: string, zone: string | undefined, now: number): string | undefined {
  const [, month, day, hour, minute, half] = CLAUDE_RESET.exec(words) ?? [];
  if (!hour) return undefined;
  try {
    const today = new Date(wallClock(now, zone));
    const time = [(Number(hour) % 12) + (half.toLowerCase() === 'p' ? 12 : 0), Number(minute ?? 0)] as const;
    let wall = month ? Date.UTC(today.getUTCFullYear(), MONTHS.indexOf(month.toLowerCase()), Number(day), ...time)
      : Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), ...time);
    if (!month && wall < today.getTime()) wall += DAY_MS;
    // January's reset, read in December.
    if (month && wall < today.getTime() - 180 * DAY_MS) wall = Date.UTC(today.getUTCFullYear() + 1, MONTHS.indexOf(month.toLowerCase()), Number(day), ...time);
    const guess = wall - (wallClock(wall, zone) - wall);
    // Again from there: the clocks may change in between.
    return new Date(guess - (wallClock(guess, zone) - wall)).toISOString();
  } catch {
    return undefined;
  }
}

/** The 5-hour and weekly lines of `claude -p /usage`. Claude Code has no other form of it, so words Pane doesn't know give no number. */
export function readClaudeUsage(text: string, now = Date.now()): Pick<AccountUsage, 'fiveHour' | 'week'> {
  const read = (heading: RegExp): AccountLimit | undefined => {
    const from = text.search(heading);
    if (from < 0) return undefined;
    const section = text.slice(from).split(/\n\s*Current /i)[0];
    const used = /(\d{1,3}(?:\.\d+)?)\s*% used/i.exec(section);
    if (!used || Number(used[1]) > 100) return undefined;
    const limit: AccountLimit = { leftPercent: Math.round(100 - Number(used[1])) };
    const [, words, zone] = /resets\s+([^\n()·]+)(?:\(([^)\n]+)\))?/i.exec(section) ?? [];
    if (!words) return limit;
    limit.resets = words.trim();
    const resetsAt = claudeResetAt(limit.resets, zone, now);
    if (resetsAt) limit.resetsAt = resetsAt;
    return limit;
  };
  const found: Pick<AccountUsage, 'fiveHour' | 'week'> = {};
  const fiveHour = read(/Current session/i);
  const week = read(/Current week \(all models\)/i);
  if (fiveHour) found.fiveHour = fiveHour;
  if (week) found.week = week;
  return found;
}

async function askClaudeUsage(id: AccountId): Promise<AccountUsage> {
  const claude = findExecutableInPath('claude');
  if (!claude) return {};
  // Claude Code's own command: it asks for no reply, saves no conversation, and starts no hook or MCP server.
  const command = hostCommand(claude, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}']);
  const output = await new Promise<string>(resolve => {
    const child = execFile(command.executable, command.args, {
      cwd: accountFolder(id), env: { ...interactiveTerminalEnv(), PATH: getShellPath(), ...accountEnv(id) }, timeout: USAGE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments,
    }, (_error, stdout) => resolve(stdout));
    child.stdin?.end();
  });
  try {
    const result = decodeOptionalBoundary(JSON.parse(output), boundary.object({ result: boundary.string }));
    return result ? readClaudeUsage(result.result) : {};
  } catch {
    return {};
  }
}

const codexAccountSchema = boundary.object({
  account: boundary.nullable(boundary.object({ email: boundary.optional(boundary.nullable(boundary.string)), planType: boundary.optional(boundary.nullable(boundary.string)) })),
});
const codexAccount = (answer: JsonValue | undefined) => decodeOptionalBoundary(answer, codexAccountSchema)?.account;
const codexTarget = (id: AccountId) => ({ cacheKey: `account:${id}`, cwd: os.homedir(), wslContext: null, env: accountEnv(id) });

async function askCodexUsage(id: AccountId): Promise<AccountUsage> {
  // Asked here, not through `agentUsageService`: its snapshot is shown to every client, so it never says who is signed in.
  const answer = await probeCodexUsage(codexTarget(id));
  const codex = normalizeCodexUsage(answer.account, answer.rateLimits);
  const found: AccountUsage = {};
  const email = codexAccount(answer.account)?.email;
  if (email) found.login = { email };
  if (codex.plan) found.plan = codex.plan;
  for (const [kind, minutes] of [['fiveHour', 300], ['week', 10_080]] as const) {
    // The plan's own limits come first; a single model's own 5 hours are not the plan's.
    const plan = codex.limits[0]?.id.split(':')[0];
    const limit = codex.limits.find(item => item.windowDurationMinutes === minutes && item.id.split(':')[0] === plan);
    if (!limit) continue;
    found[kind] = { leftPercent: Math.round(limit.remainingPercent) };
    if (limit.resetsAt) Object.assign(found[kind], { resetsAt: limit.resetsAt, resets: new Date(limit.resetsAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }) });
  }
  return found;
}

const usage = new Map<AccountId, { at: number; asked: Promise<AccountUsage> }>();
const signedIn = new Map<string, number>();

/** Forgets what the tools said about `id`: it is being signed in again. */
export function forgetAccountStatus(id: AccountId): void {
  usage.delete(id);
  for (const key of signedIn.keys()) if (key.startsWith(`${id}\n`)) signedIn.delete(key);
}

/** Asked from `cwd`: a repository's own settings can name an API key helper. */
async function askStatus(id: AccountId, env: Record<string, string>, interactive: boolean, cwd: string): Promise<AgentAccountStatus> {
  const folder = accountFolder(id);
  if (accountVendor(id) === 'claude') return readClaudeStatus((await askInShell('claude auth status', env, interactive, cwd)).output, folder);
  const posix = process.platform !== 'win32';
  return readCodexStatus((await askInShell(posix ? 'codex login status; echo "PANE_CODEX_HOME=$CODEX_HOME"' : 'codex login status', env, interactive, cwd)).output, folder);
}

function askAccount(id: AccountId): Promise<AgentAccountStatus> {
  prepareAccountFolder(id);
  return askStatus(id, { ...interactiveTerminalEnv(), PATH: getShellPath(), ...accountEnv(id) }, true, os.homedir());
}

/** Whether an account is signed in now and as whom, without its usage. Codex names the person only through its app server. */
export async function readAccountLogin(id: AccountId): Promise<AgentAccountStatus> {
  const status = await askAccount(id);
  if (status.state !== 'signed-in' || accountVendor(id) === 'claude') return status;
  const account = codexAccount((await probeCodexUsage(codexTarget(id)).catch(() => undefined))?.account);
  if (account?.email) status.login = { email: account.email };
  if (account?.planType) status.plan = capitalized(account.planType);
  return status;
}

/** Another of the person's accounts that is signed in as `login`. The same email in another organization is another subscription. */
export async function accountWithLogin(id: AccountId, login: NonNullable<AgentAccountStatus['login']>): Promise<AccountId | undefined> {
  const others = listAccounts(getRuntimeConfigManager().getConfig()).filter(account => account.vendor === accountVendor(id) && account.id !== id && !account.removed);
  const statuses = await Promise.all(others.map(async other => ({ id: other.id, login: (await readAccountLogin(other.id)).login })));
  return statuses.find(other => other.login?.email.toLowerCase() === login.email.toLowerCase()
    && (!other.login.organization || !login.organization || other.login.organization === login.organization))?.id;
}

const claudeProfileSchema = boundary.object({ oauthAccount: boundary.object({ emailAddress: boundary.optional(boundary.nullable(boundary.string)) }) });

/** Whether the account was signed in here before, and as whom where Claude Code still says so. The login itself is not opened. */
export function earlierLogin(id: AccountId): { email?: string } | undefined {
  if (accountVendor(id) === 'codex') return fs.existsSync(path.join(accountFolder(id), 'auth.json')) ? {} : undefined;
  const profile = decodeOptionalBoundary(readClaudeState(isOriginalAccount(id) ? originalClaudeState() : path.join(accountFolder(id), '.claude.json')), claudeProfileSchema);
  if (!profile) return undefined;
  return profile.oauthAccount.emailAddress ? { email: profile.oauthAccount.emailAddress } : {};
}

/** What the vendor's tool says about an account now. Its usage is asked for at most every five minutes. */
export async function readAccountStatus(id: AccountId): Promise<AgentAccountStatus> {
  const status = await askAccount(id);
  if (status.state !== 'signed-in') return status;
  let asked = usage.get(id);
  if (!asked || Date.now() - asked.at > USAGE_TTL_MS) {
    asked = { at: Date.now(), asked: accountVendor(id) === 'claude' ? askClaudeUsage(id) : askCodexUsage(id) };
    usage.set(id, asked);
  }
  const answer: AccountUsage = await asked.asked.catch(() => ({}));
  // The tool reports success without a number when it couldn't reach its server. That is no answer to keep: the next look asks again.
  if (!answer.fiveHour && !answer.week && usage.get(id) === asked) usage.delete(id);
  return { ...status, ...answer, ...((answer.fiveHour ?? answer.week) && { limitsAt: new Date(asked.at).toISOString() }) };
}

/**
 * Makes sure an agent of `vendor` will run on the tab's chosen account, or refuses to start it. It never
 * falls back to another account: that would spend a plan the person didn't pick (docs/ACCOUNTS.md).
 */
export async function requireTabAccount(accounts: TabAccounts, vendor: AccountVendor | undefined, env: Record<string, string>, { interactive, cwd }: { interactive: boolean; cwd: string }): Promise<void> {
  const config = getRuntimeConfigManager().getConfig();
  // A command Pane can't name an agent for, such as `agent-farm run`, may start Claude too, and it gets the account's folder.
  const claude = accounts.ids.claude;
  if (claude && vendor !== 'codex' && isKept(config, claude)) await carryOverClaudeAnswers(claude, cwd, env);
  const id = vendor && accounts.ids[vendor];
  if (!vendor || !id) return;
  const group = accounts.groups?.[vendor];
  const name = title(config, id);
  const { tool } = ACCOUNT_VENDOR_INFO[vendor];
  const choose = `choose another account in the Session's menu > Account or ${group ? groupPermissionsPage(group) : 'in Settings > Accounts'}, then start the agent again.`;
  if (group && !config.agentAccounts?.[id]) {
    throw new PaneError('ACCOUNT_NOT_HERE', `The ${group} group uses the account ${name}, which isn't on this computer, so ${tool} was not started. Pane never moves an agent to another account by itself.`, `Add it in Settings > Accounts, or ${choose}`);
  }
  if (!isKept(config, id)) {
    throw new PaneError('ACCOUNT_REMOVED', `The account ${name} was removed from Pane, so ${tool} was not started. Pane never moves an agent to another account by itself.`, capitalized(choose));
  }
  // The names of the variables, never their values: a project's own key can change the answer.
  const key = `${id}\n${interactive}\n${cwd}\n${Object.keys(env).filter(variable => /^(ANTHROPIC|CLAUDE|CODEX|OPENAI)_/.test(variable)).sort().join()}`;
  if ((signedIn.get(key) ?? 0) > Date.now()) return;
  const status = await askStatus(id, env, interactive, cwd);
  if (status.state === 'signed-out') {
    throw new PaneError('ACCOUNT_SIGNED_OUT', `The account ${name} isn't signed in on this computer, so ${tool} was not started. Pane never moves an agent to another account by itself.`, `Sign in to it in Settings > Accounts, or ${choose}`);
  }
  if (status.state === 'other-login') {
    throw new PaneError('ACCOUNT_NOT_USED', `${tool} would use ${status.detail} instead of the account ${name}, so it was not started.`, `Take that setting away, or ${choose}`);
  }
  if (status.state === 'signed-in') signedIn.set(key, Date.now() + SIGNED_IN_TTL_MS);
}

/** The name of the added account a tab's agent waits on, when it isn't signed in. */
export async function signedOutAccount(tab: { paneId: string; orchestrationSessionId?: string }, vendor: AccountVendor | undefined): Promise<string | undefined> {
  const accounts = tabAccounts(tab);
  const id = vendor && accounts.ids[vendor];
  const config = getRuntimeConfigManager().getConfig();
  if (!id || !isKept(config, id)) return undefined;
  const status = await askStatus(id, { ...interactiveTerminalEnv(), PATH: getShellPath(), ...accounts.env }, true, os.homedir());
  return status.state === 'signed-out' ? title(config, id) : undefined;
}

/** Whether the added account a tab's agent would use can start one; undefined when it uses the login the tool already had. */
export async function addedAccountReady(tab: AccountTab, vendor: AccountVendor): Promise<boolean | undefined> {
  const id = tabAccounts(tab).ids[vendor];
  if (!id) return undefined;
  if (!isKept(getRuntimeConfigManager().getConfig(), id)) return false;
  const { state } = await askAccount(id);
  return state !== 'signed-out' && state !== 'other-login';
}

/** For a tab whose agent runs where this computer's accounts can't reach. */
export function refuseUnreachableAccount(accounts: TabAccounts, vendor: AccountVendor | undefined, where: string): void {
  const id = vendor && accounts.ids[vendor];
  if (!id) return;
  const config = getRuntimeConfigManager().getConfig();
  throw new PaneError('ACCOUNT_UNREACHABLE', `The account ${title(config, id)} can't be used in ${where} yet, so the agent was not started.`, `Choose ${title(config, originalAccount(vendor))} in the Session's menu > Account or in Settings > Accounts, then start the agent again.`);
}
