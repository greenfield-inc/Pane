import { COMPACT_HEADLINE_MAX, COMPACT_SHORT_MAX, COMPACT_SUBHEAD_MAX, compactText, cutAtWord } from '@shared/approvalCompact';
import type { NotifyQuestion } from '@shared/types/notify';
import { STATUS_HISTORY_SLOTS, type StatusHistory } from '@shared/types/statusHistory';

import { buildAllMachinesList, missedWaiting, recentlyOpened, type MachineFeed, type RecentRow, type WaitingRow } from '@/features/allMachines/allMachinesList';
import { homeSessions, railCounts, type SessionRow } from '@/features/home/homeSessions';
import { boardCounts, terminalWaiting, tilePanes, type PaneRecentRow } from '@/features/home/statusBoard';

import { buildHoldMenu, type OpenedPane } from './holdMenu';
import { versionedValue, WIDGET_SNAPSHOT_VERSION, type WidgetColor, type WidgetMachine, type WidgetPaneRow, type WidgetQuestion, type WidgetLive, type WidgetQuickAnswer, type WidgetSnapshot, type WidgetStatus } from './widgetSnapshot';

/** One saved computer as the widgets need it: its feed (features/allMachines), colour and history. */
export interface WidgetComputer {
  feed: MachineFeed;
  color: WidgetColor;
  /** Its last two hours (`mobile:status-history`); null from a computer whose Pane is too old to report it. */
  history: StatusHistory | null;
  /** Paired read only: the Watch answers none of its approvals, and New Session never creates on it. */
  readOnly?: boolean;
}

export interface BuildWidgetSnapshotInput {
  /** Saved computers, in saved order. None: the widgets say "Pair a computer". */
  computers: readonly WidgetComputer[];
  /** When this phone last opened each Pane, by computer, then Pane id (features/home/openedOnPhone.ts). */
  onPhone?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The computer New last created on (`useMachinePrefs.lastNew`): the hold menu's New Session creates there. */
  lastNew?: string | null;
  /** Epoch ms of the newest fresh read. */
  updatedAt: number;
  now: number;
  /** A clock time in the phone's own format: "9:40". */
  clock(at: number): string;
}

/** How many rows each list keeps: more than the largest widget draws, so a scrolling one has some to scroll. */
const ROWS = 12;
const QUESTIONS = 6;

const NO_COUNTS = { all: null, needs: null, working: null, ready: null, pinned: null };
const NO_LIVE: WidgetLive = { counts: { all: 0, needs: 0, working: 0, pinned: 0 }, longest: null, offline: [] };

/**
 * The snapshot the three widgets draw, from the same rows Home lists: Home's counts, Pinned and
 * Recent, what waits on the person, and each computer's line. Pure, so the app and its background
 * refresh write the same thing.
 */
