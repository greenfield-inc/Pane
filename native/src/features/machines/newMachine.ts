import type { Machine } from './machines';

/** A machine New can create on: saved, and not known to be offline. */
export function reachable(machine: Machine): boolean {
  return machine.current || machine.state !== 'dimmed';
}

/**
 * The machine New starts on, until the person picks one. `saved` is the machines New can create on
 * (saved, not read-only). A machine a link names (the hold menu's New Pane) wins while it can take
 * a create; one this phone can't create on (unknown, read only, offline) leaves the usual pick. One machine picked in home's chips (All off) wins: New was pressed on
 * that machine. Under All, New starts on the last machine it created on while that one can take a
 * create, else on the machine the phone is on. A repository's own + names a repository on the
 * machine the phone is on, so it starts there. When the phone's machine takes no create (read-only
 * here), the last pick, then the first machine, stand in. `fromLastPick` says the last pick decided
 * it, so the sheet's "was your last pick" line describes what is selected.
 */
export function startingNewMachine({ saved, all, lastNew, named, fromRepository = false }: {
  saved: readonly Machine[];
  /** All machines is selected in home's chips (and shown: two or more saved). */
  all: boolean;
  lastNew: string | null;
  /** The machine a link names as `host`. */
  named?: string;
  fromRepository?: boolean;
}): { key: string | undefined; fromLastPick: boolean } {
  const link = named === undefined ? undefined : saved.find(machine => machine.key === named);
  if (link && reachable(link)) return { key: link.key, fromLastPick: false };
  const current = saved.find(machine => machine.current);
  if (current && (!all || fromRepository)) return { key: current.key, fromLastPick: false };
  const last = saved.find(machine => machine.key === lastNew);
  if (last && reachable(last)) return { key: last.key, fromLastPick: true };
  return { key: (current ?? saved[0])?.key, fromLastPick: false };
}

/**
 * How New's main form shows the machine. With one machine picked in home's chips it is one line
 * ("On Mac mini · Change") and the picker waits under Advanced; Change puts the picker in its
 * place. Under All nothing was picked, so the picker is in the form. `machines` counts the
 * machines New can create on: with one there is nothing to choose and no row.
 */
export function newMachineRow({ machines, all, changing }: { machines: number; all: boolean; changing: boolean }): 'none' | 'line' | 'picker' {
  if (machines < 2) return 'none';
  return all || changing ? 'picker' : 'line';
}
