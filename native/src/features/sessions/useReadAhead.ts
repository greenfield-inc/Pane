import { useIsFocused } from 'expo-router';
import { useEffect, useEffectEvent } from 'react';

import { isReadOnlyProfile } from '@/auth/access';
import { useHostsStore } from '@/auth/hostsStore';
import { queryClient, readChannel, useDaemon } from '@/daemon';
import { withMachineClient } from '@/daemon/machines';

import type { SessionRow } from '../home/homeSessions';
import { useWideLayout } from '../layout/wideLayout';
import { firstRead, readSessionAhead } from './sessionAhead';

/** How many Sessions at the top of the list are read before anyone opens them. */
const ROWS = 5;
/** How long nothing may have opened, and the list stayed as it is, before the next read. */
const QUIET_MS = 1_500;

/** Reads the top Sessions of the list, one at a time and each once a run, while the person does nothing else. */
export function useReadAhead(rows: readonly SessionRow[]): void {
  const { client, profile, connection } = useDaemon();
  const live = connection.status === 'connected';
  const open = useWideLayout(state => state.open);
  const top = rows.filter(row => !row.stale).slice(0, ROWS);
  const readNext = useEffectEvent(async (stopped: () => boolean) => {
    for (const { machineKey, session } of top) {
      if (stopped()) return;
      const host = useHostsStore.getState().profiles.find(candidate => candidate.id === machineKey);
      // A computer that lets this phone only read refuses this call.
      if (!host || isReadOnlyProfile(host) || !firstRead(host.id, session.id)) continue;
      await (host.id === profile.id
        ? readSessionAhead(queryClient, host.id, session.id, (channel, args) => readChannel(client, channel, args))
        : withMachineClient(host, other => readSessionAhead(queryClient, host.id, session.id, (channel, args) => readChannel(other, channel, args)))
      ).catch(() => undefined); // An older Pane, or no answer: opening it reads it as before.
    }
  });
  const keys = top.map(row => row.key).join();
  useEffect(() => {
    if (!live) return undefined;
    let stopped = false;
    const timer = setTimeout(() => void readNext(() => stopped), QUIET_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [live, keys, open]);
}

/** A Session opened for the first time: its details, tabs and messages come in one call, beside the screen's own reads. */
export function useReadOnOpen(sessionId: string, loaded: boolean): void {
  const { client, profile } = useDaemon();
  // On the way to another computer the Session left behind is drawn there for a moment: it isn't read.
  const focused = useIsFocused();
  const readNow = useEffectEvent(() => {
    const first = firstRead(profile.id, sessionId);
    if (!first || loaded || isReadOnlyProfile(profile)) return;
    void readSessionAhead(queryClient, profile.id, sessionId, (channel, args) => readChannel(client, channel, args)).catch(() => undefined);
  });
  useEffect(() => { if (focused) readNow(); }, [sessionId, focused]);
}
