import type { NotifyItem } from './types/notify';
import { SESSION_BOARD_STEPS, type OrchestrationActivity, type OrchestrationPaneOverview, type OrchestrationPrChecks, type OrchestrationSessionOverview, type SessionBoardStep, type SessionStatusFile } from './types/orchestrationSession';
import { approvalHolder } from './approvalStatus';
import { boundary, decodeOptionalBoundary } from './validation/boundaryDecoder';

/*
 * The live board's rules: what a Session's Overview says about each piece of work, read from facts
 * Pane already holds. The desktop and the phone both draw what `sessionBoard` returns, so they always
 * agree. Every host fact added for the board is optional: an older Pane gives a plainer board.
 */

/** Who a piece of work waits on, which is its dot's color. `idle`: no one is on it. */
export type BoardWaitsOn = 'agent' | 'you' | 'stuck' | 'github' | 'idle';

export interface BoardRow {
  key: string;
  name: string;
  step: SessionBoardStep;
  waitsOn: BoardWaitsOn;
  /** Epoch ms when it began waiting on them; absent when that moment is no longer on record. */
  since?: number;
  progress?: string;
  /** Why it is stuck. */
  reason?: string;
  pr?: { number: number; checks?: OrchestrationPrChecks };
  /** The saved machine its Pane is on, when that isn't this one. */
  machine?: { label: string; note?: string };
  /** The tab Look opens: set when the Pane can be opened here. */
  opens?: { paneId: string; panelId?: string };
}

export interface BoardWaiting {
  approvalId: string;
  name: string;
  question: string;
  since: number;
}

export interface BoardDone {
  key: string;
  label: string;
  /** An agent's own words, or what Pane saw happen. */
  detail?: string;
  outcome?: 'merged' | 'closed' | 'archived' | 'done' | 'removed';
  at?: number;
  link?: string;
}

export interface BoardNews { key: string; at: number; text: string }

export interface SessionBoard {
  waiting: BoardWaiting[];
  stuck: BoardRow[];
  work: BoardRow[];
  done: BoardDone[];
  /** What happened after the previous visit, newest first; absent when that visit isn't known. */
  since?: { at: number; news: BoardNews[] };
  pages: SessionStatusFile['pages'];
  decisions: SessionStatusFile['decisions'];
}

type StatusItem = SessionStatusFile['items'][number];

interface PullRequest { number: number; state: 'open' | 'merged' | 'closed'; checks?: OrchestrationPrChecks; openedAt?: string; endedAt?: string }

const NEWS_SHOWN = 8;
const AGENT_STATES = new Set<OrchestrationActivity['kind']>(['working', 'blocked', 'idle', 'unknown']);
const FRESH_START_MS = 10_000;
/** A question and the "blocked" report it came with are one piece of news. */
const SAME_QUESTION_MS = 2 * 60_000;

