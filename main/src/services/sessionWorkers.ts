import type { WorkerState, WorkerStatus, OrchestrationAssociation } from '../../../shared/types/orchestrationSession';
import type { AgentDetectionResult, AgentState } from '../../../shared/types/agentStatus';
import type { RunpaneWorkspaceEntry } from '../../../shared/types/runpaneOrchestration';
import type { ChatTabStatus, ChatTurnTime } from '../../../shared/types/chatTab';
import type { TerminalAgentReport } from '../../../shared/types/panels';
import type { CliAgentType } from './agents/agentIdentity';
import { usageLimitNotice } from './agents/agentScreenSignature';

/**
 * `runpane workers`: a Session's workers by short name, and what each is doing, read only from what
 * Pane already has (the screen, the chat tab, the watch journal, the last report). Anything Pane
 * can't tell is `unknown`, never a guess.
 */

const MAX_NAME_LENGTH = 40;

function slug(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, MAX_NAME_LENGTH).replace(/^-+|-+$/g, '');
}

/** A Pane of the Session with its agent tabs, in tab order. `complete`: every one it has is here. */
export interface WorkerPane {
  paneId: string;
  name: string;
  tabs: Array<{ panelId: string; title: string }>;
  complete: boolean;
}

/**
 * The Session's links with a name for each agent tab: a Pane's first is named after the Pane, any
 * other after the Pane and its own title. A name stays with its tab; a closed tab's name is free again.
 * Returns the same array when nothing changed.
 */
export function nameWorkers(associations: OrchestrationAssociation[], panes: readonly WorkerPane[]): OrchestrationAssociation[] {
  const byPane = new Map(panes.map(pane => [pane.paneId, pane]));
  const kept = associations.map(association => {
    const pane = byPane.get(association.paneId);
    const names = Object.entries(association.workerNames ?? {})
      .filter(([panelId]) => !pane?.complete || pane.tabs.some(tab => tab.panelId === panelId));
    return { association, names: new Map(names) };
  });
  const taken = new Set(kept.flatMap(({ names }) => [...names.values()]));
  let changed = false;
  const next = kept.map(({ association, names }) => {
    for (const tab of byPane.get(association.paneId)?.tabs ?? []) {
      if (names.has(tab.panelId)) continue;
      const base = slug(byPane.get(association.paneId)?.name ?? '') || 'worker';
      const name = freeName(names.size === 0 ? base : slug(`${base}-${tab.title}`), taken);
      names.set(tab.panelId, name);
      taken.add(name);
    }
    const workerNames = Object.fromEntries(names);
    if (JSON.stringify(workerNames) === JSON.stringify(association.workerNames ?? {})) return association;
    changed = true;
    return { ...association, workerNames };
  });
  return changed ? next : associations;
}

function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let number = 2;
  while (taken.has(`${base}-${number}`)) number += 1;
  return `${base}-${number}`;
}

/** The link after tab `to` took over from `from`: it has the name, and is in a link that names tabs. */
export function moveWorker(association: OrchestrationAssociation, from: string, to: string): OrchestrationAssociation {
  const { [from]: name, ...others } = association.workerNames ?? {};
  const moved = { ...association };
  if (name) moved.workerNames = { ...others, [to]: name };
  if (association.panelIds.includes(from) && !association.panelIds.includes(to)) moved.panelIds = [...association.panelIds, to];
  return moved;
}

/** A chat's last reply, or the error its last turn failed with, when it is the vendor's notice and nothing more. */
function usageLimitReply(text: string | undefined): string | undefined {
  const line = text?.trim().replace(/^The agent reported an error: /u, '');
  return line && line.length < 300 && !line.includes('\n') && /^You['’]ve hit your (?:[\w-]+ )*limit\b/u.test(line) ? line : undefined;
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
    /** The launch command ended and the tab is back at its shell. */
    exited: boolean;
    /** Pane can see that a program holds the terminal; it can't on Windows, WSL or the PTY host. */
    programRuns: boolean;
    /** The launch isn't over: the agent hasn't come up, or its first message waits to be typed. */
    launching: boolean;
  };
  paused: boolean;
  report?: TerminalAgentReport;
  /** When it was first sent a message after a done report. */
  askedAt?: string;
  /** The Pane's watch journal entries, oldest first. */
  journal: readonly RunpaneWorkspaceEntry[];
}

export function terminalWorkerStatus(panelId: string, evidence: TerminalWorkerEvidence): WorkerStatus {
  const own = evidence.journal.filter(entry => entry.panelId === panelId && !entry.baseline && !entry.replay);
  const live = terminalState(evidence);
  const { report, askedAt = '' } = evidence;
  const newTurn = report !== undefined && (askedAt > report.reportedAt || turnSince(own, report.reportedAt));
  return withReport(live, report, newTurn, changedAt(own, live.state));
}

function terminalState({ terminal, paused }: TerminalWorkerEvidence): WorkerStatus {
  if (!terminal) return { state: 'exited', detail: notRunning(paused) };
  const { detection, status } = terminal;
  if (terminal.exited) return { state: 'exited', detail: 'the agent ended and its tab is back at a shell' };
  if (!detection?.visibleWorking) {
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
  if (!running) return { state: 'exited', detail: notRunning(paused) };
  if (status === 'blocked') return { state: 'waiting' };
  if (status === 'working') return { state: 'busy' };
  const limit = usageLimitReply(lastText);
  return limit ? { state: 'usage-limit', detail: limit } : { state: 'idle' };
}

function notRunning(paused: boolean): string {
  return paused ? 'paused' : 'its agent is not running';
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
