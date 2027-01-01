import { plainProfileAgent, profileDisplayName, profileEntryName } from '@shared/agentProfiles';
import { agentLabel } from '@shared/agents';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';

import { profilesOff } from '../newSession/profilePictures';

/** Who a Session's chat is with: its profile, or its agent alone. */
export interface SessionWho {
  agent: string;
  /** Absent for an agent on its own, and on a computer with Profiles off. */
  profileRef?: string;
  /** The profile's own title, once its computer has listed it. */
  title?: string;
  name: string;
  /** What the profile is for. */
  description?: string;
}

/** `list` is the computer's profiles: undefined until it answers, and where it never does (an older computer, Read only). */
export function sessionWho(session: Pick<OrchestrationSessionRecord, 'agent' | 'agentProfile' | 'effectiveProfile'>, list: AgentFarmProfileList | undefined): SessionWho {
  // A computer from before `effectiveProfile` sends only the profile the Session was given.
  const ref = session.effectiveProfile?.ref ?? session.agentProfile?.ref;
  if (!ref || plainProfileAgent(ref) || profilesOff(list)) return { agent: session.agent, name: agentLabel(session.agent) };
  const entry = list?.profiles.find(profile => profile.ref === ref.split(':')[0]);
  return { agent: session.agent, profileRef: ref, title: entry?.title, name: entry ? profileEntryName(entry) : profileDisplayName(ref), description: entry?.description?.trim() || undefined };
}
