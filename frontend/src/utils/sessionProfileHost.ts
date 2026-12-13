import { configuredAgentSchema } from '../../../shared/agents';
import { LOCAL_MACHINE_ID, type MachineState } from '../../../shared/types/machineConnections';
import type { OrchestrationSessionProfileReloadRequest, OrchestrationSessionProfileSwitch, OrchestrationSessionProfileSwitchRequest, OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { boundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import { shownHostId, useConfigStore } from '../stores/configStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { answerFromMachine, commandOnMachine } from './machineRowActions';

/** What a switch's answer must say for the Undo toast. */
type ProfileSwitchAnswer = Pick<OrchestrationSessionProfileSwitch, 'previous' | 'effect'> & { session: Pick<OrchestrationSessionRecord, 'agent' | 'agentProfile'> };

/** What another computer said about changing its Sessions' profiles from here (`MachineState`). */
export type ProfileChangesAnswer = Pick<MachineState, 'profileChanges' | 'profileChangesLoginOff'>;

/** Runs Switch and Reload profile on one computer; each throws what that computer said when it refuses. */
export interface SessionProfileHost {
  /** The computer's name, for any but this one: the confirmation says where the Session runs. */
  computer?: string;
  switchProfile: (sessionId: string, request: OrchestrationSessionProfileSwitchRequest) => Promise<ProfileSwitchAnswer>;
  reloadProfile: (sessionId: string, request: OrchestrationSessionProfileReloadRequest) => Promise<void>;
}

/**
 * This computer, through the calls the window makes to the computer it shows. The window can move to
 * another one while a confirmation or Undo waits; the change is then refused, never sent there.
 */
const SHOWN_COMPUTER_PROFILES: SessionProfileHost = {
  switchProfile: async (sessionId, request) => { refuseIfWindowMoved(); return useOrchestrationSessionStore.getState().switchProfile(sessionId, request); },
  reloadProfile: async sessionId => { refuseIfWindowMoved(); await useOrchestrationSessionStore.getState().reloadProfile(sessionId); },
};

function refuseIfWindowMoved(): void {
  if (shownHostId(useConfigStore.getState().config) !== LOCAL_MACHINE_ID) throw new Error('This window now shows another computer. Nothing was sent. Show this computer, then try again.');
}

/** The computer a window shows, as its Sessions sidebar lists it. */
export function shownProfileHost(machineId: string, machineName: string): SessionProfileHost {
  return machineId === LOCAL_MACHINE_ID ? SHOWN_COMPUTER_PROFILES : machineProfileHost(machineId, machineName);
}

const switchAnswerSchema: BoundarySchema<{ data: ProfileSwitchAnswer }> = boundary.object({
  data: boundary.object({
    session: boundary.object({ agent: configuredAgentSchema, agentProfile: boundary.optional(boundary.object({ ref: boundary.nonEmptyString, hash: boundary.string })) }),
    previous: boundary.object({ agent: configuredAgentSchema, ref: boundary.optional(boundary.nonEmptyString) }),
    effect: boundary.enumeration('current', 'kept', 'new-conversation'),
  }),
});

/** One named computer, whichever one the window shows or moves to. */
export function machineProfileHost(machineId: string, machineName: string): SessionProfileHost {
  const host: SessionProfileHost = {
    switchProfile: async (sessionId, request) => (await answerFromMachine(machineId, { type: 'switch-profile', sessionId, request }, switchAnswerSchema)).data,
    reloadProfile: (sessionId, request) => commandOnMachine(machineId, { type: 'reload-profile', sessionId, request }),
  };
  if (machineId !== LOCAL_MACHINE_ID) host.computer = machineName;
  return host;
}

/**
 * Why a Session's profile can't change from here, and what to do instead; null when it can. `answer` is
 * what its computer said; an older Pane says nothing, and lets no other computer.
 */
export function profileChangeBlockedReason(machineId: string, machineName: string, answer: ProfileChangesAnswer | undefined): string | null {
  if (machineId === LOCAL_MACHINE_ID || answer?.profileChanges) return null;
  const steps = `on ${machineName}, open Settings › Remote Access › Computers, expand the computer you're using now and turn on This is my computer`;
  if (answer?.profileChangesLoginOff) return `${machineName} has This is my computer turned off for one of its computers, so your Tailscale login alone can't change profiles there. If both are yours: ${steps} (link the two first if they aren't linked). Then restart Pane here.`;
  if (answer?.profileChanges === false) return `${machineName} doesn't know this computer as yours, so this Session's profile changes only there. If both are yours: ${steps}. Then restart Pane here.`;
  return `This Session runs on ${machineName}, and its profile changes only there. Open Pane on ${machineName} and right-click the Session.`;
}
