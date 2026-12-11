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
/** Screens remembered for one terminal; a departed one past this is forgotten first. */
const MAX_SCREENS = 8;

/**
 * Which screen sets each terminal's size: the one the person last used, among the screens still
 * showing the terminal. When none shows it, this computer's own last screen, so a phone that leaves
 * never strands a terminal at its size. Held in memory; callers apply the answer.
 *
 * A screen is named by its viewer id. A remote client too old to name its viewer in a resize is
 * named by its connection instead (`remote:<client>:<runtime>`), which its viewers' ids start with.
 */
export class TerminalSizeOwners {
  private readonly screensByPanel = new Map<string, Map<string, Screen>>();
  private uses = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** A screen says what size it would like, and with `claim` that the person just used the terminal there. */
  report(panelId: string, id: string, { grid, claim, label }: { grid: TerminalGrid; claim: boolean; label: string }): void {
    let screens = this.screensByPanel.get(panelId);
    if (!screens) this.screensByPanel.set(panelId, screens = new Map());
    const usedAt = claim ? ++this.uses : screens.get(id)?.usedAt ?? 0;
    screens.set(id, { grid, label, usedAt, seenAt: this.now(), showing: true });
    if (screens.size <= MAX_SCREENS) return;
    const departed = [...screens].filter(([, screen]) => !screen.showing).sort(([, a], [, b]) => a.usedAt - b.usedAt)[0];
    if (departed) screens.delete(departed[0]);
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
    for (const [id, screen] of this.screensByPanel.get(panelId) ?? []) {
      if (belongsTo(viewerId, id) && !others.some(other => belongsTo(other, id))) screen.showing = false;
    }
  }

  /** A client's connection ended. Returns the terminals it was showing. */
  goneByPrefix(prefix: string): string[] {
    return this.hideWhere(id => belongsTo(id, prefix));
  }

  /** Stops counting remote screens that went silent without leaving. Returns the terminals they were showing. */
  expire(): string[] {
    const now = this.now();
    return this.hideWhere((id, screen) => {
      if (!id.startsWith('remote:')) return false;
      return now - screen.seenAt > (id.includes(':viewer:') ? SILENT_AFTER_MS : OLDER_CLIENT_SILENT_AFTER_MS);
    });
  }

  forget(panelId: string): void {
    this.screensByPanel.delete(panelId);
  }

  owner(panelId: string): SizeOwner | null {
    const screens = [...this.screensByPanel.get(panelId) ?? []];
    const showing = screens.filter(([, screen]) => screen.showing);
    const candidates = showing.length > 0 ? showing : screens.filter(([id]) => id.startsWith('local:'));
    if (candidates.length === 0) return null;
    const [id, { grid, label }] = candidates.reduce((last, next) => (next[1].usedAt > last[1].usedAt ? next : last));
    return { id, grid, label };
  }

  private hideWhere(matches: (id: string, screen: Screen) => boolean): string[] {
    const changed: string[] = [];
    for (const [panelId, screens] of this.screensByPanel) {
      for (const [id, screen] of screens) {
        if (!screen.showing || !matches(id, screen)) continue;
        screen.showing = false;
        if (!changed.includes(panelId)) changed.push(panelId);
      }
    }
    return changed;
  }
}

function belongsTo(viewerId: string, prefix: string): boolean {
  return viewerId === prefix || viewerId.startsWith(`${prefix}:`);
}
