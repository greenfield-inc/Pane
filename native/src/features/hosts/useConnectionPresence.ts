import { useEffect, useEffectEvent, useState } from 'react';
import { AppState } from 'react-native';

import { CONNECTION_GRACE_MS, connectionNotice, connectionPresence, isRelayProfile, relayAsleepSince } from '@shared/remoteClient';

import { useDaemon } from '@/daemon';
import { relayStatusFetch } from '@/daemon/direct/checkedAddress';

/** How often the relay is asked whether an unreachable computer is asleep. */
const ASLEEP_POLL_MS = 10_000;

/** A return from the background reconnects within a few seconds when the network is fine, so it says so sooner. */
const WAKE_GRACE_MS = 5_000;

/** The drop each connection's grace window has already passed for, by when the computer was last seen. */
const waitedOut = new WeakMap<object, string | null>();

/**
 * The active machine's presence and the bar to show under the header. The
 * grace window counts only time the person could see: it starts when the
 * connection drops, pauses in the background, and starts over, shorter, on the way back.
 * A screen opened after another has waited a drop out knows at once.
 */
export function useConnectionPresence() {
  const { client, profile, connection } = useDaemon();
  const connected = connection.status === 'connected';
  // Each drop and each return from the background opens a new window.
  const [graceWindow, setGraceWindow] = useState({ id: 0, ms: CONNECTION_GRACE_MS });
  const [elapsedWindow, setElapsedWindow] = useState(() => (!connected && waitedOut.has(client) && waitedOut.get(client) === connection.lastSeenAt ? 0 : -1));
  const [wasConnected, setWasConnected] = useState(connected);
  if (wasConnected !== connected) {
    setWasConnected(connected);
    setGraceWindow(current => ({ id: current.id + 1, ms: CONNECTION_GRACE_MS }));
  }
  const [foreground, setForeground] = useState(() => AppState.currentState !== 'background');

  useEffect(() => {
    // Control Center and Face ID pass through 'inactive' only; they keep the window.
    let backgrounded = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') {
        backgrounded = true;
        setForeground(false);
      } else if (state === 'active' && backgrounded) {
        backgrounded = false;
        waitedOut.delete(client);
        setForeground(true);
        setGraceWindow(current => ({ id: current.id + 1, ms: WAKE_GRACE_MS }));
      }
    });
    return () => subscription.remove();
  }, [client]);

  const { lastSeenAt } = connection;
  const over = useEffectEvent(() => {
    waitedOut.set(client, lastSeenAt);
    setElapsedWindow(graceWindow.id);
  });
  useEffect(() => {
    if (connected || !foreground) return;
    const timer = setTimeout(over, graceWindow.ms);
    return () => clearTimeout(timer);
  }, [connected, foreground, graceWindow]);

  // The shared rule only compares the time down with the grace window.
  const downForMs = elapsedWindow === graceWindow.id ? CONNECTION_GRACE_MS : 0;
  const relay = isRelayProfile(profile) ? profile : null;
  const [asleepSince, setAsleepSince] = useState<string | null>(null);
  const askRelay = relay !== null && !connected && foreground && downForMs > 0 && connection.status !== 'error';
  useEffect(() => {
    if (!askRelay || !relay) return;
    let cancelled = false;
    let inFlight = false;
    const controller = new AbortController();
    const ask = () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      void relayAsleepSince(relayStatusFetch, relay, controller.signal)
        .then(since => { if (!cancelled) setAsleepSince(since); })
        .finally(() => { inFlight = false; });
    };
    ask();
    const timer = setInterval(ask, ASLEEP_POLL_MS);
    return () => { cancelled = true; controller.abort(); clearInterval(timer); };
  }, [askRelay, relay]);
  const notice = connectionNotice(connection, downForMs, profile.label, relay ? { asleepSince: askRelay && asleepSince ? formatTime(asleepSince) : null } : undefined);
  const presence = connectionPresence(connection.status, downForMs);
  return {
    presence,
    /**
     * The screen stays at full strength and takes input while the connection comes back; it
     * dims once the grace window passes. Actions wait for the connection (`whenConnected`).
     */
    live: presence === 'connected' || presence === 'reconnecting',
    notice: notice && connection.updateIntent ? { ...notice, message: `Updating Pane on ${profile.label} · ${connection.updateIntent.id}` } : notice,
    retry: () => client.retryNow(),
  };
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