export function buildWidgetSnapshot({ computers: saved, onPhone = {}, lastNew, updatedAt, now, clock }: BuildWidgetSnapshotInput): WidgetSnapshot {
  // Every count, list and line below is made from the lists each computer answered with this time.
  const computers = saved.map(computer => ({ ...computer, feed: answeredLists(computer.feed) }));
  // New Session creates on the computer New was last used on, else the first that takes new Sessions.
  const creators = computers.filter(computer => !computer.readOnly);
  const creator = (creators.find(computer => computer.feed.key === lastNew) ?? creators[0])?.feed;
  const newOn = creator ? { key: creator.key, name: creator.name } : null;
  const menuFor = (state: 'unpaired' | 'loading') => buildHoldMenu({ state, counts: NO_COUNTS, lost: null, waiting: [], lastOpened: null, pinned: [], opened: [], newOn, clock });
  const empty: Omit<WidgetSnapshot, 'state' | 'menu'> = { version: WIDGET_SNAPSHOT_VERSION, updatedAt, unreachable: null, counts: NO_COUNTS, unsure: null, machines: [], pinned: [], recent: [], waiting: [], working: [], ready: [], lastOpened: null, topPin: null, live: NO_LIVE };
  if (computers.length === 0) return { ...empty, state: 'unpaired', menu: menuFor('unpaired') };
  const feeds = computers.map(computer => computer.feed);
  if (feeds.every(feed => feed.snapshot === undefined)) return { ...empty, state: 'loading', menu: menuFor('loading') };

  const list = buildAllMachinesList(feeds, '', now);
  const byKey = new Map(computers.map(computer => [computer.feed.key, computer]));
  const panes = list.recent.filter((row): row is PaneRecentRow => row.type === 'pane');
  const waitingInTerminal = terminalWaiting(list);
  const asking = list.waiting.filter(row => row.waiting);
  // A computer the phone has a fresh answer from: only these count on the Live Activity.
  const answering = new Set(computers.filter(computer => computer.feed.offlineSince === undefined && computer.feed.snapshot !== undefined).map(computer => computer.feed.key));

  const paneRow = (row: PaneRecentRow): WidgetPaneRow => {
    const computer = byKey.get(row.machineKey);
    const since = computer?.feed.offlineSince;
    return {
      id: row.key,
      name: row.pane.name,
      status: statusOf(row),
      paused: row.pane.paused !== undefined,
      faded: row.stale,
      at: row.pane.activeAt,
      detail: row.stale && since !== undefined ? `Offline since ${clock(since)}` : null,
      machineName: computer?.feed.name ?? '',
      machineColor: computer?.color ?? NEUTRAL,
      link: paneLink(row.machineKey, row.pane.id),
    };
  };

  // "Can't reach a computer": no fresh data from the computer most rows are on.
  const busiest = [...computers].sort((a, b) => rowsOn(panes, b.feed.key) - rowsOn(panes, a.feed.key))[0];
  const lost = busiest?.feed.offlineSince !== undefined ? busiest.feed : undefined;
  const lostSince = lost?.offlineSince !== undefined ? clock(lost.offlineSince) : '';

  const pinned = panes.filter(row => row.pane.pinned);
  const pinnedKeys = new Set(pinned.map(row => row.key));
  const opened = recentlyOpened(list.recent, onPhone).filter((row): row is PaneRecentRow => row.type === 'pane' && !pinnedKeys.has(row.key));

  const waiting: WidgetQuestion[] = [
    ...asking.map(row => question(row, answering.has(row.machineKey) && !byKey.get(row.machineKey)?.readOnly)),
    ...waitingInTerminal.map(row => terminalQuestion({ id: row.key, from: row.pane.name, asked: TERMINAL_WAIT, at: row.pane.activeAt, link: paneLink(row.machineKey, row.pane.id) })),
  ];

  // Home's counts, and Ready for the widgets on builds from before Pinned replaced it.
  // Built once a refresh: the Live Activity's totals take the same rows, less the computers that didn't answer.
  const sessions = homeSessions(feeds).rows;
  const known = lost ? NO_COUNTS : { ...sessionCounts(list, sessions), ready: tilePanes(panes, 'ready').length };
  // None is a count only when every computer answered with what waits on it. Else something may wait, and "All clear" would be a guess.
  // One paired Read only never sends its questions here: Needs you counts what this phone is told.
  const silent = computers.find(computer => !answering.has(computer.feed.key))?.feed;
  const unheard = silent ?? computers.find(computer => missedWaiting(computer.feed))?.feed;
  const counts = known.needs === 0 && unheard ? { ...known, needs: null } : known;
  // The Pane this phone opened last, pinned or not; and what any device opened lately, to fill the menu.
  const openedHere = panes.flatMap(row => {
    const at = onPhone[row.machineKey]?.[row.pane.id];
    return at === undefined ? [] : [{ row, at }];
  }).sort((a, b) => b.at - a.at)[0];
  const lastOpened: OpenedPane | null = openedHere ? { row: paneRow(openedHere.row), at: openedHere.at } : null;
  const openedLately = recentlyOpened(list.recent, onPhone).flatMap(row => (row.type === 'pane' && row.openedAt !== undefined ? [{ row: paneRow(row), at: row.openedAt }] : []));
  const pinnedRows = pinned.slice(0, ROWS).map(paneRow);
  const unreachable = lost ? { name: lost.name, since: lostSince, note: `Can't reach ${lost.name}. Showing ${lostSince}.` } : null;
  const away = counts.needs === null && silent ? { name: silent.name, since: silent.offlineSince === undefined ? '' : clock(silent.offlineSince) } : null;

  return {
    version: WIDGET_SNAPSHOT_VERSION,
    updatedAt,
    state: 'ready',
    unreachable,
    counts,
    unsure: counts.needs === null && waiting.length === 0 && unheard ? unsureWords(lost ?? unheard) : null,
    machines: computers.map(computer => machineLine(computer, { lost: computer.feed === lost, needs: rowsOn(asking, computer.feed.key) + rowsOn(waitingInTerminal, computer.feed.key), working: tilePanes(panes.filter(row => row.machineKey === computer.feed.key), 'working').length, now, clock })),
    pinned: pinnedRows,
    recent: opened.slice(0, ROWS).map(paneRow),
    waiting: waiting.slice(0, QUESTIONS),
    working: tilePanes(panes, 'working').slice(0, ROWS).map(paneRow),
    ready: tilePanes(panes, 'ready').slice(0, ROWS).map(paneRow),
    menu: buildHoldMenu({ state: 'ready', counts, lost: unreachable ?? away, waiting, lastOpened, pinned: pinnedRows, opened: openedLately, newOn, clock }),
    lastOpened: lastOpened?.row ?? null,
    topPin: pinnedRows[0] ?? null,
    live: liveOf(list, answering, computers, paneRow, clock, sessions),
  };
}