/** The board for a Session's overview and its open approvals (`approvals`, as the Session's own list picks them). */
export function sessionBoard(overview: OrchestrationSessionOverview, approvals: readonly NotifyItem[]): SessionBoard {
  const panes = new Map(overview.panes.map(pane => [pane.paneId, pane]));
  const activity = [...overview.activity].sort((left, right) => left.at.localeCompare(right.at));
  const claimed = new Set<string>();
  const work: BoardRow[] = [];
  const done: BoardDone[] = [];
  const names = new Map<string, string>();

  const place = (item: StatusItem | undefined, pane: OrchestrationPaneOverview | undefined, key: string) => {
    const name = item?.name ?? pane?.name ?? '';
    if (pane) names.set(pane.paneId, name);
    const pr = (pane && pullRequestOf(pane)) ?? (item?.pr === undefined ? undefined : { number: item.pr, state: 'open' as const });
    const finished = outcomeOf(item, pane, pr, activity);
    if (finished) done.push({ key, label: pr ? `${name} #${pr.number}` : name, ...finished });
    else work.push(rowOf({ item, pane, pr, key, name, activity, approvals: pane ? approvals.filter(approval => approval.source.paneId === pane.paneId) : [] }));
  };

  // One row per Pane: the first item that links it names it, and a later one is shown without it.
  for (const [index, item] of (overview.statusFile?.items ?? []).entries()) {
    const pane = item.paneId !== undefined && !claimed.has(item.paneId) ? panes.get(item.paneId) : undefined;
    if (pane) claimed.add(pane.paneId);
    place(item, pane, pane ? `pane:${pane.paneId}` : `item:${index}`);
  }
  for (const pane of overview.panes) if (!claimed.has(pane.paneId)) place(undefined, pane, `pane:${pane.paneId}`);

  const waiting = approvals.filter(approval => approvalHolder(approval) === 'you');
  askedAboutByPr(work, waiting, panes);
  const written = overview.statusFile?.done ?? [];
  const writtenPrs = new Set(written.flatMap(entry => prNumbersIn(entry.label)));
  return {
    waiting: waiting.map(approval => ({
      approvalId: approval.id,
      name: (approval.source.paneId !== undefined ? names.get(approval.source.paneId) : undefined) ?? askerName(approval),
      question: approval.title,
      since: approval.createdAt,
    })),
    stuck: work.filter(row => row.waitsOn === 'stuck'),
    work,
    done: [
      ...done.filter(entry => !prNumbersIn(entry.label).some(number => writtenPrs.has(number))).sort((left, right) => (right.at ?? 0) - (left.at ?? 0)),
      ...written.map((entry, index) => ({ key: `done:${index}`, ...entry })),
    ],
    since: newsSince(overview, activity, approvals, names),
    pages: overview.statusFile?.pages ?? [],
    decisions: overview.statusFile?.decisions ?? [],
  };
}

/** The Session's latest events. An agent's own state changes are left out: its row and dot show those. */
export function boardActivity(overview: OrchestrationSessionOverview): OrchestrationActivity[] {
  return overview.activity.filter(entry => !AGENT_STATES.has(entry.kind)).slice(0, 12);
}

/** The Pane's pull request: the host's PR watch, else its cached git status, else what an agent reported. */
function pullRequestOf(pane: OrchestrationPaneOverview): PullRequest | undefined {
  if (pane.pr) return pane.pr;
  const number = pane.git?.prNumber ?? pane.report?.pr;
  if (number === undefined) return undefined;
  const state = pane.git?.prNumber === undefined ? undefined : pane.git.prState?.toLowerCase();
  return { number, state: state === 'merged' || state === 'closed' ? state : 'open' };
}

function outcomeOf(item: StatusItem | undefined, pane: OrchestrationPaneOverview | undefined, pr: PullRequest | undefined, activity: readonly OrchestrationActivity[]): Pick<BoardDone, 'outcome' | 'at' | 'detail'> | undefined {
  if (pr?.state === 'merged') return { outcome: 'merged', at: timeOf(pr.endedAt) };
  if (pane?.missing) return { outcome: 'removed' };
  if (pane?.archived) return { outcome: 'archived' };
  const working = pane?.panels.some(panel => panel.progress || panel.state === 'working') === true;
  if (pr?.state === 'closed' && !working) return { outcome: 'closed', at: timeOf(pr.endedAt) };
  if (pane?.report?.state === 'done' && !pr && !workedSince(pane, pane.report.reportedAt, activity)) return { outcome: 'done', at: timeOf(pane.report.reportedAt) };
  if (item?.state === 'done' && !working) return { outcome: 'done', detail: item.next };
  return undefined;
}

interface RowFacts {
  item: StatusItem | undefined;
  pane: OrchestrationPaneOverview | undefined;
  pr: PullRequest | undefined;
  key: string;
  name: string;
  activity: readonly OrchestrationActivity[];
  approvals: readonly NotifyItem[];
}

