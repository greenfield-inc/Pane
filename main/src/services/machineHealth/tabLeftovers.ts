import { paneInstanceTag } from '../../utils/appDirectory';
import { isShellProcessName, resolveAgentTypeFromExecutablePath } from '../agents/agentIdentity';
import { attributeProcesses, readCommandLines, readEscapedEnvTags, readProcessRows, type AttributedProcess, type EnvTag, type ProcessRoot, type ProcessRow } from './processAttribution';

/** An agent starts its MCP servers with itself; what it runs for its task comes later. */
const HELPER_START_MS = 30_000;
/** Helpers an agent also starts later: an MCP or language server it reconnects, and the caffeinate Claude Code renews. */
const HELPER_COMMAND = /mcp|language-?server|langserver|lsp|tsserver|rust-analyzer|gopls|clangd|^caffeinate -i -t \d+$/iu;
/** Daemons the whole machine shares, which a tool starts for the first tab that needs one: stopping one breaks other tabs. */
const SHARED_DAEMON = /fork-server server|GradleDaemon|KotlinCompileDaemon|gpg-agent|ssh-agent|watchman|git\S* (?:fsmonitor|credential-cache)--daemon/iu;

interface TabProcesses {
  rows: readonly ProcessRow[];
  /** The command lines `rows` lacks. */
  commands: ReadonlyMap<number, string>;
  /** What Pane started for the tab: its shell, or its chat's agent. */
  roots: readonly ProcessRoot[];
  /** Processes that left the tab's tree and still carry its id. */
  escaped: ReadonlyMap<number, EnvTag>;
  /** The process that asks (`runpane report`): it and everything it runs under are in use. */
  callerPid: number;
}

/** The caller and its parents, nearest first, up to the tab's root; or up to init when it runs outside the tab. */
function askingChain({ rows, roots, callerPid }: TabProcesses) {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const rootPids = new Set(roots.map(root => root.pid));
  const chain: ProcessRow[] = [];
  for (let row = byPid.get(callerPid); row && !chain.includes(row); row = byPid.get(row.ppid)) {
    chain.push(row);
    if (rootPids.has(row.pid)) return { chain, inTab: true };
  }
  return { chain, inTab: false };
}

/**
 * What a tab's agent started and left running, biggest first: whatever left the tab's tree, and
 * whatever the agent still runs beside the command that asks. The agent, the shell it runs in and
 * the helpers it runs for itself are not leftovers, nor are daemons the machine shares.
 */
export function tabLeftovers(tab: TabProcesses): AttributedProcess[] {
  const { rows, commands, escaped } = tab;
  const { chain, inTab } = askingChain(tab);
  const asking = new Set(chain.map(row => row.pid));
  // The tab's agent is the outermost one the caller runs under; a tab without one runs programs from its shell.
  const owner = inTab ? chain.filter(row => resolveAgentTypeFromExecutablePath(row.name)).at(-1) ?? chain.at(-1) : undefined;
  const ownerIsShell = isShellProcessName(owner?.name);
  const commandOf = (row: Pick<ProcessRow, 'pid' | 'command'>) => row.command ?? commands.get(row.pid);
  const isHelper = (row: ProcessRow) => !ownerIsShell && owner !== undefined
    && (row.startedAt < owner.startedAt + HELPER_START_MS || (!isShellProcessName(row.name) && HELPER_COMMAND.test(commandOf(row) ?? '')));
  const started = rows.filter(row => owner && row.ppid === owner.pid && !asking.has(row.pid) && !isHelper(row));

  const outside = rows.filter(row => escaped.has(row.pid) && !asking.has(row.pid) && !SHARED_DAEMON.test(commandOf(row) ?? row.name));
  const tops = [...started, ...outside].map(row => row.pid);
  const left = [...attributeProcesses(rows, tops.map(pid => ({ pid, sessionId: '', panelId: null })), new Map()).values()].flat();
  // A shell that only waits for the program it runs is not worth naming, nor is an exited process nobody collected.
  const parents = new Set(rows.filter(row => left.some(proc => proc.pid === row.pid)).map(row => row.ppid));
  return left
    .filter(proc => proc.rssMB > 0 && !asking.has(proc.pid) && !(isShellProcessName(proc.name) && parents.has(proc.pid)))
    .map(proc => ({ ...proc, command: commandOf(proc) }))
    .sort((a, b) => b.rssMB - a.rssMB);
}

/** `tabLeftovers` from the process table as it is now: an agent reports right after it stops things. */
export async function readTabLeftovers(panelId: string, roots: readonly ProcessRoot[], callerPid: number): Promise<AttributedProcess[]> {
  const rows = await readProcessRows();
  const pidsUnder = (from: readonly ProcessRoot[]) => [...attributeProcesses(rows, from, new Map()).values()].flat().map(proc => proc.pid);
  const inTree = pidsUnder(roots);
  const escaped = new Map([...await readEscapedEnvTags(rows, new Set(inTree), paneInstanceTag())].filter(([, tag]) => tag.panelId === panelId));
  const outside = pidsUnder([...escaped].map(([pid, tag]) => ({ pid, ...tag })));
  return tabLeftovers({ rows, commands: await readCommandLines([...inTree, ...outside]), roots, escaped, callerPid });
}