const TERMINAL_WAIT = 'Waiting in its terminal';

/** Why the phone can't say that nothing waits. */
const unsureWords = (feed: MachineFeed) => (feed.offlineSince !== undefined || feed.snapshot === undefined
  ? { text: `Can't reach ${feed.name}`, locked: 'A computer is offline' }
  // The reason first: a long name is cut at its end.
  : { text: `Not up to date: ${feed.name}`, locked: 'Not up to date' });

/** The collapsed rail's counts, with All and Working counting Sessions: a tap on either opens that filter of Home's Sessions. */
const sessionCounts = (list: Parameters<typeof railCounts>[0], sessions: readonly SessionRow[]) => ({ ...railCounts(list, [], sessions), all: sessions.length });

/**
 * Home's counts and the longest-working Pane over the computers that answered, and the ones that
 * didn't: the Live Activity leaves an unreachable computer out of its totals and names it instead.
 */
function liveOf(list: ReturnType<typeof buildAllMachinesList>, answering: ReadonlySet<string>, computers: readonly WidgetComputer[], paneRow: (row: PaneRecentRow) => WidgetPaneRow, clock: (at: number) => string, sessions: readonly SessionRow[]): WidgetLive {
  const reached = { waiting: list.waiting.filter(row => answering.has(row.machineKey)), recent: list.recent.filter(row => answering.has(row.machineKey)) };
  const panes = reached.recent.filter((row): row is PaneRecentRow => row.type === 'pane');
  const longest = tilePanes(panes, 'working').reduce<PaneRecentRow | undefined>((oldest, row) => (!oldest || row.pane.activeAt < oldest.pane.activeAt ? row : oldest), undefined);
  return {
    counts: sessionCounts(reached, sessions.filter(row => answering.has(row.machineKey))),
    longest: longest ? paneRow(longest) : null,
    offline: computers.filter(computer => !answering.has(computer.feed.key)).map(({ feed }) => ({ name: feed.name, since: feed.offlineSince === undefined ? '' : clock(feed.offlineSince) })),
  };
}

const NEUTRAL: WidgetColor = { light: '#6b7280', dark: '#6e7681' };

/** The row's glyph: `blocked` reads Needs you and `done` (an unseen finish) reads Ready, as in the app. */
function statusOf(row: PaneRecentRow): WidgetStatus {
  if (row.pane.status === 'blocked') return 'needs';
  if (row.pane.status === 'working') return 'working';
  return row.pane.status === 'done' ? 'ready' : 'idle';
}

type Answerable = Pick<NotifyQuestion, 'ui' | 'choices' | 'questions' | 'lease' | 'agentPrompt'>;

function choiceButton(choice: { label: string }, recommended: boolean): WidgetQuickAnswer {
  return { label: choice.label, value: `choice:${choice.label}`, ...(recommended ? { recommended } : {}) };
}

