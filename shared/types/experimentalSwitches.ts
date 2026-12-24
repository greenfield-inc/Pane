/**
 * The Settings › Advanced › Experimental switches that follow the person to their other computers,
 * by their key in config. Left out: "Use this Mac from your phone" (`remoteScreenEnabled`) and "Use this
 * Mac from your other computers" (`remoteScreenComputersEnabled`), which hand control of one Mac over, and Auto-continue Sessions, which starts agents' turns on that
 * computer's plan.
 */
export const SYNCED_EXPERIMENTAL_SWITCHES = [
  'approvalCommentsEnabled',
  'missionControlEnabled',
  'notesEnabled',
  'sessionGroupsEnabled',
  'sessionProfilesEnabled',
  'sessionWorkersEnabled',
  'sessionWorkersInExistingEnabled',
] as const;

export type SyncedExperimentalSwitch = typeof SYNCED_EXPERIMENTAL_SWITCHES[number];

/** One switch as a host holds it. `changedAt`: epoch ms of the last change, on the host where the person made it; 0 if never since sharing began. */
export interface ExperimentalSwitchState {
  on: boolean;
  changedAt: number;
}

/** A host's switches, by key. A host lists only the switches it knows, so one from before a switch never takes it. */
export interface ExperimentalSwitches {
  [id: string]: ExperimentalSwitchState | undefined;
}

/**
 * The later change wins. Only a switch the person changed travels: a value with no time (a default, a
 * migration, or a choice saved before sharing) never replaces another computer's, so upgrading or a
 * fresh install changes nothing anywhere. Equal times settle on on, so every host picks the same one
 * whatever order it reads them in.
 */
function isNewer(candidate: ExperimentalSwitchState | undefined, current: ExperimentalSwitchState | undefined): boolean {
  if (!candidate) return false;
  if (!current) return true;
  if (candidate.changedAt === 0) return false;
  if (candidate.changedAt !== current.changedAt) return candidate.changedAt > current.changedAt;
  return candidate.on && !current.on;
}

/** `current` with each switch of `incoming` that is newer. */
export function mergeExperimentalSwitches(current: ExperimentalSwitches, incoming: ExperimentalSwitches): ExperimentalSwitches {
  const merged = { ...current };
  for (const [id, state] of Object.entries(incoming)) if (isNewer(state, merged[id])) merged[id] = state;
  return merged;
}

/** Whether `host` lacks the newest value of a switch it knows. */
function isBehind(host: ExperimentalSwitches, newest: ExperimentalSwitches): boolean {
  return Object.keys(host).some(id => isNewer(newest[id], host[id]));
}

export interface ExperimentalSwitchHost {
  read(): Promise<ExperimentalSwitches>;
  apply(switches: ExperimentalSwitches): Promise<void>;
}

/**
 * Reads every reachable host, then writes the newest switches to the hosts behind. Unreachable hosts,
 * and hosts too old for the commands, are skipped; they catch up on a later sync.
 */
export async function syncExperimentalSwitches(hosts: readonly ExperimentalSwitchHost[]): Promise<{ reached: number; updated: number }> {
  const reads = await Promise.all(hosts.map(host => host.read().then(switches => ({ host, switches }), () => null)));
  const reached = reads.filter(read => read !== null);
  const newest = reached.reduce<ExperimentalSwitches>((merged, read) => mergeExperimentalSwitches(merged, read.switches), {});
  const behind = reached.filter(read => isBehind(read.switches, newest));
  const applied = await Promise.all(behind.map(read => read.host.apply(newest).then(() => true, () => false)));
  return { reached: reached.length, updated: applied.filter(Boolean).length };
}
