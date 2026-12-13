import { configuredAgentSchema } from '../../../shared/agents';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';
import type { OrchestrationSessionProfileSwitch, OrchestrationSessionProfileSwitchRequest, OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { boundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { answerFromMachine, commandOnMachine } from './machineRowActions';

/** What a switch's answer must say for the Undo toast. */
type ProfileSwitchAnswer = Pick<OrchestrationSessionProfileSwitch, 'previous' | 'effect'> & { session: Pick<OrchestrationSessionRecord, 'agent' | 'agentProfile'> };

/** Runs Switch and Reload profile for a sidebar's Sessions; each throws what the host said when it refuses. */
export interface SessionProfileHost {
  switchProfile: (sessionId: string, request: OrchestrationSessionProfileSwitchRequest) => Promise<ProfileSwitchAnswer>;
  reloadProfile: (sessionId: string) => Promise<void>;
}

/** The host this window shows, as the Sessions sidebar lists it. */
export const SHOWN_HOST_PROFILES: SessionProfileHost = {
  switchProfile: (sessionId, request) => useOrchestrationSessionStore.getState().switchProfile(sessionId, request),
  reloadProfile: async sessionId => { await useOrchestrationSessionStore.getState().reloadProfile(sessionId); },
};

const switchAnswerSchema: BoundarySchema<{ data: ProfileSwitchAnswer }> = boundary.object({
  data: boundary.object({
    session: boundary.object({ agent: configuredAgentSchema, agentProfile: boundary.optional(boundary.object({ ref: boundary.nonEmptyString, hash: boundary.string })) }),
    previous: boundary.object({ agent: configuredAgentSchema, ref: boundary.optional(boundary.nonEmptyString) }),
    effect: boundary.enumeration('current', 'kept', 'new-conversation'),
  }),
});

/** This computer, whichever machine the window shows: All machines lists its Sessions beside the others'. */
export const THIS_COMPUTER_PROFILES: SessionProfileHost = {
  switchProfile: async (sessionId, request) => (await answerFromMachine(LOCAL_MACHINE_ID, { type: 'switch-profile', sessionId, request }, switchAnswerSchema)).data,
  reloadProfile: sessionId => commandOnMachine(LOCAL_MACHINE_ID, { type: 'reload-profile', sessionId }),
};

/** Why a Session's profile can't change from here, and what to do instead; null on the computer it runs on (T-63 review F-1). */
export function profileChangeBlockedReason(machineId: string, machineName: string): string | null {
  if (machineId === LOCAL_MACHINE_ID) return null;
  return `This Session runs on ${machineName}, and its profile changes only there. Open Pane on ${machineName} and right-click the Session.`;
}
