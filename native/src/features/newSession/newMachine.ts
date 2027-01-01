import type { ConnectionNotice } from '@shared/remoteClient';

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
 * Where New starts: the machine a link names, else the one the message in New was picked for (`draft`),
 * also while that is offline, else the one it last created on, else the machine the phone is on. A
 * repository's own +, a Session's New Pane and a Session Group's New Session name something on the
 * machine the phone is on (`here`), so they start there.
 */
export function startMachine(machines: readonly Machine[], { named, draft, last, here }: { named?: string; draft?: string | null; last: string | null; here: boolean }): string | undefined {
  const usable = creatable(machines);
  const find = (key: string | null | undefined) => usable.find(machine => machine.key === key && reachable(machine));
  return (find(named) ?? (here ? undefined : usable.find(machine => machine.key === draft) ?? find(last)) ?? usable.find(machine => machine.current) ?? usable[0])?.key;
}

/** Why nothing can be created on a machine now, and whether Retry can help. */
export interface MachineBlock {
  message: string;
  canRetry: boolean;
}

/**
 * Why nothing can be created there now, or undefined. What was written stays. For the machine the
 * phone is on it says what Home's bar does (`notice`): after five minutes the phone stops trying by
 * itself, and only Retry starts again. `others`: another computer can be picked now.
 */
export function machineBlocked(machine: Machine, { notice, others }: { notice: ConnectionNotice | null; others: boolean }): MachineBlock | undefined {
  if (machine.state === 'solid') return undefined;
  if (machine.state === 'pulsing') return { message: `Reconnecting to ${machine.name}…`, canRetry: false };
  const why = machine.current ? notice?.message ?? `Can't reach ${machine.name}.` : `${machine.name} is offline.`;
  return { message: others ? `${why}${/[.!?…]$/.test(why) ? '' : '.'} You can pick another computer.` : why, canRetry: machine.current && (notice?.canRetry ?? true) };
}

/** The block when it is something wrong, not only a wait for the connection: New scrolls to it. */
export const blockAlert = (machine: Machine, block: MachineBlock | undefined) => (machine.state === 'pulsing' ? undefined : block?.message);

/** A machine's second line in Run on: why it can't be picked, or how it is connected. */
export function machineDetail(machine: Machine, last: string | null): string {
  if (machine.readOnly) return 'Read only: this phone can watch it, not create on it';
  if (!reachable(machine)) return machine.status;
  return machine.key === last ? `${machine.status} · your last pick` : machine.status;
}
