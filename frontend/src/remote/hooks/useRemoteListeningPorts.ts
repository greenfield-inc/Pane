import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListeningPortsSnapshot } from '../../../../shared/types/listeningPorts';
import type { RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';

/**
 * The host's listening ports with their phone addresses, kept current by `ports:changed`. Null until the first read.
 * `refresh` asks the host to read them now, as the host reads them only every minute while its terminals are quiet.
 * With `all`, for a Ports list on screen, it also finds out which ports outside Pane are web pages.
 */
export function useRemoteListeningPorts(adapter: RemoteRuntimeAdapter | null) {
  // Kept with the host it came from, so switching hosts never shows the previous host's ports.
  const [read, setRead] = useState<{ adapter: RemoteRuntimeAdapter; snapshot: ListeningPortsSnapshot } | null>(null);
  const loadRef = useRef<(ask?: 'all') => void>(() => {});

  useEffect(() => {
    if (!adapter) return;
    let cancelled = false;
    // Each read or event bumps this; a read that returns after a newer one is dropped.
    let latest = 0;
    const load = (ask?: 'all') => {
      const asked = ++latest;
      adapter.getListeningPorts(ask).then(
        next => { if (!cancelled && asked === latest) setRead({ adapter, snapshot: next }); },
        (error: Error) => console.error('[Ports] Failed to list host ports:', error),
      );
    };
    loadRef.current = load;
    load();
    const unsubscribeEvents = adapter.onEvent(event => {
      if (event.channel !== 'ports:changed' || !event.args[0]) return;
      // SAFETY: the host publishes ports:changed with one ListeningPortsSnapshot.
      const next = event.args[0] as ListeningPortsSnapshot;
      latest += 1;
      setRead({ adapter, snapshot: next });
    });
    // Events sent while the stream was down are lost: read again once it is back.
    let previousStatus = adapter.getStatus().status;
    const unsubscribeStatus = adapter.onStatus(state => {
      if (state.status === 'connected' && previousStatus !== 'connected') load();
      previousStatus = state.status;
    });
    return () => {
      cancelled = true;
      loadRef.current = () => {};
      unsubscribeEvents();
      unsubscribeStatus();
    };
  }, [adapter]);

  const refresh = useCallback((ask?: 'all') => loadRef.current(ask), []);
  return { snapshot: read?.adapter === adapter ? read.snapshot : null, refresh };
}
