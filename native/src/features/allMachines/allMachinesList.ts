import type { AgentDisplayStatus } from '@shared/types/agentStatus';
import type { NotifyItem, NotifySharedState } from '@shared/types/notify';
import type { OrchestrationSessionSummary, SessionActivity } from '@shared/types/orchestrationSession';
import type { TerminalPausedMark } from '@shared/types/panels';
import type { PanePermissionRequest } from '@shared/types/permissions';

import { answeredItems, approvalAt, approvalItems, isWithAgent, staleItems, type OfflineMachine } from '@/features/approvals/approvals';
import { paneAgent, paneDisplayStatus, waitingTabs, type AgentStatusSnapshot } from '@/features/panes/agentStatus';
import type { ProjectWithPanes } from '@/features/panes/paneList';

/** A machine's lists besides its projects, each its own read. */
export type MachinePart = 'statuses' | 'permissions' | 'notify' | 'sessions';

/** What home lists for one machine; every read but the projects may be missing. */
export interface MachineSnapshot {
  projects: ProjectWithPanes[];
  statuses?: AgentStatusSnapshot;
  permissions?: PanePermissionRequest[];
  notify?: NotifySharedState;
  /** Orchestrator Sessions; missing on hosts without them. */
  sessions?: OrchestrationSessionSummary[];
  /** Which Sessions have an agent at work; missing on hosts that don't say, and when the read failed. */
  activity?: SessionActivity[];
  /**
   * The lists whose read failed this time (it timed out, say): each holds its last answer, or
   * nothing when there is none. Left out when every read answered.
   */
  missed?: readonly MachinePart[];
}

/** The reads that say what waits on the person there: its Panes' statuses, permission requests and approvals. */
const WAITING_PARTS: readonly MachinePart[] = ['statuses', 'permissions', 'notify'];

/** Whether a machine answered, but not with everything that waits on the person there: none known is then not none. */
export const missedWaiting = (feed: MachineFeed): boolean => WAITING_PARTS.some(part => feed.snapshot?.missed?.includes(part));

/** Other machines are read every 15 s, so a list older than this is from before the phone was away, or saved on it. */
const OLD_READ_MS = 60_000;

/** Whether a machine's lists are from before and are being read again: none known to wait is then not none yet. */
export const checkingWaiting = (feed: MachineFeed, now: number): boolean => feed.checking === true || (feed.readAt !== undefined && now - feed.readAt > OLD_READ_MS);

/** One saved machine's rows for All machines. */
export interface MachineFeed {
  /** The saved profile id: with a row's own id, it names the row. */
  key: string;
  name: string;
  /** Undefined until the first read answers. */
  snapshot: MachineSnapshot | undefined;
  /** Set while the machine can't be reached: its rows are from this time, and are drawn dimmed. */
  offlineSince?: number;
  /** The machine the phone is on: a list that says what waits there is from before, and is being read again. */
  checking?: boolean;
  /** Any other machine: epoch ms of the last read that answered; 0 before the first. */
  readAt?: number;
  /** The machine the phone is on answers list by list: which lists are still on their way. */
  waiting?: { lists: boolean; approvals: boolean; sessions?: boolean };
  /** It answers, but its list couldn't be read. */
  error?: string;
}

/**
 * Whether every machine's lists, and every machine's approvals, have answered. An offline machine
 * counts with its last-known rows; with none it counts as unreachable, adding nothing, once another
 * machine has rows, so one asleep computer never holds up All. One whose lists failed counts its
 * lists. Until then a count shows a dash and "Nothing needs you" waits, so a list on its way, or a
 * lone machine that is offline and never seen, never reads as zero.
 */
export function feedsAnswered(feeds: readonly MachineFeed[]): { lists: boolean; approvals: boolean } {
  const anyRows = feeds.some(feed => feed.snapshot !== undefined);
  const answered = (feed: MachineFeed, part: 'lists' | 'approvals') => (feed.offlineSince !== undefined && anyRows)
    || (part === 'lists' && feed.error !== undefined)
    || (feed.snapshot !== undefined && !feed.waiting?.[part]);
  return {
    lists: feeds.every(feed => answered(feed, 'lists')),
    approvals: feeds.every(feed => answered(feed, 'approvals')),
  };
}

interface RowBase {
  /** Unique across machines: project ids and Pane ids can repeat from one machine to the next. */
  key: string;
  machineKey: string;
  /** Its machine can't be reached; the row is from `offlineSince`. */
  stale: boolean;
}

/** What Approvals sorts by: the Session and project a question or request belongs to, and its time. */
interface WaitingBase extends RowBase {
  session?: { id: string; name: string };
  project?: string;
  at: number;
  /** False for an answer held for Undo, or a reply the agent is reading: it shows, but doesn't count. */
  waiting: boolean;
  /** The agent is reading the person's reply: listed under With the agent. */
  withAgent?: boolean;
}

