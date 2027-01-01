import { SCREEN_ANNOUNCE_MS } from '../../../shared/types/terminalSize';

interface TerminalGrid { cols: number; rows: number }

interface Screen {
  grid: TerminalGrid;
  label: string;
  /** Orders screens by when the person last used the terminal there; 0 before they have. */
  usedAt: number;
  /** When the screen last reported or announced itself, in ms. */
  seenAt: number;
  showing: boolean;
}

interface SizeOwner { id: string; grid: TerminalGrid; label: string }

/** Two announcements missed, with room for a slow one. */
const SILENT_AFTER_MS = 2 * SCREEN_ANNOUNCE_MS + 5_000;
/** Clients from before `terminal:size` announce a terminal once a minute. */
const OLDER_CLIENT_SILENT_AFTER_MS = 150_000;
/** Screens remembered for one terminal: past this, the least recently used goes, never the newest or this computer's last. */
const MAX_SCREENS = 8;

/**
 * Which screen sets each terminal's size: the one the person last used, among the screens still
 * showing the terminal. When none shows it, this computer's own last screen, so a phone that leaves
 * never strands a terminal at its size. Held in memory; callers apply the answer.
 *
 * A screen is named by its viewer id. A remote client too old to name its viewer in a resize is
 * named by its connection instead (`remote:<client>:<runtime>`), which its viewers' ids start with.
 *
 * A remote screen is forgotten as soon as it leaves, disconnects or goes silent: one that comes back
 * starts over, so its old use never outranks this computer's since (which sends no claim while it
 * already owns the size), and nothing a departed device sent stays in memory.
 */
export class TerminalSizeOwners {
  private readonly screensByPanel = new Map<string, Map<string, Screen>>();
  /** The terminals that hold a remote screen: the only ones `expire` needs to look at. */
  private readonly remotePanels = new Set<string>();
  private uses = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** A screen says what size it would like, and with `claim` that the person just used the terminal there. */
  report(panelId: string, id: string, { grid, claim, label }: { grid: TerminalGrid; claim: boolean; label: string }): void {
    let screens = this.screensByPanel.get(panelId);
    if (!screens) this.screensByPanel.set(panelId, screens = new Map());
    const usedAt = claim ? ++this.uses : screens.get(id)?.usedAt ?? 0;
    screens.delete(id);
    screens.set(id, { grid, label, usedAt, seenAt: this.now(), showing: true });
    if (isRemote(id)) this.remotePanels.add(panelId);
    while (screens.size > MAX_SCREENS) {
      const local = [...screens].filter(([key]) => !isRemote(key));
      const keep = new Set([id, local.reduce<[string, Screen] | null>((last, next) => (!last || next[1].usedAt > last[1].usedAt ? next : last), null)?.[0]]);
      const [oldest] = [...screens].filter(([key]) => !keep.has(key)).sort(([, a], [, b]) => Number(a.showing) - Number(b.showing) || a.usedAt - b.usedAt)[0] ?? [];
      if (oldest === undefined) break;
      this.drop(panelId, screens, oldest);
    }
  }

  /** A viewer announced that it shows the terminal. */
  seen(panelId: string, viewerId: string): void {
    for (const [id, screen] of this.screensByPanel.get(panelId) ?? []) {
      if (!belongsTo(viewerId, id)) continue;
      screen.seenAt = this.now();
      screen.showing = true;
    }
  }

  /** A viewer stopped showing the terminal; `remaining` are the viewers that still do. */
  gone(panelId: string, viewerId: string, remaining: Iterable<string>): void {
    const others = [...remaining];
    const screens = this.screensByPanel.get(panelId);
    for (const [id] of screens ?? []) {
      if (belongsTo(viewerId, id) && !others.some(other => belongsTo(other, id))) this.hide(panelId, screens!, id);
    }
  }

  /** A client's connection ended. Returns the terminals it was showing. */
  goneByPrefix(prefix: string): string[] {
    return this.hideWhere([...this.remotePanels], id => belongsTo(id, prefix));
  }

  /** Stops counting remote screens that went silent without leaving. Returns the terminals they were showing. */
  expire(): string[] {
    const now = this.now();
    return this.hideWhere([...this.remotePanels], (id, screen) => (
      isRemote(id) && now - screen.seenAt > (id.includes(':viewer:') ? SILENT_AFTER_MS : OLDER_CLIENT_SILENT_AFTER_MS)
    ));
  }

  /** Whether any remote screen is remembered, so silent ones must be looked for. */
  hasRemoteScreens(): boolean {
    return this.remotePanels.size > 0;
  }

  screenCount(panelId: string): number {
    return this.screensByPanel.get(panelId)?.size ?? 0;
  }

  forget(panelId: string): void {
    this.screensByPanel.delete(panelId);
    this.remotePanels.delete(panelId);
  }

  owner(panelId: string): SizeOwner | null {
    const screens = [...this.screensByPanel.get(panelId) ?? []];
    const showing = screens.filter(([, screen]) => screen.showing);
    const candidates = showing.length > 0 ? showing : screens.filter(([id]) => id.startsWith('local:'));
    if (candidates.length === 0) return null;
    const [id, { grid, label }] = candidates.reduce((last, next) => (next[1].usedAt > last[1].usedAt ? next : last));
    return { id, grid, label };
  }

  private hideWhere(panelIds: string[], matches: (id: string, screen: Screen) => boolean): string[] {
    const changed: string[] = [];
    for (const panelId of panelIds) {
      const screens = this.screensByPanel.get(panelId);
      for (const [id, screen] of screens ?? []) {
        if (!screen.showing || !matches(id, screen)) continue;
        this.hide(panelId, screens!, id);
        if (!changed.includes(panelId)) changed.push(panelId);
      }
    }
    return changed;
  }

  /** This computer's screen is kept, for when no screen shows the terminal; a remote one is forgotten. */
  private hide(panelId: string, screens: Map<string, Screen>, id: string): void {
    if (isRemote(id)) this.drop(panelId, screens, id);
    else screens.get(id)!.showing = false;
  }

  private drop(panelId: string, screens: Map<string, Screen>, id: string): void {
    screens.delete(id);
    if (![...screens.keys()].some(isRemote)) this.remotePanels.delete(panelId);
    if (screens.size === 0) this.screensByPanel.delete(panelId);
  }
}

function isRemote(id: string): boolean {
  return id.startsWith('remote:');
}

function belongsTo(viewerId: string, prefix: string): boolean {
  return viewerId === prefix || viewerId.startsWith(`${prefix}:`);
}
