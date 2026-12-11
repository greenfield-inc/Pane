import { agentConfig, agentLabel, isConfiguredAgent } from '../../../shared/agents';
import type { AgentFarmProfileEntry } from '../../../shared/types/agentFarmProfiles';
import type { OrchestrationSessionCreateInput } from '../../../shared/types/orchestrationSession';
import { profileEntryName } from '../../../shared/agentProfiles';
import { pinnedFirst } from '../components/profiles/profilePins';

/**
 * What Create New's To offers (T-63), in this order: Claude and Codex on their own, the machine's
 * Agent Farm profiles, and the other agents, which start directly with no profile (A-1).
 * Profiles pinned in the Profiles tab lead the profiles, in pin order; Claude and Codex on their own
 * always come first (round 6), and profiles stay together under one heading.
 */
export interface SessionChoice {
  key: string;
  group: 'agents' | 'profiles' | 'other';
  label: string;
  /** The second line: the model, the profile's ref and agent, or how it starts. */
  detail: string;
  agent: string;
  /** The Agent Farm profile it starts; absent for an agent on its own. */
  profileRef?: string;
  /** Why it can't start here now; it stays listed so the person sees it. */
  disabledReason?: string;
  /** A profile's model and effort, which the profile sets (D-511, D-514); absent for an agent on its own. */
  model?: string;
  effort?: string;
}

const WORD = /^[a-z]+$/;
const NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * A model id as people write it: `<vendor>-<family>-<version…>` drops the vendor ("Opus 5.5"),
 * and `<name>-<version>-<words…>` keeps it as a capitalised prefix ("GPT-6 Astra"). Any other id
 * is shown as it is.
 */
export function modelDisplayName(model: string): string {
  const parts = model.split('-');
  const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  if (parts.length >= 3 && WORD.test(parts[0]) && WORD.test(parts[1]) && parts.slice(2).every(part => NUMBER.test(part))) {
    return `${title(parts[1])} ${parts.slice(2).join('.')}`;
  }
  if (parts.length >= 2 && WORD.test(parts[0]) && NUMBER.test(parts[1]) && parts.slice(2).every(part => WORD.test(part))) {
    return [`${parts[0].toUpperCase()}-${parts[1]}`, ...parts.slice(2).map(title)].join(' ');
  }
  return model;
}

export function sessionChoices({ agents, profiles, profilesUnavailable, pins = [] }: {
  /** The agents the machine can run a Session with, in config order. */
  agents: readonly string[];
  profiles: readonly AgentFarmProfileEntry[];
  /** Why profiles can't start on that machine now (chat tabs off, WSL); undefined when they can. */
  profilesUnavailable?: string;
  /** Pinned profiles (`plugin/profile`), which come first in pin order (T-63, build-6 feedback item 2). */
  pins?: readonly string[];
}): SessionChoice[] {
  const runsThroughAgentFarm = (agent: string) => !!agentConfig(agent)?.chat?.profileModel;
  const plain = agents.filter(runsThroughAgentFarm).map((agent): SessionChoice => {
    const model = agentConfig(agent)?.chat?.profileModel;
    return { key: `agent:${agent}`, group: 'agents', label: agentLabel(agent), detail: `${model ? modelDisplayName(model) : agentLabel(agent)} · nothing added`, agent };
  });
  // Every profile Agent Farm lists (T-83: helpers are agents in a profile's tree, not profiles),
  // except Pane's own plain ones, which are the agents above.
  const named = profiles.filter(entry => !entry.hidden && agents.includes(entry.harness) && runsThroughAgentFarm(entry.harness)).map((entry): SessionChoice => {
    const choice: SessionChoice = {
      // Agent Farm's description says what the profile is for (T-83, J1); the ref stands in without one.
      key: `profile:${entry.ref}`, group: 'profiles', label: profileEntryName(entry), detail: `${entry.description ?? entry.ref} · ${agentLabel(entry.harness)}`,
      agent: entry.harness, profileRef: entry.ref,
    };
    if (entry.model) choice.model = entry.model;
    if (entry.effort) choice.effort = entry.effort;
    if (profilesUnavailable) choice.disabledReason = profilesUnavailable;
    return choice;
  });
  const others = agents.filter(agent => !runsThroughAgentFarm(agent) && isConfiguredAgent(agent)).map((agent): SessionChoice => ({
    key: `other:${agent}`, group: 'other', label: agentLabel(agent), detail: 'Starts directly · no profiles or Agent Farm', agent,
  }));
  const pinned = (choice: SessionChoice) => !!choice.profileRef && pins.includes(choice.profileRef.split(':')[0]);
  const pinnedChoices = pinnedFirst(named.filter(pinned), pins, choice => choice.profileRef);
  return [...plain, ...pinnedChoices, ...named.filter(choice => !pinned(choice)), ...others];
}

export function filterSessionChoices(choices: readonly SessionChoice[], query: string): SessionChoice[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...choices];
  return choices.filter(choice => choice.label.toLowerCase().includes(needle) || (choice.profileRef ?? '').includes(needle));
}

/** The create fields a choice sets: a profile's ref picks its own agent; the rest name the agent. */
export function sessionChoiceInput(choice: SessionChoice): Pick<OrchestrationSessionCreateInput, 'agent' | 'agentProfile'> {
  const agent = isConfiguredAgent(choice.agent) ? choice.agent : undefined;
  return choice.profileRef ? { agent, agentProfile: choice.profileRef } : { agent };
}