/**
 * Every answer one tap can give, for the watch app (`options` in widgetSnapshot.ts). A choice the
 * asker marked as recommended comes first; nothing says an unmarked first choice is preferred.
 * A choice that needs the person's words is left out: it is answered on the card.
 */
export function oneTapAnswers(item: Answerable): WidgetQuickAnswer[] {
  // An agent's own prompt (allow this command?) is never one tap: what is being allowed is in
  // the context the watch doesn't get.
  if (item.agentPrompt) return [];
  if (item.ui === 'approve' && !item.lease) {
    return [{ label: 'Approve', value: 'approve', recommended: true }, { label: 'Deny', value: 'deny' }];
  }
  if (item.ui === 'options' && !item.questions) {
    const choices = item.choices ?? [];
    const marked = choices.filter(choice => choice.recommended);
    const preferred = marked.length === 1 ? marked[0] : undefined;
    return [...choices.filter(choice => choice === preferred), ...choices.filter(choice => choice !== preferred)].map(choice => choiceButton(choice, choice === preferred));
  }
  return [];
}

/** The watch's buttons: the one-tap answers. With none, the watch draws Open on iPhone itself. */
function watchOptions(item: Answerable, versioned: (answer: WidgetQuickAnswer) => WidgetQuickAnswer): WidgetQuickAnswer[] {
  return oneTapAnswers(item).map(versioned);
}

/** The two one-tap answers the card offers, or none (`quick` in widgetSnapshot.ts says when). */
export function quickAnswers(item: Answerable): WidgetQuickAnswer[] {
  // An agent's own prompt (allow this command?) is never one tap: the card has one line, and
  // what is being allowed is in the context the watch doesn't get.
  if (item.agentPrompt) return [];
  if (item.ui === 'approve' && !item.lease) {
    return [{ label: 'Deny', value: 'deny' }, { label: 'Approve', value: 'approve', recommended: true }];
  }
  if (item.ui === 'options' && !item.questions && item.choices?.length === 2) {
    const [first, second] = item.choices;
    if (!first || !second) return [];
    // Only a choice the asker marked is filled, and it goes last, on the right. Nothing says the
    // first choice is the one to prefer.
    if (first.recommended && !second.recommended) return [choiceButton(second, false), choiceButton(first, true)];
    if (second.recommended && !first.recommended) return [choiceButton(first, false), choiceButton(second, true)];
    return [choiceButton(first, false), choiceButton(second, false)];
  }
  return [];
}

/** What waits, as the widgets draw it. `reachable`: its computer answered and is not paired read only. */
function question(row: WaitingRow, reachable: boolean): WidgetQuestion {
  if (row.type === 'permission') {
    // A permission request is answered on the Pane's own sheet, so it opens the Pane.
    return terminalQuestion({ id: row.key, from: row.paneName, asked: `Allow ${row.request.toolName}?`, at: row.at, link: paneLink(row.machineKey, row.request.sessionId) });
  }
  const { item } = row;
  // The small text (D-28): the agent's own, else cut down by the rules the desktop uses too. An
  // agent's part is checked on the desktop; the cut here only guards a computer that didn't.
  const small = compactText(item);
  const words = small.words.map(word => cutAtWord(word.text, COMPACT_SHORT_MAX));
  const revision = item.version ?? 1;
  // Each button names the version it was drawn for, so a tap on an older card is refused.
  const versioned = (answer: WidgetQuickAnswer): WidgetQuickAnswer => ({ ...answer, value: versionedValue(revision, answer.value) });
  const quick = quickAnswers(item).map(answer => {
    const at = (item.choices ?? []).findIndex(choice => answer.value === `choice:${choice.label}`);
    const short = at >= 0 ? words[at] : undefined;
    return versioned(short && short !== answer.label ? { ...answer, short } : answer);
  });
  const headline = cutAtWord(small.headline.text, COMPACT_HEADLINE_MAX);
  return {
    id: row.key,
    kind: 'approval',
    from: item.source.session?.name ?? item.source.name,
    // The headline where builds on phones draw the question (S-5): widgets, the hold menu and the
    // Watch show it over the air. The whole title moves beside it.
    question: headline,
    title: item.title,
    at: row.at,
    choices: (item.choices ?? []).map(choice => choice.label).slice(0, 3),
    quick,
    options: watchOptions(item, versioned),
    reply: item.ui === 'ask',
    headline,
    subhead: small.subhead ? cutAtWord(small.subhead.text, COMPACT_SUBHEAD_MAX) : null,
    words,
    open: small.open,
    revision,
    answerable: reachable && quick.length === 2,
    link: `pane://approval/${encodeURIComponent(item.id)}?host=${encodeURIComponent(row.machineKey)}`,
  };
}