function rowOf({ item, pane, pr, key, name, activity, approvals }: RowFacts): BoardRow {
  const open = pr?.state === 'open' ? pr : undefined;
  const row: BoardRow = {
    key, name,
    step: furthest(item?.step, open ? (open.checks === 'passed' ? 'review' : 'test') : 'build', open !== undefined),
    ...(pane ? waitOf(pane, open, activity, approvals) : itemWait(item)),
  };
  const progress = pane?.panels.flatMap(panel => panel.progress ? [panel.progress] : []);
  if (progress?.length) row.progress = progress.join(' · ');
  if (open) row.pr = { number: open.number, ...(open.checks && { checks: open.checks }) };
  if (pane?.machine) {
    const note = pane.machine.state === 'unreachable' ? 'unreachable' : pane.machine.state === 'older-pane' ? 'needs a Pane update' : undefined;
    row.machine = { label: pane.machine.label, ...(note && { note }) };
  } else if (pane) row.opens = { paneId: pane.paneId, ...row.opens };
  return row;
}

/** The further of the step an agent set and the one the pull request shows. With no pull request, an agent's step stands alone. */
function furthest(written: SessionBoardStep | undefined, shown: SessionBoardStep, hasPr: boolean): SessionBoardStep {
  if (!written) return shown;
  if (!hasPr) return written;
  return SESSION_BOARD_STEPS.indexOf(written) > SESSION_BOARD_STEPS.indexOf(shown) ? written : shown;
}

type Wait = Pick<BoardRow, 'waitsOn' | 'since' | 'reason' | 'opens'>;

function waitOf(pane: OrchestrationPaneOverview, pr: PullRequest | undefined, activity: readonly OrchestrationActivity[], approvals: readonly NotifyItem[]): Wait {
  const yours = approvals.filter(approval => approvalHolder(approval) === 'you');
  if (yours.length > 0) return { waitsOn: 'you', since: Math.min(...yours.map(approval => approval.createdAt)) };
  // 'sent' is an answer held for Undo, on its way to the agent.
  const replied = approvals.filter(approval => approval.state === 'sent' || approvalHolder(approval) === 'agent');
  if (replied.length > 0) return { waitsOn: 'agent', since: latest(replied.map(approval => approval.reply?.at)) };
  const report = pane.report;
  if (report && (report.state === 'failed' || report.state === 'blocked') && !workedSince(pane, report.reportedAt, activity)) {
    return {
      waitsOn: 'stuck', since: timeOf(report.reportedAt), opens: { paneId: pane.paneId, panelId: report.panelId },
      reason: firstLine(report.question ?? plainSummary(report.summary)) ?? (report.state === 'failed' ? 'The agent reported that it failed.' : 'The agent reported that it is blocked.'),
    };
  }
  const blocked = pane.panels.find(panel => panel.state === 'blocked');
  if (blocked) return { waitsOn: 'stuck', since: stateSince(blocked.panelId, 'blocked', activity), opens: { paneId: pane.paneId, panelId: blocked.panelId }, reason: 'The agent is waiting at a prompt in its tab.' };
  const working = pane.panels.filter(panel => panel.progress || panel.state === 'working');
  if (working.length > 0) {
    const starts = working.map(panel => stateSince(panel.panelId, 'working', activity)).filter(at => at !== undefined);
    return { waitsOn: 'agent', since: starts.length > 0 ? Math.min(...starts) : undefined };
  }
  const idleSince = latest(pane.panels.map(panel => stateSince(panel.panelId, 'idle', activity)));
  // GitHub's turn starts when the pull request is open and the agent has stopped.
  if (pr?.checks === 'pending') return { waitsOn: 'github', since: latest([idleSince, timeOf(pr.openedAt)]) };
  return { waitsOn: 'idle', since: idleSince };
}

const ITEM_WAITS = { now: 'agent', need: 'you', blocked: 'stuck', failed: 'stuck', done: 'idle' } as const;

/** An item with no Pane has only what its agent wrote. */
function itemWait(item: StatusItem | undefined): Wait {
  const waitsOn = item?.state ? ITEM_WAITS[item.state] : 'idle';
  return { waitsOn, ...(waitsOn === 'stuck' && { reason: item?.next ?? 'Its agent marked it as stuck.' }) };
}

/**
 * Whether the Pane's agents took up work again after `reportedAt`, which makes that report old news.
 * An agent is still in its turn when it reports, so only a fresh start counts: working again after a
 * stop, or another tab starting. One over within seconds is a tab coming back after a restart. A member on another machine has no state record here, so there
 * working now counts.
 */
