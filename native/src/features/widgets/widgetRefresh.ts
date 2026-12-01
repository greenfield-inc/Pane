import type { StatusHistory } from '@shared/types/statusHistory';

import { keepMachineFiles, machineFileName, type SavedStateFiles } from '@/daemon/savedState';
import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';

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
}

export interface WidgetRefreshDeps<Profile extends WidgetProfile> {
  profiles: readonly Profile[];
  /** One read of a computer's lists and history; rejects when it can't be reached. `previous` carries its Ready memory. */
  read(profile: Profile, previous: MachineSnapshot | undefined): Promise<{ snapshot: MachineSnapshot; history: StatusHistory | null }>;
  /** One file per computer. */
  files: SavedStateFiles;
  onPhone?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  now(): number;
  clock(at: number): string;
  /** Hands the snapshot to the widgets. */
  write(json: string): Promise<void>;
}

/**
 * Reads every saved computer once, keeps each answer in its own file, and writes the widgets one
 * snapshot built from them. A computer that doesn't answer keeps its last answer, drawn as from
 * then. Files of computers no longer saved are deleted, so signing out leaves nothing behind.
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
    });
    try {
      const answer = await deps.read(profile, previous?.snapshot);
      const entry: FeedEntry = { version: VERSION, readAt: deps.now(), ...answer };
      files.write(name, JSON.stringify(entry));
      return { computer: computer(entry), readAt: entry.readAt, fresh: true };
    } catch {
      return { computer: computer(previous, previous?.readAt), readAt: previous?.readAt, fresh: false };
    }
  }));
  // The freshness label counts from the newest answer; with none at all, from this attempt.
  const answered = reads.filter(read => read.fresh).map(read => read.readAt ?? startedAt);
  const kept = reads.flatMap(read => (read.readAt === undefined ? [] : [read.readAt]));
  const updatedAt = Math.max(...(answered.length > 0 ? answered : kept.length > 0 ? kept : [startedAt]));
  const snapshot = buildWidgetSnapshot({ computers: reads.map(read => read.computer), onPhone: deps.onPhone, updatedAt, now: deps.now(), clock: deps.clock });
  await deps.write(JSON.stringify(snapshot));
  return snapshot;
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
