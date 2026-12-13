import { useEffect, useState } from 'react';
import { LOCAL_MACHINE_ID, type MachineState } from '../../../shared/types/machineConnections';

/** Whether another computer lets this one change its Sessions' profiles (`MachineState.profileChanges`), outside All machines. */
export function useMachineProfileChanges(machineId: string): boolean | undefined {
  const [allowed, setAllowed] = useState<{ machineId: string; value: boolean | undefined } | null>(null);
  useEffect(() => {
    const machines = window.electronAPI?.machines;
    if (machineId === LOCAL_MACHINE_ID || !machines) return;
    let live = true;
    const take = (states: MachineState[]) => { if (live) setAllowed({ machineId, value: states.find(machine => machine.id === machineId)?.profileChanges }); };
    const stop = machines.onEvent(event => { if (event.type === 'machines') take(event.machines); });
    machines.list().then(take, () => undefined);
    return () => { live = false; stop(); };
  }, [machineId]);
  return allowed?.machineId === machineId ? allowed.value : undefined;
}
