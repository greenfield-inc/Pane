import { agentConfig, agentLabel, isConfiguredAgent } from '../agents';
import type { AgentFarmProfileEntry } from '../types/agentFarmProfiles';
import type { OrchestrationSessionCreateInput } from '../types/orchestrationSession';
import { profileEntryName } from '../agentProfiles';
import { pinnedFirst } from '../profilePins';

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
  /** Surfaced as the machine's top recommended Orchestrator on first run. */
  recommended?: boolean;
  /** Tucked behind "More profiles" when not searching (secondary ablations or profiles whose entry CLI is absent). */
  secondary?: boolean;
}

const WORD = /^[a-z]+$/;
const NUMBER = /^\d+(?:\.\d+)?$/;
const EFFORT_SUFFIX = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'minimal']);
/** Experimental ablation profiles tucked under "More profiles" so the default menu stays focused on the winners. */
const SECONDARY_PROFILES = new Set([
  'greenfield-experimental/lead',
  'greenfield-experimental/lead-neon',
  'greenfield-experimental/apex-hybrid',
]);

/**
 * A model id as people write it: `<vendor>-<family>-<version…>` drops the vendor ("Opus 5.5"),
 * `<name>-<version>-<words…>` keeps it as a capitalised prefix ("GPT-6 Astra", "Gemini 4 Neon"),
 * and `opencode/default` becomes "Default model". Any other id is shown as it is.
 */
export function modelDisplayName(model: string): string {
  if (model === 'opencode/default') return 'Default model';
  const parts = model.split('-');
  const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  if (parts.length >= 3 && WORD.test(parts[0]) && WORD.test(parts[1]) && parts.slice(2).every(part => NUMBER.test(part))) {
    return `${title(parts[1])} ${parts.slice(2).join('.')}`;
  }
  const trimmed = parts.length >= 4 && EFFORT_SUFFIX.has(parts[parts.length - 1]) ? parts.slice(0, -1) : parts;
  if (trimmed.length >= 2 && WORD.test(trimmed[0]) && NUMBER.test(trimmed[1]) && trimmed.slice(2).every(part => WORD.test(part))) {
    const prefix = trimmed[0].length <= 3 ? trimmed[0].toUpperCase() : title(trimmed[0]);
    return [`${prefix}-${trimmed[1]}`, ...trimmed.slice(2).map(title)].join(' ').replace(/^Gemini-/, 'Gemini ');
  }
  return model;
}

