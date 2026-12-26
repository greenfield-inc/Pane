import Constants from 'expo-constants';
import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';

import {
  createFetchEventStreamTransport,
  getOrCreateRuntimeId,
  RemoteDaemonClient,
} from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { secureStore } from '@/auth/secureStore';
import { demoConnection, isDemoProfile } from '@/features/demo/demoHost';
import { perfFetch } from '@/features/perf/perfFetch';
import { PERF_BUILD } from '@/features/perf/perfMarks';

import { routedFetch } from './direct/directRoute';
import { sameNetworkFetch } from './direct/sameNetwork';

// expo/fetch streams response bodies, which the /events stream needs.
export const streamingFetch = expoFetch;

export const CLIENT_LABEL = Platform.OS === 'ios' ? 'Pane for iOS' : 'Pane for Android';

/**
 * The phone's own name, so desktops say "Answered on Parsa's iPhone". iOS 16+ reports only
 * "iPhone" without Apple's user-assigned-device-name entitlement; Android reports the name set
 * in Settings.
 */
export const DEVICE_LABEL = Constants.deviceName?.trim() || undefined;

export function getRuntimeId(): Promise<string> {
  return getOrCreateRuntimeId(
    { getItem: secureStore.getItem, setItem: secureStore.setItem },
    createInstallId,
  );
}

/** This app says which terminal it shows before it reads that terminal's screen, so the computer need not send the others' output. */
const EVENT_HEADERS = { 'X-Pane-Terminal-Output': 'shown' };

export function createDaemonClient(profile: RemotePaneConnectionProfile): RemoteDaemonClient {
  // A relay computer's requests take its same-network address when one answers, else its direct
  // connection while that path is picked, else the relay.
  const routed = sameNetworkFetch(profile, routedFetch(profile, streamingFetch));
  const fetch = PERF_BUILD ? perfFetch(routed, profile.id) : routed;
  return new RemoteDaemonClient({
    profile,
    // The demo's sample computers answer in the app, whichever screen builds the client.
    ...(isDemoProfile(profile)
      ? demoConnection()
      : { transport: createFetchEventStreamTransport(fetch, EVENT_HEADERS), fetch }),
    runtimeId: getRuntimeId,
    clientLabel: CLIENT_LABEL,
    deviceLabel: DEVICE_LABEL,
  });
}

/** Random per-install ID. It identifies this install to the host and is not a secret. */
function createInstallId(): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `pane-native-${hex}`;
}
