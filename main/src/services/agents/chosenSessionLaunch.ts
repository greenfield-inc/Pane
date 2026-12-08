import { createHash } from 'crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { PaneError } from '../../../../shared/paneError';
import { agentConfig, isAgentSessionId, type AgentSessionConfig } from '../../../../shared/agents';
import { getAppDirectory } from '../../utils/appDirectory';
import { directAgentArguments, type CliAgentType } from './agentIdentity';
import { agentIdWord, quoteShellWord } from './shellWord';

/**
 * Agents whose session flag also creates the conversation (`terminal.session.paneChoosesId`
 * in the agents config, for example `pi --session-id <id>`). Pane picks the id, saves it as the
 * panel's `agentSessionId` and runs the same command on the first launch and every relaunch.
 */
function chosenSession(agent: CliAgentType): AgentSessionConfig | undefined {
  const session = agentConfig(agent)?.terminal.session;
  return session?.paneChoosesId ? session : undefined;
}

function configurableSession(agent: CliAgentType): AgentSessionConfig | undefined {
  const session = agentConfig(agent)?.terminal.session;
  return session && (session.paneChoosesId || session.selectors !== undefined) ? session : undefined;
}

/**
 * The command's arguments when Pane may add the session flag: it runs the agent directly,
 * starts its interactive UI (no subcommand), picks no conversation itself, and has no `--`,
 * after which the agent reads every word as a message, and no `#` word, after which a shell
 * reads the rest, the added flag included, as a comment.
 */
function extendableArguments(command: string, agent: CliAgentType, session: AgentSessionConfig, platform: NodeJS.Platform): string[] | undefined {
  const args = directAgentArguments(command, agent, platform);
  if (!args || (args.length > 0 && !args[0].startsWith('-'))) return undefined;
  const selectors = new Set([session.flag, ...(session.idFlags ?? []), ...(session.selectors ?? [])]);
  return args.some(word => word === '--' || word.startsWith('#') || selectors.has(word.split('=')[0])) ? undefined : args;
}

/** The id a direct command opens with the session flag (`--flag id` or `--flag=id`), if valid. */
function commandSessionId(command: string, agent: CliAgentType, session: AgentSessionConfig, platform: NodeJS.Platform): string | undefined {
  const args = directAgentArguments(command, agent, platform) ?? [];
  const flags = [session.flag, ...(session.idFlags ?? [])];
  for (let index = 0; index < args.length && args[index] !== '--'; index += 1) {
    const word = args[index];
    for (const flag of flags) {
      const value = word === flag ? args[index + 1] : word.startsWith(`${flag}=`) ? word.slice(flag.length + 1) : undefined;
      if (value !== undefined) return isAgentSessionId(agent, value) ? value : undefined;
    }
  }
  return undefined;
}

/** Whether `--resume` can reopen a conversation for an agent whose session flag and selectors live in the config. */
export function takesSessionFlag(command: string, agent: CliAgentType, platform: NodeJS.Platform = process.platform): boolean {
  const session = configurableSession(agent);
  return session !== undefined && extendableArguments(command, agent, session, platform) !== undefined;
}

/** Whether a direct launch takes Pane's per-panel `session.idLog.flag` (`--log-file <file>`). */
export function usesPanelSessionIdLog(command: string, agent: CliAgentType | undefined, platform: NodeJS.Platform = process.platform): boolean {
  const session = agent ? configurableSession(agent) : undefined;
  const flag = session?.idLog?.flag;
  if (!agent || !session || !flag) return false;
  const args = extendableArguments(command, agent, session, platform);
  const flags = flag.startsWith('--') ? [flag, flag.slice(1)] : [flag];
  return args !== undefined && !args.some(word => flags.some(candidate => word === candidate || word.startsWith(`${candidate}=`)));
}

export function panelSessionIdLogPath(panelId: string, appDirectory = getAppDirectory()): string {
  return path.join(appDirectory, 'agent-id-logs', `${createHash('sha256').update(panelId).digest('hex').slice(0, 32)}.log`);
}

export interface PanelSessionIdLogOptions {
  appDirectory?: string;
}

export function clearPanelSessionIdLog(panelId: string, options: PanelSessionIdLogOptions = {}): void {
  try {
    unlinkSync(panelSessionIdLogPath(panelId, options.appDirectory));
  } catch {
    // Absent, or still held open on Windows.
  }
}

interface SessionIdLogLaunch {
  commandToRun: string;
  logFile?: string;
}

export function withSessionIdLog(
  panelId: string,
  agent: CliAgentType | undefined,
  command: string,
  shellType: string | undefined,
  options: PanelSessionIdLogOptions = {},
): SessionIdLogLaunch {
  const log = agent ? agentConfig(agent)?.terminal.session?.idLog : undefined;
  if (!agent || !log?.flag) return { commandToRun: command };
  const file = panelSessionIdLogPath(panelId, options.appDirectory);
  const fileWord = quoteShellWord(file, shellType);
  if (!fileWord) return { commandToRun: command };
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, '', { mode: 0o600 });
  } catch (error) {
    const label = agentConfig(agent)?.label ?? agent;
    console.warn(`[TerminalPanelManager] ${label} launches without ${log.flag}: ${file} could not be prepared (${error instanceof Error ? error.message : String(error)}).`);
    return { commandToRun: command };
  }
  return { commandToRun: `${command.trimEnd()} ${log.flag} ${fileWord}`, logFile: file };
}