/** A Pane waiting at a prompt in its terminal, or a permission request: it opens the Pane, and has no short text of its own. */
function terminalQuestion({ id, from, asked, at, link }: { id: string; from: string; asked: string; at: number; link: string }): WidgetQuestion {
  return { id, kind: 'terminal', from, question: asked, title: asked, at, choices: [], quick: [], options: [], reply: false, headline: asked, subhead: null, words: [], open: null, revision: 1, answerable: false, link };
}

function machineLine(computer: WidgetComputer, { lost, needs, working, now, clock }: { lost: boolean; needs: number; working: number; now: number; clock(at: number): string }): WidgetMachine {
  const { feed } = computer;
  const since = feed.offlineSince;
  // A computer that never answered has nothing to show and no time to say.
  const reachable = since === undefined && feed.snapshot !== undefined;
  let label = 'Idle';
  if (lost) label = 'Can\'t reach';
  else if (since !== undefined) label = `Offline since ${clock(since)}`;
  else if (!reachable) label = 'Offline';
  else if (needs > 0) label = needs === 1 ? '1 needs you' : `${needs} need you`;
  // It answered, but not with everything its line is made from: "Idle" or a count would be a guess.
  else if (missedWaiting(feed)) label = 'Not up to date';
  else if (working > 0) label = `${working} working`;
  return {
    key: feed.key,
    name: feed.name,
    color: computer.color,
    reachable,
    label,
    labelNeeds: reachable && needs > 0,
    strip: computer.history ? stripAt(computer.history, now, since) : null,
    link: `pane://machine/${encodeURIComponent(feed.key)}`,
  };
}

/**
 * A computer's history as the 24 slots ending now. The slots the computer reported keep their
 * letter; slots it has not reported yet (it went quiet, or the read is old) are `o`, as is every
 * slot after `offlineSince`.
 */
export function stripAt(history: StatusHistory, now: number, offlineSince?: number): string {
  const { slotMs, endsAt, slots } = history;
  if (slotMs <= 0 || slots.length === 0) return 'o'.repeat(STATUS_HISTORY_SLOTS);
  const lastIndex = Math.floor(now / slotMs);
  const reportedLast = Math.round(endsAt / slotMs) - 1;
  const cutoff = offlineSince === undefined ? Infinity : Math.floor(offlineSince / slotMs);
  let strip = '';
  for (let index = lastIndex - STATUS_HISTORY_SLOTS + 1; index <= lastIndex; index += 1) {
    const letter = slots[slots.length - 1 - (reportedLast - index)];
    strip += letter !== undefined && index <= cutoff && 'bwdio'.includes(letter) ? letter : 'o';
  }
  return strip;
}

function rowsOn(rows: readonly (RecentRow | WaitingRow)[], key: string): number {
  return rows.filter(row => row.machineKey === key).length;
}

/**
 * A computer's feed without the lists whose read failed this time. Those hold its last answer
 * (allMachinesList.ts), and a question or a working agent from it may be long settled: the widgets
 * leave it out of their counts, lists and lines, and the computer's line says "Not up to date".
 */
function answeredLists(feed: MachineFeed): MachineFeed {
  const missed = feed.snapshot?.missed;
  if (!feed.snapshot || !missed || missed.length === 0) return feed;
  const snapshot = { ...feed.snapshot };
  if (missed.includes('statuses')) delete snapshot.statuses;
  if (missed.includes('permissions')) delete snapshot.permissions;
  if (missed.includes('notify')) delete snapshot.notify;
  return { ...feed, snapshot };
}

function paneLink(machineKey: string, paneId: string): string {
  return `pane://pane/${encodeURIComponent(paneId)}?host=${encodeURIComponent(machineKey)}`;
}
