import type { WidgetMenuItem, WidgetPaneRow, WidgetQuestion, WidgetSnapshot } from './widgetSnapshot';

/** A menu shows four items. */
const ITEMS = 4;
/** About what an Android launcher shows of a shortcut's label before it cuts it. */
const ANDROID_LABEL = 25;

/** A Pane with the time it was opened. */
export interface OpenedPane {
  row: WidgetPaneRow;
  at: number;
}

export interface HoldMenuInput {
  state: WidgetSnapshot['state'];
  counts: WidgetSnapshot['counts'];
  /** A computer that can't be reached, so what needs you isn't known: the first item says so in place of counts. */
  lost: { name: string; since: string } | null;
  /** What waits, oldest first (the order Needs you lists it): the first is the most urgent. */
  waiting: readonly WidgetQuestion[];
  /** The Pane this phone opened last. */
  lastOpened: OpenedPane | null;
  /** Pinned Panes, the top pin first. */
  pinned: readonly WidgetPaneRow[];
  /** Panes opened lately on any device, newest first: what fills a slot when pins run out. */
  opened: readonly OpenedPane[];
  /** Where New Session creates: the computer New was last used on, or null when none can take a new Session. */
  newOn: { key: string; name: string } | null;
  clock(at: number): string;
}

/**
 * The hold menu (D-17, Option 3): the counts, the most urgent approval, the Pane last opened and
 * the top pin. A slot with nothing to show takes the next pin, then the next Pane opened lately,
 * then New Session, which comes last and only when a slot is free. No Pane appears twice, and the
 * menu is never empty.
 */
export function buildHoldMenu(input: HoldMenuInput): WidgetMenuItem[] {
  const { state, clock } = input;
  if (state === 'unpaired') return [{ id: 'pane://home', icon: 'pair', status: null, title: 'Pair a computer', subtitle: null, label: 'Pair a computer', link: 'pane://home' }];
  const create = newSession(input.newOn);
  if (state === 'loading') return [create ?? needsYou()];

  const items: WidgetMenuItem[] = [countsItem(input)];
  const used = new Set<string>();
  const add = (item: WidgetMenuItem | null) => {
    if (!item || items.length >= ITEMS || used.has(item.link)) return;
    used.add(item.link);
    items.push(item);
  };
  const urgent = input.waiting[0];
  add(urgent ? waitingItem(urgent, clock) : null);
  add(input.lastOpened ? paneItem(input.lastOpened.row, `Last opened ${clock(input.lastOpened.at)}`, 'pane') : null);
  // The pin slot: the top pin, or the next one when the top pin is already listed.
  add(input.pinned.map(pinItem).find(item => !used.has(item.link)) ?? null);
  for (const row of input.pinned) add(pinItem(row));
  for (const { row, at } of input.opened) add(paneItem(row, `Last opened ${clock(at)}`, 'pane'));
  add(create);
  return items;
}

function countsItem({ counts, lost }: HoldMenuInput): WidgetMenuItem {
  const link = 'pane://home?tile=needs';
  const totals = `${counts.working ?? 0} working · ${counts.pinned ?? 0} pinned · ${counts.all ?? 0} all`;
  if (lost || counts.needs === null) {
    const title = lost ? `${lost.name} is offline` : 'Needs you: not up to date';
    // Only what needs you may be unknown: the other counts then still show.
    const subtitle = counts.needs === null && counts.working !== null ? totals : lost?.since ? `Last heard ${lost.since}` : null;
    return { id: link, icon: 'offline', status: null, title, subtitle, label: androidLabel(title), link };
  }
  const title = counts.needs === 0 ? 'Nothing needs you' : `${counts.needs} need${counts.needs === 1 ? 's' : ''} you`;
  const subtitle = totals;
  return { id: link, icon: 'counts', status: counts.needs > 0 ? 'needs' : null, title, subtitle, label: `${title} · ${counts.working ?? 0} working`, link };
}

function waitingItem(question: WidgetQuestion, clock: (at: number) => string): WidgetMenuItem {
  if (question.kind === 'approval') {
    return { id: question.link, icon: 'approval', status: 'needs', title: question.question, subtitle: `${question.from} · ${clock(question.at)}`, label: androidLabel(question.question), link: question.link };
  }
  // A Pane waiting at a prompt in its terminal: the Pane is the item.
  return { id: question.link, icon: 'terminal', status: 'needs', title: question.from, subtitle: `${question.question} · ${clock(question.at)}`, label: androidLabel(question.from), link: question.link };
}

function paneItem(row: WidgetPaneRow, subtitle: string, icon: 'pane' | 'pin'): WidgetMenuItem {
  return { id: row.link, icon, status: row.status, title: row.name, subtitle, label: androidLabel(row.name), link: row.link };
}

function pinItem(row: WidgetPaneRow): WidgetMenuItem {
  return paneItem(row, row.machineName ? `Pinned · ${row.machineName}` : 'Pinned', 'pin');
}

function newSession(on: HoldMenuInput['newOn']): WidgetMenuItem | null {
  if (!on) return null;
  const link = `pane://new?host=${encodeURIComponent(on.key)}`;
  return { id: link, icon: 'new', status: null, title: 'New Session', subtitle: `On ${on.name}`, label: androidLabel(`New Session on ${on.name}`), link };
}

/** Paired with no list read yet and no computer to create on: still one way in. */
function needsYou(): WidgetMenuItem {
  const link = 'pane://home?tile=needs';
  return { id: link, icon: 'counts', status: null, title: 'Needs you', subtitle: null, label: 'Needs you', link };
}

/** Text cut at a word to about 25 characters, with an ellipsis when cut. */
export function androidLabel(text: string, max = ANDROID_LABEL): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max - 1);
  const space = head.lastIndexOf(' ');
  // A first word longer than the label is cut where it must be.
  return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,.;:\u00b7-]+$/u, '')}…`;
}