export interface ChosenSessionLaunch {
  commandToRun: string;
  /** The conversation this launch opens, when Pane knows it. */
  sessionId?: string;
}

export interface SessionFlagLaunchOptions {
  agent: CliAgentType;
  baseCommand: string;
  persistedSessionId?: string;
  allocate: () => string;
  platform?: NodeJS.Platform;
  /** The panel the launch is for, named when the id can't be passed on (agentIdWord). */
  panelId?: string;
  /** The shell that reads the command (`bash` for WSL); the id is quoted for it like a resume id. */
  shellType?: string;
}

/**
 * The command that opens the panel's conversation: the saved id when it is valid, otherwise
 * `allocate()`'s. A command that picks its own conversation, or that Pane can't safely extend
 * (a wrapper, shell syntax, a subcommand), runs unchanged. Undefined for an agent without a
 * Pane-chosen session.
 */
export function resolveChosenSessionLaunch(options: SessionFlagLaunchOptions): ChosenSessionLaunch | undefined {
  const { agent, baseCommand, persistedSessionId, allocate } = options;
  const platform = options.platform ?? process.platform;
  const session = chosenSession(agent);
  if (!session) return undefined;
  if (!extendableArguments(baseCommand, agent, session, platform)) {
    return { commandToRun: baseCommand, sessionId: commandSessionId(baseCommand, agent, session, platform) };
  }
  const saved = persistedSessionId?.trim();
  const sessionId = isAgentSessionId(agent, saved) ? saved : allocate();
  if (!isAgentSessionId(agent, sessionId)) {
    const label = agentConfig(agent)?.label ?? agent;
    throw new PaneError(
      'ERR_AGENT_SESSION_ID',
      `${label} session id "${sessionId}" does not match ${session.idPattern}, so ${label} was not launched.`,
      `Resume the tab with a valid ${label} session id, or start a new ${label} tab.`,
    );
  }
  return { commandToRun: `${baseCommand.trimEnd()} ${session.flag} ${agentIdWord(sessionId, options.shellType, options.panelId)}`, sessionId };
}

/**
 * Launch resolution for any agent whose session flag and selectors live in the config:
 * allocates an id up front when `paneChoosesId` is set, or starts bare and adds `session.flag`
 * once the CLI's own conversation id has been captured.
 */
export function resolveSessionFlagLaunch(options: SessionFlagLaunchOptions): ChosenSessionLaunch | undefined {
  if (chosenSession(options.agent)) return resolveChosenSessionLaunch(options);
  const { agent, baseCommand, persistedSessionId } = options;
  const platform = options.platform ?? process.platform;
  const session = configurableSession(agent);
  if (!session) return undefined;
  if (!extendableArguments(baseCommand, agent, session, platform)) {
    return { commandToRun: baseCommand, sessionId: commandSessionId(baseCommand, agent, session, platform) };
  }
  const saved = persistedSessionId?.trim();
  if (!isAgentSessionId(agent, saved)) return { commandToRun: baseCommand, sessionId: undefined };
  return { commandToRun: `${baseCommand.trimEnd()} ${session.flag} ${agentIdWord(saved, options.shellType, options.panelId)}`, sessionId: saved };
}

export interface ExitSessionMatch {
  sessionId: string;
  /** Offset past the trailing newline once the exit block's final line is complete. */
  completedEnd?: number;
}

export function matchExitSessionId(agent: CliAgentType | undefined, cleanText: string): ExitSessionMatch | undefined {
  const session = agent ? agentConfig(agent)?.terminal.session : undefined;
  if (!agent || !session?.exitIdPattern) return undefined;
  const match = Array.from(cleanText.matchAll(new RegExp(session.exitIdPattern, 'gmu'))).at(-1);
  const candidate = match?.[1];
  if (!match || match.index === undefined || !isAgentSessionId(agent, candidate)) return undefined;
  const end = match.index + match[0].length;
  const newline = cleanText.indexOf('\n', end);
  return { sessionId: candidate, completedEnd: newline === -1 ? undefined : newline + 1 };
}

/** Reads the last conversation id printed at TUI exit for an agent whose config defines `exitIdPattern`. */
export function extractExitSessionId(agent: CliAgentType | undefined, cleanText: string): string | undefined {
  return matchExitSessionId(agent, cleanText)?.sessionId;
}

/**
 * Startup pid and initial conversation lines sit near byte 0; later `/new` and `/resume` switches
 * sit near EOF. Walk backwards from EOF in overlapping 512 KiB windows so boundary-split lines and
 * multi-MiB single-turn logs both resolve without loading huge files into memory at once.
 */
