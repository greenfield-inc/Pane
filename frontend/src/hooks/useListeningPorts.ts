import { useCallback, useEffect, useRef, useState } from 'react';
import { PORTS_QUIET_INTERVAL_MS, type ListeningPortsSnapshot } from '../../../shared/types/listeningPorts';
import { useNewPortsAsked } from './useNewPortsAsked';

const windowHasFocus = () => document.hasFocus();

/**
 * The host's listening ports, kept current by the host's `ports:changed` event. Null until the first read.
 * While its terminals are quiet the host reads ports only when asked: `refresh` asks now, and `onScreen`
 * asks when it turns on, when the window becomes visible, and once a minute while it is visible, so a
 * shown list finds ports opened outside Pane. Only `listed` (the Ports list itself is on screen) also has
 * the host find out which of those are web pages: a program that waits for one connection, such as a
 * sign-in, would take that as its answer. For the same reason a list that stays on screen has new ones
 * checked only while this window has focus, and when it gets focus back: someone who left it may be
 * signing in to that program.
 */
export function useListeningPorts({ onScreen = false, listed = false }: { onScreen?: boolean; listed?: boolean } = {}) {
  const [snapshot, setSnapshot] = useState<ListeningPortsSnapshot | null>(null);
  const loadRef = useRef<(ask?: 'all') => void>(() => {});
  // The first read happens on mount; `onScreen` turning on later reads again.
  const mounted = useRef(false);
  const listedAtFirst = useRef(listed);

  useEffect(() => {
    let cancelled = false;
    // Bumped by every read and every event, so a read applies only if nothing newer landed meanwhile.
    let version = 0;
    const load = (ask?: 'all') => {
      const requested = ++version;
      window.electronAPI.invoke('ports:list', ...(ask ? [ask] : [])).then(
        (next: ListeningPortsSnapshot) => { if (!cancelled && requested === version) setSnapshot(next); },
        (error: Error) => console.error('[Ports] Failed to list ports:', error),
      );
    };
    loadRef.current = load;
    const unsubscribeChanges = window.electronAPI.events.onListeningPortsChanged(next => {
      version++;
      setSnapshot(next);
    });
    // Connecting to or leaving a remote host swaps whose ports these are.
    const unsubscribeResync = window.electronAPI.events.onRemoteDaemonResyncRequested?.(() => load());
    load(listedAtFirst.current && document.visibilityState === 'visible' ? 'all' : undefined);
    return () => {
      cancelled = true;
      loadRef.current = () => {};
      unsubscribeChanges();
      unsubscribeResync?.();
    };
  }, []);

  useEffect(() => {
    if (!onScreen) return;
    const loadIfVisible = (ask: boolean) => {
      if (document.visibilityState === 'visible') loadRef.current(ask ? 'all' : undefined);
    };
    const loadAgain = () => loadIfVisible(listed && document.hasFocus());
    const loadOnFocus = () => { if (listed) loadIfVisible(true); };
    if (mounted.current) loadIfVisible(listed);
    const timer = window.setInterval(loadAgain, PORTS_QUIET_INTERVAL_MS);
    document.addEventListener('visibilitychange', loadAgain);
    window.addEventListener('focus', loadOnFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', loadAgain);
      window.removeEventListener('focus', loadOnFocus);
    };
  }, [onScreen, listed]);

  useEffect(() => { mounted.current = true; }, []);

  const askAll = useCallback(() => loadRef.current('all'), []);
  useNewPortsAsked(snapshot, listed, windowHasFocus, askAll);
  const refresh = useCallback(() => loadRef.current(), []);
  return { snapshot, refresh };
}