export function sessionChoices({ agents, profiles, profilesUnavailable, pins = [], installedAgents }: {
  /** The agents the machine can run a Session with, in config order. */
  agents: readonly string[];
  profiles: readonly AgentFarmProfileEntry[];
  /** Why profiles can't start on that machine now (chat tabs off, WSL); undefined when they can. */
  profilesUnavailable?: string;
  /** Pinned profiles (`plugin/profile`), which come first in pin order (T-63, build-6 feedback item 2). */
  pins?: readonly string[];
  /** Configured CLIs detected on PATH on this machine; when supplied, drives progressive disclosure. */
  installedAgents?: readonly string[];
}): SessionChoice[] {
  const runsThroughAgentFarm = (agent: string) => !!agentConfig(agent)?.chat?.profileModel;
  const hasInstalledFilter = Array.isArray(installedAgents) && installedAgents.length > 0;
  const installedSet = hasInstalledFilter ? new Set(installedAgents) : null;
  const isInstalled = (agent: string) => !installedSet || installedSet.has(agent);

  const plain = agents.filter(agent => runsThroughAgentFarm(agent) && isInstalled(agent)).map((agent): SessionChoice => {
    const model = agentConfig(agent)?.chat?.profileModel;
    return { key: `agent:${agent}`, group: 'agents', label: agentLabel(agent), detail: `${model ? modelDisplayName(model) : agentLabel(agent)} · nothing added`, agent };
  });

  const variantHarness = (variant: { name: string; model: string }): string | undefined => {
    if (agents.includes(variant.name) && runsThroughAgentFarm(variant.name)) return variant.name;
    return agents.find(agent => agentConfig(agent)?.chat?.profileModel === variant.model);
  };

  // Expand top multi-variant Orchestrator entries so users can pick their best installed variant
  // in one click without hard-coding harness IDs.
  const expanded: Array<{ entry: AgentFarmProfileEntry; ref: string; harness: string; label: string; detail: string }> = [];
  for (const entry of profiles) {
    if (entry.hidden) continue;
    if (agents.includes(entry.harness) && runsThroughAgentFarm(entry.harness)) {
      expanded.push({
        entry,
        ref: entry.ref,
        harness: entry.harness,
        label: profileEntryName(entry),
        detail: `${entry.description ?? entry.ref} · ${agentLabel(entry.harness)}`,
      });
    }
    if (entry.ref === 'greenfield/orchestrator' && hasInstalledFilter && entry.variants) {
      for (const variant of entry.variants) {
        const harness = variantHarness(variant);
        if (!harness || harness === entry.harness || !isInstalled(harness)) continue;
        if (variant.name === 'neon') {
          expanded.push({
            entry,
            ref: `${entry.ref}:${variant.name}`,
            harness,
            label: 'Orchestrator Neon',
            detail: `Best overall (#1, ~50m): Gemini 4 Neon lead with Opus/Astra workers and automatic failover · ${agentLabel(harness)}`,
          });
        } else if (!isInstalled(entry.harness)) {
          expanded.push({
            entry,
            ref: `${entry.ref}:${variant.name}`,
            harness,
            label: `Orchestrator (${agentLabel(harness)})`,
            detail: `Plans, builds, and reviews on ${modelDisplayName(variant.model)} with automatic failover · ${agentLabel(harness)}`,
          });
        }
      }
    }
  }

  // Pick the best eligible Orchestrator as the recommended profile when machine detection is active.
  let recommendedRef: string | undefined;
  if (hasInstalledFilter) {
    const neonChoice = expanded.find(item => item.ref === 'greenfield/orchestrator:neon');
    const defaultOrch = expanded.find(item => item.ref === 'greenfield/orchestrator' && isInstalled(item.harness));
    const altOrch = expanded.find(item => item.ref.startsWith('greenfield/orchestrator:') && isInstalled(item.harness));
    recommendedRef = neonChoice?.ref ?? defaultOrch?.ref ?? altOrch?.ref;
  }

  const named = expanded.map((item): SessionChoice => {
    const baseRef = item.ref.split(':')[0];
    const missingCli = hasInstalledFilter && !isInstalled(item.harness);
    const isSecondary = hasInstalledFilter && (missingCli || SECONDARY_PROFILES.has(baseRef));
    const choice: SessionChoice = {
      key: `profile:${item.ref}`,
      group: 'profiles',
      label: item.label,
      detail: missingCli ? `${item.detail} · Needs ${agentLabel(item.harness)}` : item.detail,
      agent: item.harness,
      profileRef: item.ref,
    };
    if (profilesUnavailable) choice.disabledReason = profilesUnavailable;
    if (item.ref === recommendedRef) choice.recommended = true;
    if (isSecondary) choice.secondary = true;
    return choice;
  });

  const others = agents.filter(agent => !runsThroughAgentFarm(agent) && isConfiguredAgent(agent) && isInstalled(agent)).map((agent): SessionChoice => ({
    key: `other:${agent}`, group: 'other', label: agentLabel(agent), detail: 'Starts directly · no profiles or Agent Farm', agent,
  }));
  const pinned = (choice: SessionChoice) => !!choice.profileRef && (pins.includes(choice.profileRef) || pins.includes(choice.profileRef.split(':')[0]));
  const pinnedChoices = pinnedFirst(named.filter(pinned), pins, choice => choice.profileRef);
  const unpinned = named.filter(choice => !pinned(choice));
  const primaryUnpinned = unpinned.filter(choice => !choice.secondary);
  const secondaryUnpinned = unpinned.filter(choice => choice.secondary);
  // Keep the recommended Orchestrator first among unpinned primary profiles.
  primaryUnpinned.sort((a, b) => Number(b.recommended === true) - Number(a.recommended === true));
  return [...plain, ...pinnedChoices, ...primaryUnpinned, ...secondaryUnpinned, ...others];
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