const ID_LOG_HEAD_BYTES = 128 * 1024;
const ID_LOG_CHUNK_BYTES = 512 * 1024;
const ID_LOG_OVERLAP_BYTES = 512;
const MAX_ID_LOG_TAIL_SCAN_BYTES = 16 * 1024 * 1024;

function readSliceSync(fd: number, position: number, length: number): string {
  if (length <= 0) return '';
  const buffer = Buffer.allocUnsafe(length);
  const bytesRead = readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, bytesRead).toString('utf8');
}

async function readSlice(handle: fs.FileHandle, position: number, length: number): Promise<string> {
  if (length <= 0) return '';
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead).toString('utf8');
}

function matchLastLoggedSessionId(agent: CliAgentType, idPattern: string, text: string): string | undefined {
  const id = Array.from(text.matchAll(new RegExp(idPattern, 'gmu'))).at(-1)?.[1];
  return isAgentSessionId(agent, id) ? id : undefined;
}

function findLastLoggedSessionIdSync(fd: number, size: number, agent: CliAgentType, idPattern: string): string | undefined {
  const floor = Math.max(0, size - MAX_ID_LOG_TAIL_SCAN_BYTES);
  let end = size;
  while (end > floor) {
    const start = Math.max(floor, end - ID_LOG_CHUNK_BYTES);
    const match = matchLastLoggedSessionId(agent, idPattern, readSliceSync(fd, start, end - start));
    if (match) return match;
    if (start === floor) break;
    end = start + ID_LOG_OVERLAP_BYTES;
  }
  if (floor > 0) {
    return matchLastLoggedSessionId(agent, idPattern, readSliceSync(fd, 0, Math.min(size, ID_LOG_HEAD_BYTES)));
  }
  return undefined;
}

async function findLastLoggedSessionId(
  handle: fs.FileHandle,
  size: number,
  agent: CliAgentType,
  idPattern: string,
  headText?: string,
): Promise<string | undefined> {
  const floor = Math.max(0, size - MAX_ID_LOG_TAIL_SCAN_BYTES);
  let end = size;
  while (end > floor) {
    const start = Math.max(floor, end - ID_LOG_CHUNK_BYTES);
    const match = matchLastLoggedSessionId(agent, idPattern, await readSlice(handle, start, end - start));
    if (match) return match;
    if (start === floor) break;
    end = start + ID_LOG_OVERLAP_BYTES;
  }
  if (floor > 0) {
    const head = headText ?? await readSlice(handle, 0, Math.min(size, ID_LOG_HEAD_BYTES));
    return matchLastLoggedSessionId(agent, idPattern, head);
  }
  return undefined;
}

/** Synchronous tail read of a panel's dedicated `session.idLog` file for crash-resilient launch and resume resolution. */
export function readPanelLoggedSessionIdSync(
  agent: CliAgentType | undefined,
  panelId: string,
  options: PanelSessionIdLogOptions = {},
): string | undefined {
  const log = agent ? agentConfig(agent)?.terminal.session?.idLog : undefined;
  if (!agent || !log?.flag) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(panelSessionIdLogPath(panelId, options.appDirectory), 'r');
    const { size } = fstatSync(fd);
    if (size === 0) return undefined;
    return findLastLoggedSessionIdSync(fd, size, agent, log.idPattern);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Async tail read of a panel's dedicated `session.idLog` file while the tab runs or saves. */
export async function readLoggedSessionIdFromFile(agent: CliAgentType, file: string): Promise<string | undefined> {
  const log = agentConfig(agent)?.terminal.session?.idLog;
  if (!log) return undefined;
  const handle = await fs.open(file, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const { size } = await handle.stat();
    if (size === 0) return undefined;
    return await findLastLoggedSessionId(handle, size, agent, log.idPattern);
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export interface LoggedSessionIdOptions {
  home?: string;
}

/**
 * The conversation the running CLI process `pid` has open, read from the log it writes
 * (`session.idLog`): the file whose pid line names `pid`, and its last id line. Undefined
 * before the first message, and for an agent without such a log.
 */
export async function readLoggedSessionId(agent: CliAgentType, pid: number, options: LoggedSessionIdOptions = {}): Promise<string | undefined> {
  const log = agentConfig(agent)?.terminal.session?.idLog;
  if (!log) return undefined;
  const dir = path.join(options.home ?? os.homedir(), log.dir);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const pidLine = new RegExp(log.pidPattern, 'mu');
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const handle = await fs.open(path.join(dir, entry.name), 'r').catch(() => undefined);
    if (!handle) continue;
    try {
      const { size } = await handle.stat();
      if (size === 0) continue;
      if (size <= ID_LOG_CHUNK_BYTES) {
        const text = await readSlice(handle, 0, size);
        if (Number(pidLine.exec(text)?.[1]) !== pid) continue;
        return matchLastLoggedSessionId(agent, log.idPattern, text);
      }
      const head = await readSlice(handle, 0, Math.min(size, ID_LOG_HEAD_BYTES));
      if (Number(pidLine.exec(head)?.[1]) !== pid) continue;
      return await findLastLoggedSessionId(handle, size, agent, log.idPattern, head);
    } catch {
      continue;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
  return undefined;
}