function workedSince(pane: OrchestrationPaneOverview, reportedAt: string, activity: readonly OrchestrationActivity[]): boolean {
  return pane.panels.some(panel => {
    if (panel.progress && panel.panelId === pane.report?.panelId) return true;
    const own = activity.filter(entry => entry.panelId === panel.panelId && entry.kind !== 'report');
    if (own.length === 0) return panel.state === 'working' && (pane.machine !== undefined || panel.panelId !== pane.report?.panelId);
    const after = own.filter(entry => entry.at > reportedAt);
    const before = own[own.length - after.length - 1];
    return after.some((entry, index) => {
      if (entry.kind !== 'working' || (after[index - 1] ?? before)?.kind === 'working') return false;
      const stopped = after.slice(index).find(next => next.kind !== 'working');
      return stopped ? Date.parse(stopped.at) - Date.parse(entry.at) >= FRESH_START_MS : panel.state === 'working';
    });
  });
}

/** When the tab entered the state it is in: the start of its record's last unbroken run of it. */
function stateSince(panelId: string, state: OrchestrationActivity['kind'], activity: readonly OrchestrationActivity[]): number | undefined {
  let since: number | undefined;
  for (const entry of activity) {
    if (entry.panelId !== panelId || entry.kind === 'report') continue;
    if (entry.kind !== state) since = undefined;
    else since ??= timeOf(entry.at);
  }
  return since;
}

/** A question its orchestrator asks itself names the work by its pull request: "Merge #809?" is about that row. */
function askedAboutByPr(work: BoardRow[], approvals: readonly NotifyItem[], panes: ReadonlyMap<string, OrchestrationPaneOverview>): void {
  for (const approval of approvals) {
    if (approval.source.paneId !== undefined && panes.has(approval.source.paneId)) continue;
    const numbers = prNumbersIn(approval.title);
    for (const row of work) {
      if (!row.pr || !numbers.includes(row.pr.number) || row.waitsOn === 'stuck' || row.waitsOn === 'you') continue;
      row.waitsOn = 'you';
      row.since = approval.createdAt;
    }
  }
}

function newsSince(overview: OrchestrationSessionOverview, activity: readonly OrchestrationActivity[], approvals: readonly NotifyItem[], names: ReadonlyMap<string, string>): SessionBoard['since'] {
  const at = timeOf(overview.previousOpenedAt);
  if (at === undefined) return undefined;
  const news: BoardNews[] = [];
  const add = (key: string, when: number | undefined, text: string) => {
    if (when !== undefined && when > at) news.push({ key, at: when, text });
  };
  const questions: Array<{ paneId?: string; at: number }> = [];
  for (const entry of activity) {
    const name = (entry.paneId !== undefined ? names.get(entry.paneId) : undefined) ?? 'A Pane';
    const when = timeOf(entry.at);
    if (entry.kind === 'associated') add(entry.id, when, `${name}: joined the Session`);
    else if (entry.kind === 'report' && when !== undefined) {
      if (entry.message.startsWith('Worker reported blocked')) questions.push({ paneId: entry.paneId, at: when });
      add(entry.id, when, `${name}: ${reportNews(entry.message)}`);
    }
  }
  for (const pane of overview.panes) {
    const name = names.get(pane.paneId) ?? pane.name;
    if (!pane.pr) continue;
    add(`${pane.paneId}:opened`, timeOf(pane.pr.openedAt), `${name}: pull request #${pane.pr.number} opened`);
    if (pane.pr.state !== 'open') add(`${pane.paneId}:ended`, timeOf(pane.pr.endedAt), `${name}: pull request #${pane.pr.number} ${pane.pr.state}`);
  }
  for (const approval of approvals) {
    const { paneId } = approval.source;
    if (questions.some(question => question.paneId === paneId && Math.abs(question.at - approval.createdAt) < SAME_QUESTION_MS)) continue;
    add(approval.id, approval.createdAt, `${(paneId !== undefined ? names.get(paneId) : undefined) ?? askerName(approval)}: asked you a question`);
  }
  return { at, news: news.sort((left, right) => right.at - left.at).slice(0, NEWS_SHOWN) };
}

