import type { ConnectionNotice } from '@shared/remoteClient';
import type { OrchestrationSessionSummary } from '@shared/types/orchestrationSession';
import type { TodosSnapshot } from '@shared/types/todos';
import { sessionIsUnread } from '@shared/sessionUnread';

import { buildAllMachinesList, type AllMachinesList, type MachineFeed } from '@/features/allMachines/allMachinesList';
import { sessionKey } from '@/features/approvals/approvals';
import { countsFor, sessionTodoScope } from '@/features/approvals/sessionApprovals';
import { paneDisplayStatus } from '@/features/panes/agentStatus';
import { describePermission } from '@/features/panes/permissions';

import { waitingThings } from './seenWaiting';
import { boardCounts, type BoardTile } from './statusBoard';

/** One Session on Home, on one machine. */
export interface SessionRow {
  /** Unique across machines. */
  key: string;
  machineKey: string;
  session: OrchestrationSessionSummary;
  /** Its machine can't be reached: the row shows what it last sent. */
  stale: boolean;
  /** Its agent replied since anyone last opened it. */
  unread: boolean;
  /** Its own agent, or an agent in one of its Panes, works. */
  working: boolean;
  paused: boolean;
  /** The approvals that wait on you in it, as its Approvals tab counts them, also while its machine is offline. */
  waiting: number;
  /** The newest thing that waits on you in it, in words: also one its Panes ask outside an approval of its own. */
  question?: string;
  message?: string;
  repliedAt?: number;
  /** Epoch ms of its latest reply or question, else when it was made (see `repliesReported`): its time. */
  at: number;
}

/** The last message a Session's own agent finished, from hosts that send it, with its time in epoch ms. */
export function latestMessage({ latestMessage: message }: OrchestrationSessionSummary): { text: string; at: number | undefined } | undefined {
  // A newer Pane could send something else here, which React Native can't draw.
  return message?.text && typeof message.text === 'string' ? { text: message.text, at: timeOf(message.at) } : undefined;
}

/** How many of `rows` work now: the number Home's "Working" filter shows. */
export function workingSessions(rows: readonly SessionRow[]): number {
  return rows.filter(row => row.working).length;
}

/**
 * The collapsed rail's counts. Working is Home's, working Sessions, as its tap opens that filter;
 * All, Needs you and Pinned are the board's, as their taps open Panes and Approvals.
 */
export function railCounts(list: Parameters<typeof boardCounts>[0], held: Parameters<typeof boardCounts>[1], rows: readonly SessionRow[]): Record<BoardTile, number> {
  return { ...boardCounts(list, held), working: workingSessions(rows) };
}

/**
 * Every Session on the machines in `feeds`, in the order you arranged them (`savedOrder`), and how
 * much waits on you in total.
 * `held`: approvals archived but still held for Undo, which neither show nor count. An offline
 * machine's approvals count as it last sent them, so its rows keep their number. `todos`: the to-dos
 * of the machine the phone is on, whose approvals count in the Session that requested them.
 */
