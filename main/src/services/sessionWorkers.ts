import type { WorkerState, WorkerStatus } from '../../../shared/types/orchestrationSession';
import type { AgentDetectionResult, AgentState } from '../../../shared/types/agentStatus';
import type { RunpaneWorkspaceEntry } from '../../../shared/types/runpaneOrchestration';
import type { ChatTabStatus, ChatTurnTime } from '../../../shared/types/chatTab';
import type { TerminalAgentReport } from '../../../shared/types/panels';
import type { CliAgentType } from './agents/agentIdentity';
import { agentFarmProfileOf } from './sessionMove/rules';
import { USAGE_LIMIT_WORDS, usageLimitNotice } from './agents/agentScreenSignature';

/**
 * `runpane workers`: a Session's workers by short name, and what each is doing, read only from what
 * Pane already has (the screen, the chat tab, the watch journal, the last report). Anything Pane
 * can't tell is `unknown`, never a guess.
 */

const MAX_NAME_LENGTH = 40;

function slug(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, MAX_NAME_LENGTH).replace(/^-+|-+$/g, '');
}

/** Whether a name is one Pane could have given: `runpane start` takes no other. */
export function isWorkerName(name: string): boolean {
  return name !== '' && slug(name) === name;
}

/** The name a worker has now, and why it isn't the one it was started with. */
export interface NamedWorker {
  name: string;
  problem?: { code: string; message: string; next: string };
}

/** A Pane of the Session with its agent tabs, in tab order. */
export interface WorkerPane {
  name: string;
  /** `replacesPanelId`: the tab in another Pane it was handed the work of. */
  tabs: Array<{ panelId: string; title: string; replacesPanelId?: string }>;
}

/**
 * The Session's worker names by tab, with one for each agent tab here: a Pane's first is named after
 * the Pane, any other after the Pane and its own title. A tab that takes over from another gets its
 * name. The names of closed tabs stay, so none is ever another worker's. The same object when nothing changed.
 */
export function nameWorkers(names: Record<string, string>, panes: readonly WorkerPane[]): Record<string, string> {
  let next = names;
  for (const { panelId, replacesPanelId } of panes.flatMap(pane => pane.tabs)) {
    if (replacesPanelId && !next[panelId]) next = moveWorker(next, replacesPanelId, panelId);
  }
  const taken = new Set(Object.values(next));
  for (const pane of panes) {
    const base = slug(pane.name) || 'worker';
    for (const tab of pane.tabs) {
      if (next[tab.panelId]) continue;
      const name = freeName(pane.tabs.some(other => next[other.panelId]) ? slug(`${base}-${tabLabel(tab.title)}`) : base, taken);
      next = { ...next, [tab.panelId]: name };
      taken.add(name);
    }
  }
  return next;
}