/** The host records a report as "Worker reported ready: PR #747 at fc5dce9." */
function reportNews(message: string): string {
  const match = /^Worker reported (ready|blocked|failed|done)(?:: PR #(\d+))?/.exec(message);
  const about = match?.[2] ? `, pull request #${match[2]}` : '';
  switch (match?.[1]) {
    case 'ready': return `ready${about}`;
    case 'done': return `done${about}`;
    case 'failed': return 'the agent reported a failure';
    case 'blocked': return 'asked a question';
    default: return message;
  }
}

function askerName(approval: NotifyItem): string {
  if (approval.source.autopilot) return 'Autopilot';
  return approval.source.session?.orchestrator ? 'Orchestrator' : approval.source.name;
}

const statusFailureSchema = boundary.object({ failure: boundary.string });

/** A summary sent as a status file is JSON for the orchestrator: only its `failure` is for a person. */
function plainSummary(summary: string | undefined): string | undefined {
  if (!summary?.trimStart().startsWith('{')) return summary;
  try {
    return decodeOptionalBoundary(JSON.parse(summary), statusFailureSchema)?.failure;
  } catch {
    return undefined;
  }
}

const REASON_MAX = 240;
function firstLine(text: string | undefined): string | undefined {
  const line = text?.split('\n').map(part => part.trim()).find(part => part.length > 0);
  if (!line) return undefined;
  return line.length > REASON_MAX ? `${line.slice(0, REASON_MAX - 1)}…` : line;
}

function prNumbersIn(text: string): number[] {
  return [...text.matchAll(/#(\d+)\b/g)].map(match => Number(match[1]));
}

function timeOf(value: string | undefined): number | undefined {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

function latest(times: ReadonlyArray<number | undefined>): number | undefined {
  const known = times.filter(at => at !== undefined);
  return known.length > 0 ? Math.max(...known) : undefined;
}

/** How long a piece has been in its state: "12 min", "2 h 10 min", "3 d 4 h". */
export function boardDuration(since: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  return hours % 24 === 0 ? `${Math.floor(hours / 24)} d` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export const BOARD_STEP_LABEL = { plan: 'Plan', build: 'Build', test: 'Test', review: 'Review', merge: 'Merge' } satisfies Record<SessionBoardStep, string>;

export const BOARD_WAITS_LABEL = {
  agent: 'Agent working', you: 'Waiting on you', stuck: 'Stuck', github: 'Waiting on GitHub', idle: 'Idle',
} satisfies Record<BoardWaitsOn, string>;

/** The line under a piece's name: "#812", "#815 · checks failed", "No PR yet", with its machine. */
export function boardRowNote(row: BoardRow): string {
  const pr = row.pr ? `#${row.pr.number}${row.pr.checks === 'failed' ? ' · checks failed' : ''}` : 'No PR yet';
  const note = row.progress ? `${row.progress} · ${pr}` : pr;
  if (!row.machine) return note;
  return `${note} · on ${row.machine.label}${row.machine.note ? `, ${row.machine.note}` : ''}`;
}

/** "Live, 1 of 7 done". */
export function boardProgress(board: SessionBoard): string {
  const total = board.work.length + board.done.length;
  return total === 0 ? 'Live' : `Live, ${board.done.length} of ${total} done`;
}

/** "10:30", with the day once it isn't today. */
export function boardTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

const OUTCOME_LABEL = { merged: 'merged', closed: 'closed without merging', archived: 'archived', done: 'reported done', removed: 'its Pane was deleted' } satisfies Record<NonNullable<BoardDone['outcome']>, string>;

/** How a finished piece ended: the agent's words, or "merged at 9:40". */
export function boardDoneDetail(entry: BoardDone, now: number): string | undefined {
  if (entry.detail) return entry.detail;
  if (!entry.outcome) return undefined;
  return entry.at === undefined ? OUTCOME_LABEL[entry.outcome] : `${OUTCOME_LABEL[entry.outcome]} at ${boardTime(entry.at, now)}`;
}
