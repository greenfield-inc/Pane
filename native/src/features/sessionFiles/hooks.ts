import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent } from 'react';

import { SESSION_FILE_PREVIEW_CHANNEL, SESSION_FILES_CHANNEL, type SessionFile, type SessionFilePreview, type SessionFilesResult } from '@shared/types/sessionFiles';
import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

import { useHostsStore } from '@/auth/hostsStore';
import { invokeChannel, useDaemon, useDaemonEvent, useDaemonQueryKey, useReadOnlyHost, useScreenReads } from '@/daemon';
import { useMachineQuery } from '@/daemon/machines';
import { useTheme } from '@/theme';

import { channelUnavailable } from '../allMachines/machineSnapshotRead';
import { fileMachine, shownFiles } from './sessionFiles';

/** As every other list. */
const LIST_FRESH_MS = 30_000;

const argsOf = (sessionId: string | undefined) => [{ sessionId: sessionId ?? '' }];

/**
 * What Pane recorded for a Session, newest first in each section. `hidden`: there is no Files tab, since this
 * phone has no list yet, or the computer is too old for one or lets this phone only watch.
 */
export function useSessionFiles(sessionId: string | undefined) {
  const readOnly = useReadOnlyHost();
  const { client } = useDaemon();
  const queryKey = useDaemonQueryKey(SESSION_FILES_CHANNEL, argsOf(sessionId));
  const screen = useScreenReads(queryKey);
  const list = useQuery<SessionFilesResult | null>({
    ...screen,
    queryKey,
    enabled: sessionId !== undefined && !readOnly,
    // "No such channel" is kept as an answer, null: a failure is forgotten each time the list is asked for
    // again. It stands until the next connection, when every list is read once more.
    staleTime: query => (query.state.data === null ? Infinity : LIST_FRESH_MS),
    queryFn: () => invokeChannel<SessionFilesResult>(client, SESSION_FILES_CHANNEL, argsOf(sessionId)).catch((error: Error) => {
      if (channelUnavailable(error)) return null;
      throw error;
    }),
  });
  return { ...list, files: shownFiles(list.data?.files ?? []), hidden: sessionId === undefined || readOnly || !list.data };
}

/** The lists being read now, by query key: one read of each at a time, whichever screens ask. */
const reading = new Map<string, { again: boolean; done: Promise<void> }>();

/**
 * Reads the list again. The computer can take seconds on a slow disk, so one read runs at a time: a
 * change that comes during it is read after it, never by dropping it.
 */
export function useReadFilesAgain(sessionId: string | undefined): () => Promise<void> {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(SESSION_FILES_CHANNEL, argsOf(sessionId));
  return () => {
    // The computer has no such list (`useSessionFiles`).
    if (queryClient.getQueryData(queryKey) === null) return Promise.resolve();
    const key = JSON.stringify(queryKey);
    const running = reading.get(key);
    if (running) {
      running.again = true;
      return running.done;
    }
    const read = { again: true, done: Promise.resolve() };
    reading.set(key, read);
    read.done = (async () => {
      while (read.again) {
        read.again = false;
        await queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
      }
      reading.delete(key);
    })();
    return read.done;
  };
}

/** Changes to a Session that leave its files as they are. */
const NO_NEW_FILES = new Set(['viewed', 'selected', 'reordered']);

/**
 * Keeps a Session's list current while its screen is open. Use it once per Session screen. A change to another
 * Session counts: this one's files include those of to-dos it asked for, which have Sessions of their own.
 */
export function useSessionFilesLive(sessionId: string | undefined): void {
  const read = useReadFilesAgain(sessionId);
  const changed = () => { if (sessionId !== undefined) void read(); };
  useDaemonEvent('notify:shared-changed', changed);
  useDaemonEvent('orchestration-sessions:changed', event => {
    const kind = decodeOptionalBoundary(event.args[0], boundary.object({ kind: boundary.string }))?.kind;
    if (kind === undefined || !NO_NEW_FILES.has(kind)) changed();
  });
}

/** Asks for the pictures again, for pages rewritten in place: those on screen now, the rest as they come into view. */
export function useReadPicturesAgain(): () => void {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({ predicate: query => query.queryKey[1] === SESSION_FILE_PREVIEW_CHANNEL });
}

/** Reads the list as the tab opens, however fresh the last answer is. */
export function useReadOnOpen(sessionId: string): void {
  const read = useReadFilesAgain(sessionId);
  const open = useEffectEvent(() => void read());
  useEffect(() => { open(); }, [sessionId]);
}

/** The saved computer that holds a file, or null when this phone doesn't know it. */
export function useFileMachine(file: Pick<SessionFile, 'machine' | 'elsewhere'>) {
  const { profile } = useDaemon();
  const saved = useHostsStore(state => state.profiles);
  return fileMachine(file, profile, saved);
}

/** How often a preview the computer had no time for is asked for again, and how many times, answered or not. */
const BUSY_AGAIN_MS = 10_000;
const BUSY_TRIES = 6;

/** A file's small picture from the computer it is on, or undefined: draw its icon. */
export function useFilePreview(file: SessionFile): string | undefined {
  const { scheme } = useTheme();
  const machine = useFileMachine(file);
  const preview = useMachineQuery<SessionFilePreview>(machine, SESSION_FILE_PREVIEW_CHANNEL, [file.path, { ...(file.approval ? { approval: file.approval } : {}), dark: scheme === 'dark' }], {
    enabled: file.path !== undefined,
    retry: false,
    staleTime: 5 * 60_000,
    refetchInterval: query => {
      const answer = query.state.data;
      return answer?.kind === 'none' && answer.busy && query.state.dataUpdateCount + query.state.errorUpdateCount < BUSY_TRIES ? BUSY_AGAIN_MS : false;
    },
  });
  return preview.data?.kind === 'image' ? preview.data.dataUrl : undefined;
}