export function homeSessions(feeds: readonly MachineFeed[], held: ReadonlySet<string> = new Set(), todos?: { machineKey: string; read: TodosSnapshot | undefined }): { rows: SessionRow[]; waiting: number } {
  const offline = new Set(feeds.filter(feed => feed.offlineSince !== undefined).map(feed => feed.key));
  const listed = buildAllMachinesList(feeds.map(feed => ({ ...feed, offlineSince: undefined })), '');
  const list = { ...listed, waiting: listed.waiting.filter(row => !held.has(row.key)) };
  const things = waitingThings(list, listed.waiting.filter(row => held.has(row.key)));
  const described = describeWaiting(list);
  const bySession = new Map<string, Array<{ text: string; at: number }>>();
  for (const thing of things) {
    if (!thing.sessionId) continue;
    const key = sessionKey(thing.machineKey, thing.sessionId);
    bySession.set(key, [...(bySession.get(key) ?? []), described.get(thing.key) ?? { text: '', at: 0 }]);
  }
  const workingPanes = new Set(list.recent.flatMap(row => (row.type === 'pane' && row.pane.status === 'working' && !row.pane.paused ? [`${row.machineKey}:${row.pane.id}`] : [])));
  const snapshots = new Map(feeds.map(feed => [feed.key, feed.snapshot]));
  // Where a machine reports replies, a Session without one shows when it was made, which pinning
  // doesn't change. An older Pane reports none, so there the last change is the only sign of work.
  const repliesReported = new Set(feeds.filter(feed => feed.snapshot?.sessions?.some(session => session.agentRepliedAt)).map(feed => feed.key));

  const rows = list.recent.flatMap((row): SessionRow[] => {
    if (row.type !== 'session') return [];
    const { session, machineKey } = row;
    const stale = offline.has(machineKey);
    const paused = Boolean(session.paused);
    const { activity, statuses } = snapshots.get(machineKey) ?? {};
    const asked = bySession.get(sessionKey(machineKey, session.id)) ?? [];
    const scope = sessionTodoScope(todos?.machineKey === machineKey ? todos.read : undefined, session.id);
    const newest = asked.reduce<{ text: string; at: number } | undefined>((last, next) => (last && last.at >= next.at ? last : next), undefined);
    const message = latestMessage(session);
    // A turn that was cut off counts as a reply but leaves the older message in place.
    const repliedAt = Math.max(message?.at ?? 0, timeOf(session.agentRepliedAt) ?? 0) || undefined;
    return [{
      key: row.key,
      machineKey,
      session,
      stale,
      unread: !stale && sessionIsUnread(session),
      // What a machine is doing now isn't known while it can't be reached, or from what the phone saved last time.
      working: !stale && !paused && (
        // The host's own answer covers the Session's agent and its Panes; older ones leave it to their statuses.
        activity
          ? activity.some(entry => entry.sessionId === session.id && entry.state === 'working')
          : statuses !== undefined && !statuses.saved && (paneDisplayStatus(statuses, session.internalSessionId) === 'working'
            || session.associations.some(association => !association.machine && workingPanes.has(`${machineKey}:${association.paneId}`)))
      ),
      paused,
      waiting: list.waiting.filter(entry => entry.type === 'question' && entry.waiting && entry.machineKey === machineKey && countsFor(entry.item, session.id, scope)).length,
      ...(newest?.text ? { question: newest.text } : {}),
      ...(message ? { message: message.text } : {}),
      ...(repliedAt === undefined ? {} : { repliedAt }),
      at: Math.max(repliedAt ?? 0, newest?.at ?? 0) || ((repliesReported.has(machineKey) ? timeOf(session.createdAt) : undefined) ?? row.activeAt),
    }];
  });
  return { rows: savedOrder(rows, feeds), waiting: things.length };
}

/**
 * The desktop's order: Pinned first, then the rest, each machine by machine (in `feeds` order) and
 * within a machine in the order it lists its Sessions, which is the order dragged on any device.
 */
function savedOrder(rows: SessionRow[], feeds: readonly MachineFeed[]): SessionRow[] {
  const machineAt = new Map(feeds.map((feed, at) => [feed.key, at]));
  const placeOf = new Map(feeds.flatMap(feed => (feed.snapshot?.sessions ?? []).map((session, at) => [sessionKey(feed.key, session.id), at] as const)));
  const place = (row: SessionRow) => placeOf.get(sessionKey(row.machineKey, row.session.id)) ?? Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => Number(Boolean(b.session.isPinned)) - Number(Boolean(a.session.isPinned))
    || (machineAt.get(a.machineKey) ?? 0) - (machineAt.get(b.machineKey) ?? 0)
    || place(a) - place(b));
}

/** What each waiting thing says, and when it was asked, by the thing's key. */
function describeWaiting(list: Pick<AllMachinesList, 'waiting' | 'recent'>): Map<string, { text: string; at: number }> {
  return new Map([
    ...list.waiting.map(row => [row.key, {
      text: row.type === 'question' ? row.item.title : `${row.paneName}: ${describePermission(row.request).title}`,
      at: row.at,
    }] as const),
    ...list.recent.flatMap(row => (row.type === 'pane' ? [[row.key, { text: `${row.pane.name} is waiting in its terminal`, at: row.pane.activeAt }] as const] : [])),
  ]);
}

/** Home's filter: every Session, the working ones, or one machine's (its key). */
/** `needs`: the Sessions that wait on you (the folded iPhone Duo's filters). */
export type SessionFilter = 'all' | 'working' | 'needs' | (string & {});

