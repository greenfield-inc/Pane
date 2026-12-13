import { agentLabel } from '../../../shared/agents';
import { plainProfileAgents, plainProfileRef, profileEntryName, profileSwitchEffect, type ProfileSwitchEffect } from '../../../shared/agentProfiles';
import type { AgentFarmProfileEntry } from '../../../shared/types/agentFarmProfiles';
import type { OrchestrationSessionProfileReloadRequest, OrchestrationSessionRecord, OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';

/** One row of a Session's Switch profile submenu (T-63). */
export interface ProfileSwitchChoice {
  key: string;
  group: 'agents' | 'profiles';
  label: string;
  /** "no profile" or the ref, with "· new conversation" when the switch can't keep the conversation. */
  detail: string;
  agent: string;
  /** What the Session runs after the switch: `pane/<agent>` for an agent on its own. */
  ref: string;
  /** The profile shown on the avatar: none for an agent on its own, which shows its logo. */
  avatarRef?: string;
  effect: ProfileSwitchEffect;
  /** Why this row can't be chosen: a terminal lead keeps only a conversation the switch keeps (T-171 PR B). */
  unavailable?: string;
}

/**
 * Claude and Codex on their own, then this computer's profiles of the agents Agent Farm runs, each with
 * what switching to it does to the Session's conversation.
 */
export function profileSwitchChoices(session: Pick<OrchestrationSessionSummary, 'agent' | 'agentProfile' | 'terminalLead'>, profiles: readonly AgentFarmProfileEntry[]): ProfileSwitchChoice[] {
  const from = { agent: session.agent, ref: session.agentProfile?.ref };
  const agents = plainProfileAgents();
  const terminal = session.terminalLead;
  // The agents whose profiles share one conversation store, so a terminal can resume it under another profile.
  const keepers = agents.flatMap(agent => (profileSwitchEffect({ agent, ref: `${agent}:a` }, { agent, ref: `${agent}:b` }) === 'kept' ? [agentLabel(agent)] : [])).join(' or ');
  const choice = (key: string, group: ProfileSwitchChoice['group'], label: string, detail: string, agent: string, ref: string, avatarRef?: string): ProfileSwitchChoice => {
    const effect = profileSwitchEffect(from, { agent, ref });
    const made: ProfileSwitchChoice = { key, group, label, detail: effect === 'new-conversation' ? `${detail} · new conversation${terminal ? ', needs chat' : ''}` : detail, agent, ref, avatarRef, effect };
    if (terminal?.refused) made.unavailable = `${terminal.refused} Start a new Session with the profile, or switch this Session to chat first.`;
    else if (terminal && effect === 'new-conversation') made.unavailable = `This Session's lead runs in a terminal, which keeps a conversation only between ${keepers} profiles. Switch the Session to chat first (right-click its tab, then Switch to chat), or start a new Session with ${label}.`;
    return made;
  };
  const plain = agents.flatMap(agent => {
    const ref = plainProfileRef(agent);
    return ref ? [choice(`agent:${agent}`, 'agents', agentLabel(agent), 'no profile', agent, ref)] : [];
  });
  const named = profiles
    .filter(entry => !entry.hidden && agents.some(agent => agent === entry.harness))
    .map(entry => choice(`profile:${entry.ref}`, 'profiles', profileEntryName(entry), entry.ref, entry.harness, entry.ref, entry.ref));
  return [...plain, ...named];
}

export function filterProfileSwitchChoices(choices: readonly ProfileSwitchChoice[], query: string): ProfileSwitchChoice[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...choices];
  return choices.filter(choice => choice.label.toLowerCase().includes(needle) || choice.ref.includes(needle) || choice.agent.includes(needle));
}

/** What the person saw when they chose Reload profile, for the host to check. */
export function profileReloadRequest(session: Pick<OrchestrationSessionSummary, 'agent' | 'agentProfile'>): OrchestrationSessionProfileReloadRequest {
  return { expect: { agent: session.agent, ref: session.agentProfile?.ref } };
}

/** Who runs the agents a Session can switch between, and so reads a transcript handed to one. */
const AGENT_PROVIDERS: Readonly<Record<string, string>> = { claude: 'Anthropic', codex: 'OpenAI' };

/** The words for a switch: the toast after it, and the sheet that asks first when the conversation can't go on. */
export function profileSwitchText(session: Pick<OrchestrationSessionRecord, 'name' | 'agent'>, choice: Pick<ProfileSwitchChoice, 'agent' | 'label'>, computer?: string) {
  const to = agentLabel(choice.agent);
  const from = agentLabel(session.agent);
  const provider = AGENT_PROVIDERS[choice.agent];
  return {
    done: `${session.name} now runs ${choice.label} · conversation kept`,
    confirmTitle: `Start a new ${to} conversation?`,
    confirmReason: choice.agent === session.agent
      ? `${to} keeps each profile's conversations apart, so a new one starts ${computer ? `on ${computer}` : 'here'} and is given this transcript to read first.`
      : `${to} can't continue a ${from} conversation, so a new one starts ${computer ? `on ${computer}` : 'here'} and is given this transcript to read first.`,
    /** For a Session on another computer: where it runs, and who gets the transcript. */
    confirmWhere: computer ? `This Session runs on ${computer}. ${to}${provider ? ` (${provider})` : ''} on ${computer} gets the transcript.` : undefined,
  };
}
