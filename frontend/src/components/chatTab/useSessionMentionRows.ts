import { useEffect, useMemo } from 'react';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { normalizeSearchQuery, scoreQueryMatch } from '../../../../shared/searchRanking';
import { startAllMachinesFeed, machineViews, useAllMachinesStore } from '../../stores/allMachinesStore';
import type { ComposerRow } from './composerRows';

export function useSessionMentionRows(query: string | undefined) {
  const machines = useAllMachinesStore(state => state.machines);
  const snapshots = useAllMachinesStore(state => state.snapshots);
  const entries = useAllMachinesStore(state => state.entries);
  const open = query !== undefined;
  useEffect(() => {
    if (open && window.electronAPI?.machines) return startAllMachinesFeed();
  }, [open]);

  const rows = useMemo((): ComposerRow[] => {
    if (query === undefined) return [];
    const normalized = normalizeSearchQuery(query);
    return machineViews({ machines, snapshots, entries }).flatMap(({ machine, snapshot }) => (
      (snapshot?.sessions ?? []).flatMap(session => {
        if (session.archived || session.move) return [];
        const score = normalized ? scoreQueryMatch({
          value: session.name.toLowerCase(), query: normalized,
          exactBase: 0, prefixBase: 2, boundaryBase: 4, includesBase: 6, fuzzyBase: 100,
        }) : 0;
        if (score === null) return [];
        const active = snapshot?.activity.some(activity => activity.sessionId === session.id && activity.state === 'working');
        return [{ session, machine, score, active: Number(active ?? false), recent: session.openedAt ?? session.updatedAt }];
      })
    )).sort((a, b) => a.score - b.score || b.active - a.active || b.recent.localeCompare(a.recent))
      .slice(0, 8)
      .map(({ session, machine }) => ({
        id: `session:${machine.id}:${session.id}`,
        session: { id: session.id, name: session.name, machine: { id: machine.id, name: machine.name },
          orchestrator: { agent: session.agent, panelId: session.panelIds[session.agent] } },
        machine,
      }));
  }, [query, machines, snapshots, entries]);
  return { rows, activeMachineId: entries.find(entry => entry.active)?.id ?? LOCAL_MACHINE_ID };
}
