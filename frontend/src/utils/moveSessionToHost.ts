import type { PaneChatAgent } from '../../../shared/types/paneChat';
import type { RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { computerTailnetName, isLinkedComputer, isWatchedComputer, machineNameKey, type RemoteComputer } from '../../../shared/types/remoteComputers';
import type { LinkedMoveComputer } from '../../../shared/types/sessionMove';
import { LOCAL_MACHINE_ID, type MachineState } from '../../../shared/types/machineConnections';
import type { TailnetMachine, TailnetMachineList } from '../../../shared/types/workspaceAccess';

/**
 * Moving a Session to another host is the existing `runpane handoff`, run by the Session's own
 * agent from its folder: Pane only asks the agent, and the agent writes the note.
 */
export function moveToHostPrompt(agent: PaneChatAgent, to: Pick<MoveTarget, 'name' | 'computerId'>): string {
  // A linked computer goes by its id: its name can match another machine.
  const destination = to.computerId ? `${agent} --machine "${to.computerId}"` : `"${agent} on ${to.name}"`;
  return `Hand this Session off to ${agent} on ${to.name}. Use the handoff skill: write the note from `
    + '`runpane handoff --template`, check it with `--dry-run`, then run '
    + `\`runpane handoff ${destination} --note-file <note>\` from this Session's folder. `
    + 'Don\'t push anything. Tell me the Session it created.';
}

/** Where the Sessions on screen live: this computer, a Tailscale machine, a computer linked with full access, or one that can't move them for this computer. */
export type SessionHost =
  | { kind: 'local' }
  | { kind: 'tailnet'; machine: string }
  | { kind: 'linked' }
  | { kind: 'paired'; reason: string };

function hostOfComputer(computer: RemoteComputer): SessionHost {
  const tailnet = computerTailnetName(computer);
  if (tailnet) return { kind: 'tailnet', machine: tailnet.machine };
  if (isLinkedComputer(computer)) return { kind: 'linked' };
  if (isWatchedComputer(computer)) return { kind: 'paired', reason: `You can only watch ${computer.label}.` };
  return { kind: 'paired', reason: `Link ${computer.label} first, in Settings › Remote Access.` };
}

/** The host the window shows. */
export function sessionHostFor(config: Pick<RemoteDaemonConfig, 'client'> | undefined): SessionHost {
  const client = config?.client;
  if (client?.mode !== 'remote') return { kind: 'local' };
  const computer = client.computers.find(candidate => candidate.id === client.activeProfileId);
  return computer ? hostOfComputer(computer) : { kind: 'local' };
}

/** The host of one machine in All machines: this computer (`local`), or the saved computer with that id. */
export function sessionHostForMachine(config: Pick<RemoteDaemonConfig, 'client'> | undefined, machineId: string): SessionHost {
  if (machineId === LOCAL_MACHINE_ID) return { kind: 'local' };
  const computer = config?.client.computers.find(candidate => candidate.id === machineId);
  if (computer) return hostOfComputer(computer);
  return {
    kind: 'paired',
    reason: 'This computer is no longer saved.',
  };
}

/**
 * Why Move to machine… can't run for a Session on this host, or null when it can. `machine` is
 * the Session's machine in All machines, which must be connected to take the request.
 */
export function moveBlockedReason(host: SessionHost, machine?: { name: string; status: MachineState['status'] | undefined }): string | null {
  if (host.kind === 'paired') return host.reason;
  if (machine && machine.status !== 'online') {
    return `${machine.name} is ${machine.status === 'connecting' ? 'still connecting' : 'offline'}.`;
  }
  return null;
}

export interface MoveTarget {
  name: string;
  /** A linked computer's id on the Session's host, which reaches it over its saved routes. */
  computerId?: string;
  os?: TailnetMachine['os'];
  /** The owner's Tailscale login, set only for a teammate's machine. */
  owner?: string;
  available: boolean;
  /** Why the Session can't move there; set only when unavailable. */
  reason?: string;
}

/** What tells two targets apart: a linked computer can share its name with another machine. */
export function moveTargetKey(target: Pick<MoveTarget, 'name' | 'computerId'>): string {
  return target.computerId ?? target.name;
}

export type MoveTargetList =
  | { ok: true; targets: MoveTarget[]; noneReachable: boolean }
  | { ok: false; reason: string; fix: string };

/**
 * What `runpane handoff` can reach from the Session's host: machines with Pane answering. A
 * teammate's machine is listed only when its Pane accepts this login (Everyone on tailnet).
 */
function unavailableReason(machine: TailnetMachine): string | undefined {
  switch (machine.state) {
    case 'available': return undefined;
    case 'offline': return 'Offline';
    case 'unreachable': return 'Pane is not open there, or its remote access is off';
    case 'password-required': return 'Asks for a password, which handoff cannot send';
    case 'outdated': return 'Runs an older Pane; update Pane there first';
    // The owner's login is shown next to the name.
    case 'refused': return 'Accepts only its owner\'s Tailscale login; they can set Who can connect → Everyone on tailnet';
  }
}

/**
 * The machines a Session can move to: every listed machine except the Session's own host, plus
 * this computer when the Session lives elsewhere (discovery never lists the machine it runs on).
 */
export function moveTargets({ machines, sessionHost, thisComputer }: {
  machines: TailnetMachineList;
  sessionHost: SessionHost;
  thisComputer?: MoveTarget;
}): MoveTargetList {
  if (!machines.ok) return { ok: false, reason: machines.reason, fix: machines.fix };
  const host = sessionHost.kind === 'tailnet' ? sessionHost.machine.toLowerCase() : null;
  const targets: MoveTarget[] = machines.machines
    .filter(machine => machine.name.toLowerCase() !== host)
    .map(machine => {
      const target: MoveTarget = { name: machine.name, os: machine.os, available: true };
      if (!machine.mine) target.owner = machine.ownerLogin;
      const reason = unavailableReason(machine);
      if (reason) {
        target.available = false;
        target.reason = reason;
      }
      return target;
    });
  if (host && thisComputer) targets.unshift(thisComputer);
  return { ok: true, targets, noneReachable: !targets.some(target => target.available) };
}

/**
 * The list with the computers linked with the Session's host. One that is also on Tailscale keeps
 * its Tailscale entry while that can take the Session; otherwise its saved routes replace it.
 */
export function withLinkedComputers(list: MoveTargetList, computers: readonly LinkedMoveComputer[]): MoveTargetList {
  if (computers.length === 0) return list;
  const targets = list.ok ? [...list.targets] : [];
  for (const computer of computers) {
    const target: MoveTarget = { name: computer.name, computerId: computer.id, available: !computer.readOnly };
    if (computer.readOnly) target.reason = 'You can only watch it';
    const names = [computer.name, computer.tailnetMachine].flatMap(name => (name ? [machineNameKey(name)] : []));
    const same = targets.findIndex(candidate => !candidate.owner && !candidate.computerId && names.includes(machineNameKey(candidate.name)));
    if (same < 0) targets.push(target);
    else if (!targets[same].available && target.available) targets[same] = target;
  }
  return { ok: true, targets, noneReachable: !targets.some(target => target.available) };
}
