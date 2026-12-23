import { useEffect, useState } from 'react';
import { LOCAL_MACHINE_ID, type MachineState } from '../../../shared/types/machineConnections';
import type { ProfileChangesAnswer } from '../utils/sessionProfileHost';

/** What another computer said about changing its Sessions' profiles from here, outside All machines. */
export function useMachineProfileChanges(machineId: string): ProfileChangesAnswer | undefined {
  const [allowed, setAllowed] = useState<{ machineId: string; value: ProfileChangesAnswer | undefined } | null>(null);
  useEffect(() => {
    const machines = window.electronAPI?.machines;
    if (machineId === LOCAL_MACHINE_ID || !machines) return;
    let live = true;
    const take = (states: MachineState[]) => { if (live) setAllowed({ machineId, value: states.find(machine => machine.id === machineId) }); };
    const stop = machines.onEvent(event => { if (event.type === 'machines') take(event.machines); });
    machines.list().then(take, () => undefined);
    return () => { live = false; stop(); };
  }, [machineId]);
  return allowed?.machineId === machineId ? allowed.value : undefined;
}