type QuestionRow = WaitingBase & { type: 'question'; item: NotifyItem };

export type WaitingRow =
  | QuestionRow
  | WaitingBase & { type: 'permission'; request: PanePermissionRequest; paneName: string; waitingTab?: string };

export interface AllPane {
  id: string;
  name: string;
  repository: string;
  /** The Session this Pane works for, when one does. */
  session?: { id: string; name: string };
  pinned: boolean;
  status: AgentDisplayStatus;
  /** The tab whose agent waits for the person. A link names it: where it opens, the phone's own statuses can be old. */
  waitingTab?: string;
  agent?: string;
  paused?: TerminalPausedMark;
  /** Epoch ms of its last activity, or its creation. */
  activeAt: number;
}

export type RecentRow =
  | RowBase & {
    type: 'pane';
    pane: AllPane;
    /** Epoch ms someone last opened it, on any device. Left out for hosts that don't report Sessions' `openedAt`. */
    openedAt?: number;
  }
  | RowBase & {
    type: 'session';
    session: OrchestrationSessionSummary;
    paneCount: number;
    activeAt: number;
    /** Epoch ms someone last opened it, on any device. Hosts before `openedAt` leave it out. */
    openedAt?: number;
  };

export interface AllMachinesList {
  /** Every online machine's questions (with answers held for Undo), oldest first, then its permission requests. */
  waiting: WaitingRow[];
  /** Online machines' stale questions, oldest first: a collapsed group, out of the counts. */
  staleQuestions: QuestionRow[];
  /** Online machines' answered and closed questions of today, newest first: a collapsed group, out of the counts. */
  answered: QuestionRow[];
  /** One row per machine that isn't online and had something waiting, instead of its cards. */
  offline: OfflineMachine[];
  /** Every Pane and Session, newest activity first. */
  recent: RecentRow[];
}

/**
 * All machines on home: what's waiting on you from every machine, then every Pane and Session by
 * newest activity. Archived and hidden ones stay out. `query` keeps rows whose name, repository,
 * Session or machine contains every word.
 */
