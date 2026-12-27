import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import type { RemoteDaemonClient, RemoteDaemonConnectionState } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useOfflineDismissed } from '@/features/home/offlineDismissed';
import { separateChange } from '@/auth/separate';
import { useHostsStore } from '@/auth/hostsStore';
import { requestSharedCredentialSync } from '@/features/hosts/SharedCredentialSync';
import { AFTER_RETURN_MS, requestPushRegistration } from '@/features/notifications/usePushSetup';
import { connectionMark, markNextFrame, startJourney } from '@/features/perf/perfMarks';

import { createDaemonClient, streamingFetch } from './createClient';
import { startDirectRoute } from './direct/directRoute';
import { readListsAgain } from './restoreLists';

interface DaemonContextValue {
  client: RemoteDaemonClient;
  profile: RemotePaneConnectionProfile;
  connection: RemoteDaemonConnectionState;
  /** Epoch ms the live connection opened, and Infinity while it isn't open: a list answered before then may have missed events. */
  listsSince: number;
}

const DaemonContext = createContext<DaemonContextValue | null>(null);

/** The first provider is the launch; every later one is a machine switch. */
let providersMounted = 0;


/**
 * Owns the connection to the active host. Render it with `key={profile.id}` so
 * switching hosts tears down the old client and its event stream.
 */
export function DaemonProvider({ profile, children }: { profile: RemotePaneConnectionProfile; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [binding, setBinding] = useState(() => {
    providersMounted += 1;
    if (providersMounted > 1) {
      startJourney('switch');
      markNextFrame(['switch']);
    }
    return { profile, client: createDaemonClient(profile) };
  });
  // Updating a saved host's password must replace its authenticated connection too.
  if (binding.profile.baseUrl !== profile.baseUrl || binding.profile.token !== profile.token) {
    setBinding({ profile, client: createDaemonClient(profile) });
  }
  const { client } = binding;
  const [connection, setConnection] = useState<RemoteDaemonConnectionState>(() => client.getState());
  const [listsSince, setListsSince] = useState(Infinity);

  useEffect(() => {
    // When the connection last stopped being live: lists answered before then may have missed events.
    let since = Date.now();
    const unsubscribeRestore = client.onRestore(async () => {
      setListsSince(Date.now());
      // Nothing here holds up the connection: screens show what they have and update as the answers land.
      void readListsAgain(queryClient, profile.id, since).then(() => connectionMark('restored=workspace-lists', { repeat: true }));
      // A switch changed while this computer was away reaches it, after the screen's own reads.
      requestPushRegistration(AFTER_RETURN_MS);
    }, 'workspace lists');
    let lastStatus = client.getState().status;
    const unsubscribeStatus = client.onStatus(state => {
      connectionMark(`status=${state.status}`, { changes: true });
      // A trip to the background suspends the connection, and a drop with the app open (the host
      // slept or restarted, the network changed) reconnects it: either way the stream missed events.
      if (lastStatus === 'connected' && state.status !== 'connected') since = Date.now();
      // Open from 'restoring' on; it can also be lost again before it settles.
      if (state.status !== 'restoring' && state.status !== 'connected') setListsSince(Infinity);
      if (state.status === 'connected' && lastStatus !== 'connected') useOfflineDismissed.getState().reached(profile.id);
      lastStatus = state.status;
      setConnection(state);
    });
    const connect = () => client.connect().catch(() => undefined);
    void connect();
    // Only a real trip to the background suspends. Control Center, Notification
    // Center and Face ID pass through 'inactive' and leave the connection live.
    const appState = AppState.addEventListener('change', status => {
      if (status === 'background') client.suspend();
      else if (status === 'active') {
        if (client.getState().status === 'local') void connect();
        else client.resume();
      }
    });
    return () => {
      appState.remove();
      unsubscribeStatus();
      unsubscribeRestore();
      client.disconnect();
    };
  }, [client, profile.id, queryClient]);

  // A relay computer's direct connection lives as long as its client.
  useEffect(() => startDirectRoute(binding.profile, client, streamingFetch), [binding.profile, client]);

  // Any client saved settings on the host (shortcuts, voice keys): refetch them once, and share any new key.
  useEffect(() => client.onEvent(event => {
    if (event.type !== 'daemon-event' || event.payload.channel !== 'remote:settings-changed') return;
    void queryClient.invalidateQueries({ queryKey: [profile.id, 'remote:pwa-affordances'] }, { cancelRefetch: false });
    requestSharedCredentialSync();
  }), [client, profile.id, queryClient]);

  // The computer says on every connect whether it is kept separate; the saved profile follows it.
  useEffect(() => client.onEvent(event => {
    if (event.type !== 'ready') return;
    const saved = useHostsStore.getState().profiles.find(candidate => candidate.id === profile.id);
    const next = saved ? separateChange(saved, event.computer) : undefined;
    if (next !== undefined) void useHostsStore.getState().setSeparate(profile.id, next);
  }), [client, profile.id]);

  return <DaemonContext value={{ client, profile, connection, listsSince }}>{children}</DaemonContext>;
}

export function useDaemon(): DaemonContextValue {
  const value = use(DaemonContext);
  if (!value) throw new Error('useDaemon must be used inside <DaemonProvider>');
  return value;
}