/** What sets a tab apart in its Pane: its title, but a title that is only its launch command says no more than the profile in it. */
function tabLabel(title: string): string {
  const profile = agentFarmProfileOf(title, true)?.split('/').at(-1);
  return profile ?? (/^['"]?(?:[~.]?\/|agent-farm\b)/u.test(title) ? '' : title);
}

export function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let number = 2;
  while (taken.has(`${base}-${number}`)) number += 1;
  return `${base}-${number}`;
}

/** The names after tab `to` took over from `from`. */
export function moveWorker(names: Record<string, string>, from: string, to: string): Record<string, string> {
  const { [from]: name, ...others } = names;
  return name ? { ...others, [to]: name } : names;
}

/** A chat's last reply, or the error its last turn failed with, when it is the vendor's notice and nothing more. */
function usageLimitReply(text: string | undefined): string | undefined {
  const line = text?.trim().replace(/^The agent reported an error: /u, '');
  return line && line.length < 300 && !line.includes('\n') && USAGE_LIMIT_WORDS.test(line) ? line : undefined;
}

export interface TerminalWorkerEvidence {
  /** Undefined when the tab's terminal isn't running. */
  terminal?: {
    agentType: CliAgentType | undefined;
    status: AgentState | undefined;
    detection: AgentDetectionResult | undefined;
    screenText: string;
    /** At its prompt, with only a command it left running (terminalRestsWithBackgroundWork). */
    rests: boolean;
    /** Its input box is on screen (detectAgentComposer). */
    inputBox: boolean;
    /** The agent ended and the tab is back at its shell. */
    exited: boolean;
    /** Pane can see that a program other than its shell holds the terminal; it can't on Windows, WSL or the PTY host. */
    programRuns: boolean;
    /** The launch isn't over: the agent hasn't come up, or its first message waits to be typed. */
    launching: boolean;
  };
  /** Without a terminal: it is still being made, or it ran before Pane restarted and not since. */
  absent?: 'starting' | 'restarted';
  paused: boolean;
  report?: TerminalAgentReport;
  /** When it was first sent a message after a done report. */
  askedAt?: string;
  /** The Pane's watch journal entries, oldest first. */
  journal: readonly RunpaneWorkspaceEntry[];
}

export function terminalWorkerStatus(panelId: string, evidence: TerminalWorkerEvidence): WorkerStatus {
  const own = evidence.journal.filter(entry => entry.panelId === panelId && !entry.baseline && !entry.replay);
  const live = terminalState(evidence, own);
  const { report, askedAt = '' } = evidence;
  const newTurn = report !== undefined && (askedAt > report.reportedAt || turnSince(own, report.reportedAt));
  return withReport(live, report, newTurn, changedAt(own, live.state));
}

function terminalState({ terminal, absent, paused }: TerminalWorkerEvidence, own: readonly RunpaneWorkspaceEntry[]): WorkerStatus {
  if (!terminal) {
    if (paused) return { state: 'exited', detail: 'paused' };
    if (absent === 'starting') return { state: 'starting' };
    if (absent === 'restarted') return { state: 'exited', detail: 'Pane restarted; the agent resumes when its tab does' };
    return { state: 'exited', detail: own.at(-1)?.kind === 'panel.exited' ? 'the agent quit' : 'its agent is not running' };
  }
  const { detection, status } = terminal;
  if (terminal.exited) return { state: 'exited', detail: 'the agent quit; its tab is back at a shell' };
  // Claude with a command still running in the background reads as working, at its limit too.
  if (!detection?.visibleWorking || terminal.rests) {
    const limit = usageLimitNotice(terminal.screenText, terminal.agentType);
    if (limit) return { state: 'usage-limit', detail: limit };
  }
  if (status === 'blocked') return { state: 'waiting' };
  if (terminal.launching) return { state: 'starting' };
  // Output alone reads as working for a while (a resize, typing); the agent's idle screen settles it.
  if (status === 'working' && !detection?.visibleIdle && !terminal.rests) return { state: 'busy' };
  // Where Pane can't see the program, an agent that ended leaves its title behind, so only its input box proves it is there.
  const atPrompt = terminal.inputBox || (terminal.programRuns && (detection?.visibleIdle === true || terminal.rests));
  return atPrompt ? { state: 'idle' } : { state: 'unknown' };
}

export interface ChatWorkerEvidence {
  status: ChatTabStatus;
  running: boolean;
  paused: boolean;
  problem?: string;
  /** The last reply, or the last turn's error. */
  lastText?: string;
  turnStartedAt?: string;
  turns: readonly ChatTurnTime[];
  report?: TerminalAgentReport;
}

export function chatWorkerStatus(evidence: ChatWorkerEvidence): WorkerStatus {
  const { report, turns, turnStartedAt } = evidence;
  const live = chatState(evidence);
  const since = live.state === 'busy' ? turnStartedAt : live.state === 'idle' || live.state === 'usage-limit' ? turns.at(-1)?.endedAt : undefined;
  const newTurn = report !== undefined && [turnStartedAt, ...turns.map(turn => turn.startedAt)].some(at => at !== undefined && at > report.reportedAt);
  return withReport(live, report, newTurn, since);
}

function chatState({ status, running, paused, problem, lastText }: ChatWorkerEvidence): WorkerStatus {
  if (status === 'starting') return { state: 'starting' };
  if (status === 'stopped') return { state: 'exited', detail: problem ?? 'stopped' };
  if (!running) return { state: 'exited', detail: paused ? 'paused' : 'its agent is not running' };
  if (status === 'blocked') return { state: 'waiting' };
  if (status === 'working') return { state: 'busy' };
  const limit = usageLimitReply(lastText);
  return limit ? { state: 'usage-limit', detail: limit } : { state: 'idle' };
}

/** A done report stands while nothing new was asked: a turn begun after it makes the worker busy, then idle. */
function withReport(live: WorkerStatus, report: TerminalAgentReport | undefined, newTurn: boolean, since: string | undefined): WorkerStatus {
  const settled = live.state === 'idle' || live.state === 'exited' || live.state === 'unknown';
  if (report?.state === 'done' && settled && !newTurn) return { state: 'done', since: since && since > report.reportedAt ? since : report.reportedAt };
  return since ? { ...live, since } : live;
}

/**
 * Whether the agent worked a turn begun after `at`: it went from idle to working and showed it. A
 * busy with no state before it is the agent starting up, and one with no visible work is only output.
 */
function turnSince(entries: readonly RunpaneWorkspaceEntry[], at: string): boolean {
  let begun = false;
  for (const entry of entries) {
    if (entry.kind === 'agent.busy' && entry.from === 'idle') begun = entry.at > at;
    if (entry.kind === 'agent.ready') {
      if (begun && entry.worked) return true;
      begun = false;
    }
  }
  return false;
}

/** The states each journal entry that says what a tab is doing can stand for. */
const STATES_OF = new Map<RunpaneWorkspaceEntry['kind'], readonly WorkerState[]>([
  ['agent.busy', ['busy']],
  ['agent.ready', ['idle', 'usage-limit']],
  ['agent.blocked', ['waiting', 'usage-limit']],
  ['agent.unknown', []],
  ['panel.exited', ['exited']],
]);

/** When the journal last saw the tab change, if it changed to this state; undefined when Pane didn't see it. */
function changedAt(entries: readonly RunpaneWorkspaceEntry[], state: WorkerState): string | undefined {
  const last = entries.filter(entry => STATES_OF.has(entry.kind)).at(-1);
  return last && STATES_OF.get(last.kind)?.includes(state) ? last.at : undefined;
}