export function buildAllMachinesList(machines: readonly MachineFeed[], query: string, now: number = Date.now()): AllMachinesList {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (...texts: Array<string | undefined>) => {
    const text = texts.filter(Boolean).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  };

  const questions: WaitingRow[] = [];
  const permissions: WaitingRow[] = [];
  const staleQuestions: QuestionRow[] = [];
  const answered: QuestionRow[] = [];
  const offline: OfflineMachine[] = [];
  const recent: RecentRow[] = [];
  for (const machine of machines) {
    const snapshot = machine.snapshot;
    if (!snapshot) continue;
    const base = (kind: string, id: string): RowBase => ({ key: `${machine.key}:${kind}:${id}`, machineKey: machine.key, stale: machine.offlineSince !== undefined });
    const pending = snapshot.permissions ?? [];
    const asked = approvalItems(snapshot.notify);
    const blocked = new Set([...pending.map(request => request.sessionId), ...asked.flatMap(item => (item.state === 'waiting' && !isWithAgent(item) && item.source.paneId) || [])]);
    const sessions = (snapshot.sessions ?? []).filter(session => !session.archived);
    // Hosts before Sessions' `openedAt` also left a Pane's last view stale (opening its Session never set it).
    const reportsOpens = (snapshot.sessions ?? []).some(session => session.openedAt !== undefined);
    const sessionOf = new Map(sessions.flatMap(session => session.associations.map(association => [association.paneId, { id: session.id, name: session.name }] as const)));
    const paneNames = new Map<string, string>();
    const projectOfPane = new Map<string, string>();
    // Not for a Session's own chat Pane, which is hidden: a link to it opens the Session, and a tab named there would open the bare Pane.
    const waitingTabOf = new Map<string, string | undefined>();

    for (const project of snapshot.projects) {
      for (const pane of project.sessions ?? []) {
        paneNames.set(pane.id, pane.name);
        projectOfPane.set(pane.id, project.name);
        if (pane.archived || pane.isHidden) continue;
        if (snapshot.statuses) waitingTabOf.set(pane.id, waitingTabs(snapshot.statuses, pane.id)[0]);
        const session = sessionOf.get(pane.id);
        if (!matches(pane.name, project.name, session?.name, machine.name)) continue;
        recent.push({
          ...base('pane', pane.id),
          type: 'pane',
          pane: {
            id: pane.id,
            name: pane.name,
            repository: project.name,
            session,
            pinned: Boolean(pane.isFavorite),
            status: blocked.has(pane.id) ? 'blocked' : snapshot.statuses ? paneDisplayStatus(snapshot.statuses, pane.id) : 'unknown',
            waitingTab: waitingTabOf.get(pane.id),
            agent: snapshot.statuses ? paneAgent(snapshot.statuses, pane.id) : undefined,
            paused: pane.paused,
            activeAt: timeOf(pane.lastActivity) ?? timeOf(pane.createdAt) ?? 0,
          },
          openedAt: reportsOpens ? timeOf(pane.lastViewedAt) : undefined,
        });
      }
    }
    for (const session of sessions) {
      if (!matches(session.name, machine.name)) continue;
      const paneCount = session.associations.filter(association => paneNames.has(association.paneId)).length;
      recent.push({ ...base('session', session.id), type: 'session', session, paneCount, activeAt: timeOf(session.updatedAt) ?? 0, openedAt: timeOf(session.openedAt) });
    }
    // A machine that isn't online shows one row with its count, never cards you can't act on.
    // One its agent has counts too: whether that agent stopped can't be read.
    if (machine.offlineSince !== undefined) {
      const count = asked.filter(item => item.state === 'waiting').length + pending.length;
      if (count > 0) offline.push({ key: machine.key, name: machine.name, waiting: count });
      continue;
    }
    const questionRow = (item: NotifyItem): QuestionRow => {
      const { session, project } = item.source;
      const withAgent = isWithAgent(item);
      return { ...base('question', item.id), type: 'question', item, at: approvalAt(item), waiting: item.state === 'waiting' && !withAgent, ...(withAgent ? { withAgent } : {}), ...(session ? { session: { id: session.id, name: session.name } } : {}), ...(project ? { project } : {}) };
    };
    questions.push(...asked.map(questionRow));
    staleQuestions.push(...staleItems(snapshot.notify).map(questionRow));
    answered.push(...answeredItems(snapshot.notify, now).map(questionRow));
    permissions.push(...pending.map(request => {
      const session = sessionOf.get(request.sessionId);
      const project = projectOfPane.get(request.sessionId);
      return {
        ...base('permission', request.id),
        type: 'permission' as const,
        request,
        paneName: paneNames.get(request.sessionId) ?? 'Pane',
        waitingTab: waitingTabOf.get(request.sessionId),
        at: request.timestamp,
        waiting: true,
        ...(session ? { session } : {}),
        ...(project ? { project } : {}),
      };
    }));
  }

  const questionTime = (row: WaitingRow) => (row.type === 'question' ? row.item.createdAt : 0);
  const recentTime = (row: RecentRow) => (row.type === 'pane' ? row.pane.activeAt : row.activeAt);
  return {
    waiting: [...questions.sort((a, b) => questionTime(a) - questionTime(b)), ...permissions],
    staleQuestions: staleQuestions.sort((a, b) => a.item.createdAt - b.item.createdAt),
    answered: answered.sort((a, b) => (b.item.resolvedAt ?? b.item.createdAt) - (a.item.resolvedAt ?? a.item.createdAt)),
    offline,
    recent: recent.sort((a, b) => recentTime(b) - recentTime(a)),
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in the row's few characters: "now", "9 min", "3 h", "2 days". */
export function sinceLabel(at: number, now: number): string {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? '1 day' : `${days} days`;
}

/** Home's Recent: how many rows it shows before Show more, and after. */
export const RECENT_PREVIEW = 3;
const RECENT_LIMIT = 10;

/**
 * The Panes and Sessions last opened, newest first: what the host reports, or this phone opened
 * (`onPhone`: by machine, then Pane id). A Session counts as opened when its chat or a Pane in it was.
 */
export function recentlyOpened(recent: readonly RecentRow[], onPhone: Readonly<Record<string, Readonly<Record<string, number>>>> = {}): RecentRow[] {
  const paneOpened = new Map(recent.flatMap(row => (row.type === 'pane' ? [[row.key, latest(row.openedAt, onPhone[row.machineKey]?.[row.pane.id])] as const] : [])));
  return recent
    .map((row): RecentRow => (row.type === 'pane'
      ? { ...row, openedAt: paneOpened.get(row.key) }
      : {
        ...row,
        openedAt: latest(
          row.openedAt,
          onPhone[row.machineKey]?.[row.session.internalSessionId],
          ...row.session.associations.map(association => paneOpened.get(`${row.machineKey}:pane:${association.paneId}`)),
        ),
      }))
    .filter(row => row.openedAt !== undefined)
    // A Session sits above the Pane that made it recent.
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0) || Number(b.type === 'session') - Number(a.type === 'session'))
    .slice(0, RECENT_LIMIT);
}

function latest(...times: Array<number | undefined>): number | undefined {
  const known = times.filter((time): time is number => time !== undefined);
  return known.length > 0 ? Math.max(...known) : undefined;
}

/** An ISO time, or SQLite's UTC `YYYY-MM-DD HH:MM:SS` (a Pane's `lastViewedAt`). */
function timeOf(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const time = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(iso) ? `${iso.replace(' ', 'T')}Z` : iso);
  return Number.isNaN(time) ? undefined : time;
}
