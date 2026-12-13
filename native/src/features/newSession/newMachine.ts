import type { Machine } from '../machines/machines';

/** A machine New can start on: not known to be offline. The current one counts while it reconnects. */
export function reachable(machine: Machine): boolean {
  return machine.current || machine.state !== 'dimmed';
}

/** The machines this phone can create on: saved, and not only watched. */
export function creatable(machines: readonly Machine[]): Machine[] {
  return machines.filter(machine => machine.profile && !machine.readOnly);
}

/**
 * Where New starts: the machine a link names, else the one it last created on, else the machine the
 * phone is on. A repository's own + and a Session's New Pane name something on the machine the phone
 * is on (`here`), so they start there.
 */
export function startMachine(machines: readonly Machine[], { named, last, here }: { named?: string; last: string | null; here: boolean }): string | undefined {
  const usable = creatable(machines);
  const find = (key: string | null | undefined) => usable.find(machine => machine.key === key && reachable(machine));
  return (find(named) ?? (here ? undefined : find(last)) ?? usable.find(machine => machine.current) ?? usable[0])?.key;
}

/** Why nothing can be created there now, or undefined. What was written stays. */
export function machineBlocked(machine: Machine): string | undefined {
  if (machine.state === 'solid') return undefined;
  return machine.state === 'pulsing'
    ? `Reconnecting to ${machine.name}…`
    : `${machine.name} is offline. Create waits for it, or pick another computer.`;
}

/** A machine's second line in Run on: why it can't be picked, or how it is connected. */
export function machineDetail(machine: Machine, last: string | null): string {
  if (machine.readOnly) return 'Read only: this phone can watch it, not create on it';
  if (!reachable(machine)) return machine.status;
  return machine.key === last ? `${machine.status} · your last pick` : machine.status;
}
