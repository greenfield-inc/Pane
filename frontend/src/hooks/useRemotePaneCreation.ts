import { useLayoutEffect, useMemo, useRef } from 'react';
import type { CreateSessionRequest } from '../../../shared/types/session';
import type { MachineEntry } from '../utils/machineList';
import { createPaneOn, readBranches, type NewMachine } from '../utils/newOnMachine';
import { openAfterSwitch, openCreatedPane, watchCreateDestination } from '../utils/openAfterSwitch';
import type { MachineSelectOutcome } from './useMachines';

/** Only a new target should reload branches. The switch uses the latest menu when creation finishes. */
export function useRemotePaneCreation(
  machine: NewMachine | undefined,
  entries: MachineEntry[],
  select: (entry: MachineEntry) => Promise<MachineSelectOutcome>,
) {
  const menu = useRef<{ entries: MachineEntry[]; select: typeof select } | null>(null);
  useLayoutEffect(() => {
    menu.current = { entries, select };
    return () => { menu.current = null; };
  }, [entries, select]);

  const id = machine?.current ? undefined : machine?.id;
  const name = machine?.name;
  return useMemo(() => id && name ? {
    listBranches: (projectId: number) => readBranches({ id, name }, projectId),
    create: async (request: CreateSessionRequest) => {
      const stayed = watchCreateDestination();
      const { reply, createdIds, stop, watch } = await createPaneOn({ id }, request);
      if (!reply.success) return reply;
      const current = menu.current;
      if (!current || !stayed()) stop();
      else void openAfterSwitch({ id, name }, current.entries, current.select, () => {
        openCreatedPane(createdIds);
        watch();
      }).finally(stop);
      return reply;
    },
  } : undefined, [id, name]);
}
