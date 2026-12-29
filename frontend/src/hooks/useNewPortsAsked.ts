import { useEffect, useRef } from 'react';
import type { ListeningPortsSnapshot } from '../../../shared/types/listeningPorts';

/**
 * While a Ports list is on screen (`listed`) and the person is `looking` at it, has the host check a port that
 * shows up unchecked, so a server that starts meanwhile can be opened at once. Once per listener: one that
 * stays unchecked, such as a sign-in's, is not asked for again.
 */
export function useNewPortsAsked(snapshot: ListeningPortsSnapshot | null, listed: boolean, looking: () => boolean, ask: () => void) {
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!listed || !snapshot || !looking()) return;
    const fresh = snapshot.ports.filter(port => port.unasked).map(port => `${port.port}:${port.pid}`).filter(listener => !asked.current.has(listener));
    if (fresh.length === 0) return;
    for (const listener of fresh) asked.current.add(listener);
    ask();
  }, [snapshot, listed, looking, ask]);
}
