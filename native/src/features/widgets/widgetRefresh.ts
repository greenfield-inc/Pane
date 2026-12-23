import { STATUS_HISTORY_SLOTS, type StatusHistory } from '@shared/types/statusHistory';

import { keepMachineFiles, machineFileName, type SavedStateFiles } from '@/daemon/machineFiles';
import type { MachinePart, MachineSnapshot } from '@/features/allMachines/allMachinesList';

import { buildWidgetSnapshot, type WidgetComputer } from './buildSnapshot';
import type { WidgetColor, WidgetSnapshot } from './widgetSnapshot';

/** A saved file with any other version is read as missing. */
const VERSION = 1;

/** One computer's last answer, kept on the phone so its rows still draw while it can't be reached. */
interface FeedEntry {
  version: typeof VERSION;
  /** Epoch ms the computer answered. */
  readAt: number;
  snapshot: MachineSnapshot;
  history: StatusHistory | null;
}

/** A saved computer, as the refresh needs it. */
export interface WidgetProfile {
  id: string;
  name: string;
  color: WidgetColor;
  /** Paired read only (see `WidgetComputer.readOnly`). */
  readOnly?: boolean;
}

export interface WidgetRefreshDeps<Profile extends WidgetProfile> {
  profiles: readonly Profile[];
  /** One read of a computer's lists and history; rejects when it can't be reached. `previous` carries its Ready memory. */
  read(profile: Profile, previous: MachineSnapshot | undefined): Promise<{ snapshot: MachineSnapshot; history: StatusHistory | null }>;
  /** One file per computer. */
  files: SavedStateFiles;
  onPhone?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The computer New last created on: the hold menu's New Session creates there. */
  lastNew?: string | null;
  now(): number;
  clock(at: number): string;
  /** Hands the snapshot to the widgets. */
  write(json: string): Promise<void>;
  /** Told when a computer's read fails, before its last answer is used in its place. */
  onReadFailed?(error: unknown): void;
  /** Told when a computer answered without some of its lists (`MachineSnapshot.missed`): its line reads "Not up to date". */
  onPartMissed?(profile: Profile, parts: readonly MachinePart[]): void;
}

/**
 * Reads every saved computer once, keeps each answer in its own file, and writes the widgets one
 * snapshot built from them. A computer that doesn't answer keeps its last answer, drawn as from
 * then; one that answers without its statuses or approvals is drawn as not up to date. Files of computers no longer saved are deleted, so signing out leaves nothing behind.
 */
export async function refreshWidgets<Profile extends WidgetProfile>(deps: WidgetRefreshDeps<Profile>): Promise<WidgetSnapshot> {
  const { profiles, files } = deps;
  keepMachineFiles(files, profiles.map(profile => profile.id));
  const startedAt = deps.now();
  const reads = await Promise.all(profiles.map(async (profile): Promise<{ computer: WidgetComputer; readAt: number | undefined; fresh: boolean }> => {
    const name = machineFileName(profile.id);
    const previous = parseEntry(files.read(name));
    const computer = (entry: FeedEntry | undefined, offlineSince?: number): WidgetComputer => ({
      feed: { key: profile.id, name: profile.name, snapshot: entry?.snapshot, ...(offlineSince === undefined ? {} : { offlineSince }) },
      color: profile.color,
      history: entry?.history ?? null,
      ...(profile.readOnly ? { readOnly: true } : {}),
    });
    try {
      const answer = await deps.read(profile, previous?.snapshot);
      if (answer.snapshot.missed?.length) deps.onPartMissed?.(profile, answer.snapshot.missed);
      const entry: FeedEntry = { version: VERSION, readAt: deps.now(), ...answer };
      files.write(name, JSON.stringify(entry));
      return { computer: computer(entry), readAt: entry.readAt, fresh: true };
    } catch (error) {
      deps.onReadFailed?.(error);
      return { computer: computer(previous, previous?.readAt), readAt: previous?.readAt, fresh: false };
    }
  }));
  // The freshness label counts from the newest answer; with none at all, from this attempt.
  const answered = reads.filter(read => read.fresh).map(read => read.readAt ?? startedAt);
  const kept = reads.flatMap(read => (read.readAt === undefined ? [] : [read.readAt]));
  const updatedAt = Math.max(...(answered.length > 0 ? answered : kept.length > 0 ? kept : [startedAt]));
  const snapshot = buildWidgetSnapshot({ computers: reads.map(read => read.computer), onPhone: deps.onPhone, lastNew: deps.lastNew, updatedAt, now: deps.now(), clock: deps.clock });
  await deps.write(JSON.stringify(snapshot));
  return snapshot;
}

/**
 * Runs `run` one at a time. A call made during a run does not start a second one beside it, but
 * the run that is going may have read what has since changed (a computer signed out, a question
 * that just arrived), so one more run follows it. Every call resolves when nothing is left to run.
 */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await run();
      } while (again);
    })().finally(() => {
      running = null;
    });
    return running;
  };
}

/**
 * A short reason for a log line: the error's code or its class name, never its message, which
 * can carry a computer's address.
 */
export function errorKind(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown';
  const { code, name } = error as { code?: unknown; name?: unknown };
  const kind = typeof code === 'string' && code ? code : typeof name === 'string' && name ? name : 'unknown';
  return kind.slice(0, 60);
}

function parseEntry(text: string | null): FeedEntry | undefined {
  if (!text) return undefined;
  try {
    const saved = JSON.parse(text) as Partial<FeedEntry> | null;
    if (saved?.version !== VERSION || typeof saved.readAt !== 'number' || !saved.snapshot || !Array.isArray(saved.snapshot.projects)) return undefined;
    return { version: VERSION, readAt: saved.readAt, snapshot: saved.snapshot, history: saved.history ?? null };
  } catch {
    return undefined;
  }
}

/** A computer's answer to `mobile:status-history`, or null when it is not one (an older Pane has none). */
export function parseHistory(value: unknown): StatusHistory | null {
  if (typeof value !== 'object' || value === null) return null;
  const { slotMs, endsAt, slots } = value as Partial<StatusHistory>;
  if (typeof slotMs !== 'number' || typeof endsAt !== 'number' || typeof slots !== 'string' || slots.length !== STATUS_HISTORY_SLOTS) return null;
  return { slotMs, endsAt, slots };
}

/** A time of day for "Offline since 9:40", in the phone's own format. */
export const widgetClock = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