/** The rows a filter keeps whose name and latest message hold every word of `query`. */
export function filterSessions(rows: readonly SessionRow[], filter: SessionFilter, query: string): SessionRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (filter === 'working' ? !row.working : filter === 'needs' ? row.waiting === 0 && !row.question : filter !== 'all' && row.machineKey !== filter) return false;
    const text = `${row.session.name} ${row.message ?? ''}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}

/**
 * A row's two lines: what its agent last said; without that the newest question waiting on you,
 * else only its state, else when it last replied. `state` is drawn stronger, before the text.
 */
export function rowPreview(row: SessionRow, now: number): { state?: 'Working' | 'Paused'; text?: string } {
  const state = row.working ? 'Working' : row.paused ? 'Paused' : undefined;
  const text = row.message ?? row.question ?? (state ? undefined : row.repliedAt === undefined ? 'No reply yet' : `Last replied ${repliedLabel(row.repliedAt, now)}`);
  return { ...(state ? { state } : {}), ...(text ? { text } : {}) };
}

function repliedLabel(at: number, now: number): string {
  const label = rowTime(at, now);
  if (label === 'now') return 'just now';
  if (label === 'Yesterday') return 'yesterday';
  if (/^\d+m$/.test(label)) return `${label.slice(0, -1)} min ago`;
  return dayStart(at) === dayStart(now) ? `at ${label}` : `on ${label}`;
}

/** When a machine was last heard, by the clock: a note that counted minutes would be read out again each minute. */
function clockLabel(at: number, now: number): string {
  const clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (dayStart(at) === dayStart(now)) return `at ${clock}`;
  const day = rowTime(at, now);
  return `${day === 'Yesterday' ? 'yesterday' : `on ${day}`} at ${clock}`;
}

/** A row's time for a screen reader, which can take "2m" for two metres. */
function spokenTime(at: number, now: number): string {
  const label = rowTime(at, now);
  if (label === 'now') return 'just now';
  if (label === '1m') return '1 minute ago';
  return /^\d+m$/.test(label) ? `${label.slice(0, -1)} minutes ago` : label;
}

/** A row's time: "now", "2m", the clock earlier today, "Yesterday", a weekday within the week, then the date. */
export function rowTime(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  // Rounded, so a day that daylight saving makes 23 or 25 hours long still counts as one.
  const days = Math.round((dayStart(now) - dayStart(at)) / (24 * 60 * 60_000));
  const date = new Date(at);
  if (days === 0) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function dayStart(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

/** What a screen reader says for a row, in the order a sighted person would want it. */
export function rowSpoken(row: SessionRow, machine: string | undefined, now: number): string {
  const { state, text } = rowPreview(row, now);
  return [
    row.session.name || 'Untitled',
    row.session.isPinned ? 'Pinned' : undefined,
    row.unread ? 'Unread' : undefined,
    row.waiting > 0 ? `${row.waiting} waiting` : undefined,
    state,
    text,
    row.stale ? 'Offline' : spokenTime(row.at, now),
    machine,
  ].filter(Boolean).join(', ');
}

/** What Home says about the machines that can't be reached, and whether their Sessions are from before. */
export function offlineWords(feeds: ReadonlyArray<Pick<MachineFeed, 'name' | 'snapshot' | 'offlineSince'>>, now: number): { title: string; text: string } {
  const names = feeds.map(feed => feed.name);
  const seen = feeds.filter(feed => feed.offlineSince && feed.snapshot?.sessions).length;
  const title = `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} ${names.length > 1 ? 'are' : 'is'} offline.`;
  if (names.length === 1) {
    return { title, text: seen ? `Its Sessions show what it last sent, ${clockLabel(feeds[0].offlineSince ?? now, now)}.` : 'Its Sessions show here once it answers.' };
  }
  if (seen === 0) return { title, text: 'Their Sessions show here once they answer.' };
  return { title, text: seen === names.length ? 'Their Sessions show what they last sent.' : 'Their Sessions show what each last sent, if anything.' };
}

/** What Home says with no list yet and no machine answering: the reason when the phone knows it, else what to check. */
export function unreachableWords(machine: string | undefined, notice: ConnectionNotice | null): { title: string; text: string } {
  return {
    title: machine ? `Can’t reach ${machine}` : 'Can’t reach your machines',
    text: notice?.knownCause ? notice.message : 'Is it awake, with Pane open, and this phone online? Pane keeps trying.',
  };
}

/**
 * What Home shows when it has no Session to list: `loading` until every machine has answered,
 * `failed` when one couldn't read its Sessions, `unreachable` when no machine answers, `unsupported`
 * when every machine that does has a Pane from before Sessions, else `none`.
 */
export function noSessions(feeds: readonly MachineFeed[]): 'loading' | 'failed' | 'unreachable' | 'unsupported' | 'none' {
  const online = feeds.filter(feed => feed.offlineSince === undefined);
  if (online.some(feed => !feed.error && (!feed.snapshot || feed.waiting?.sessions))) return 'loading';
  if (online.length === 0) return 'unreachable';
  if (online.some(feed => feed.error || sessionsMissed(feed))) return 'failed';
  return online.every(feed => feed.snapshot?.sessions === undefined) ? 'unsupported' : 'none';
}

/** The machine answers, but its Sessions couldn't be read and none are left from before. */
export function sessionsMissed(feed: MachineFeed): boolean {
  return feed.offlineSince === undefined && feed.snapshot?.sessions === undefined && Boolean(feed.snapshot?.missed?.includes('sessions'));
}

function timeOf(iso: string | undefined): number | undefined {
  const time = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}
