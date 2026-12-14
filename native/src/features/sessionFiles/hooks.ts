import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef } from 'react';

import { SESSION_FILE_PREVIEW_CHANNEL, SESSION_FILES_CHANNEL, type SessionFile, type SessionFilePreview, type SessionFilesResult } from '@shared/types/sessionFiles';

import { useHostsStore } from '@/auth/hostsStore';
import { useDaemon, useDaemonEvent, useDaemonQueryKey, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useMachineQuery } from '@/daemon/machines';
import { useTheme } from '@/theme';

import { channelUnavailable } from '../allMachines/machineSnapshotRead';
import { fileMachine, shownFiles } from './sessionFiles';

const argsOf = (sessionId: string | undefined) => [{ sessionId: sessionId ?? '' }];

/**
 * What Pane recorded for a Session, newest first in each section. `hidden`: there is no Files tab,
 * since the computer is too old to answer or lets this phone only watch.
 */
export function useSessionFiles(sessionId: string | undefined) {
  const readOnly = useReadOnlyHost();
  const list = useInvokeQuery<SessionFilesResult>(SESSION_FILES_CHANNEL, argsOf(sessionId), {
    enabled: sessionId !== undefined && !readOnly,
    retry: (count, error) => !channelUnavailable(error) && count < 1,
  });
  return { ...list, files: shownFiles(list.data?.files ?? []), hidden: sessionId === undefined || readOnly || channelUnavailable(list.error) };
}

/**
 * Reads the list again. The computer can take seconds on a slow disk, so one read runs at a time: a
 * change that comes during it is read after it, never by dropping it.
 */
export function useReadFilesAgain(sessionId: string | undefined): () => Promise<void> {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(SESSION_FILES_CHANNEL, argsOf(sessionId));
  const reading = useRef(false);
  const again = useRef(false);
  return async () => {
    again.current = true;
    if (reading.current) return;
    reading.current = true;
    while (again.current) {
      again.current = false;
      await queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
    }
    reading.current = false;
  };
}

/** Keeps a Session's list current while its screen is open. Use it once per Session screen. */
export function useSessionFilesLive(sessionId: string | undefined): void {
  const read = useReadFilesAgain(sessionId);
  const changed = () => { if (sessionId !== undefined) void read(); };
  useDaemonEvent('notify:shared-changed', changed);
  useDaemonEvent('orchestration-sessions:changed', changed);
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

/** How often a preview the computer had no time for is asked for again, and how many times. */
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
      return answer?.kind === 'none' && answer.busy && query.state.dataUpdateCount < BUSY_TRIES ? BUSY_AGAIN_MS : false;
    },
  });
  return preview.data?.kind === 'image' ? preview.data.dataUrl : undefined;
}
