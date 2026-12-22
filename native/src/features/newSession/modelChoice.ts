import { agentConfig, agentLabel } from '@shared/agents';
import { triggerLabels, type ComposerControls } from '@shared/chatComposerControls';
import { modelDisplayName, type SessionChoice } from '@shared/newSession/sessionChoices';
import type { AgentChatConfigOption } from '@shared/types/agentChat';
import type { AgentFarmProfileEntry, AgentFarmProfileVariant } from '@shared/types/agentFarmProfiles';
import type { OrchestrationSessionCreateInput, SessionRuntimes } from '@shared/types/orchestrationSession';

import type { MachineRead } from './sessionOptions';

/** What this phone last picked: model and effort by agent, variant by profile (`plugin/profile`). */
export interface RememberedChoices {
  models?: Readonly<Record<string, { model?: string; effort?: string }>>;
  variants?: Readonly<Record<string, string>>;
}

type ChoiceInput = Partial<Pick<OrchestrationSessionCreateInput, 'agent' | 'agentProfile' | 'model' | 'effort'>>;

/**
 * The model chip in New Session's box, and what it adds to the create:
 * - `agent`: Claude or Codex on their own. `controls` are Model and Effort as the Session's chat shows
 *   them, each on its current pick; absent when they can't be picked here, and `note` says why.
 * - `variants`: a profile with variants, each with its own agent and model.
 * - `fixed`: a profile's one model, shown as text.
 * - `none`: an agent that brings no model of its own (Cursor, OpenCode…), or a profile still being read.
 */
export type ModelChoice =
  | { kind: 'agent'; label: string; controls?: ComposerControls; note?: string; input: ChoiceInput }
  | { kind: 'variants'; label: string; variants: readonly AgentFarmProfileVariant[]; selected: string; input: ChoiceInput }
  | { kind: 'fixed'; label: string; input: ChoiceInput }
  | { kind: 'none'; input: ChoiceInput };

export function modelChoice({ to, profiles, runtimes, inChat, machineName, remembered }: {
  to: SessionChoice;
  profiles: readonly AgentFarmProfileEntry[];
  runtimes: MachineRead<SessionRuntimes>;
  /** The Session opens in a chat (`opensInChat`): not in WSL, with chat tabs on, and on the agent's own launch. */
  inChat: boolean;
  machineName: string;
  remembered: RememberedChoices;
}): ModelChoice {
  if (to.profileRef) {
    const entry = profiles.find(candidate => candidate.ref === to.profileRef);
    const variants = entry?.variants ?? [];
    if (entry && variants.length > 1) {
      const fallback = variants.find(variant => variant.name === entry.defaultVariant) ?? variants[0];
      const picked = variants.find(variant => variant.name === remembered.variants?.[entry.ref]) ?? fallback;
      // Another variant may run another agent: the profile names it.
      const input = picked === fallback ? {} : { agent: undefined, agentProfile: `${entry.ref}:${picked.name}` };
      return { kind: 'variants', label: variantLabel(picked), variants, selected: picked.name, input };
    }
    const only = variants[0] ?? (entry?.model ? { name: '', model: entry.model, effort: entry.effort } : undefined);
    return only ? { kind: 'fixed', label: variantLabel(only), input: {} } : { kind: 'none', input: {} };
  }
  const defaultModel = agentConfig(to.agent)?.chat?.profileModel;
  if (!defaultModel) return { kind: 'none', input: {} };
  const agent = agentLabel(to.agent);
  const defaultLabel = modelDisplayName(defaultModel);
  const stays = `This Session starts with ${defaultLabel}; change it in the Session’s chat once it opens.`;
  const unpicked = (note: string): ModelChoice => ({ kind: 'agent', label: defaultLabel, note, input: {} });
  if (runtimes === 'loading') return unpicked(`Reading ${machineName}’s models…`);
  const read = typeof runtimes === 'object' ? runtimes.data : undefined;
  if (!read?.chatChoices) return unpicked(`Update Pane on ${machineName} to pick the model here. ${stays}`);
  if (!inChat) return unpicked(`This Session starts in a terminal on ${machineName} (its launch command, WSL, or chat tabs off), where Pane can’t set its model. ${stays}`);
  const offered = read.chatChoices[to.agent];
  if (!offered?.model && !offered?.effort) return unpicked(`Pane lists ${agent}’s models once a ${agent} chat has run on ${machineName}. ${stays}`);
  const wanted = remembered.models?.[to.agent] ?? {};
  const model = chosen(offered.model, wanted.model);
  const effort = chosen(offered.effort, wanted.effort);
  const controls: ComposerControls = {
    // Unpicked, the agent's own default is checked, never the model the computer's last chat used.
    ...(offered.model && { model: { ...offered.model, currentValue: model ?? defaultValue(offered.model, defaultModel) } }),
    // "Default" sends no effort: the agent's own, for a model that offers different ones.
    ...(offered.effort && { effort: { ...offered.effort, currentValue: effort ?? '', options: [{ value: '', name: 'Default' }, ...offered.effort.options] } }),
    more: [],
  };
  const labels = triggerLabels({ model: model ? controls.model : undefined, effort: effort ? controls.effort : undefined, more: [] });
  return {
    kind: 'agent', controls,
    label: [labels.model ?? defaultLabel, labels.effort].filter(Boolean).join(' · '),
    input: { ...(model && { model }), ...(effort && { effort }) },
  };
}

/** The remembered value when this computer offers it. */
function chosen(control: AgentChatConfigOption | undefined, value: string | undefined): string | undefined {
  return value !== undefined && control?.options.some(option => option.value === value) ? value : undefined;
}

/** The choice that leaves the agent on its own model: "Default", or the model Pane's plain profile names, by id or as shown. */
function defaultValue(control: AgentChatConfigOption, defaultModel: string): string {
  const shown = modelDisplayName(defaultModel);
  const named = (option: { value: string; name: string }) => option.value === defaultModel || option.name.replace(/\s*\((recommended|default)\)\s*$/i, '') === shown;
  return (control.options.find(option => option.value === 'default') ?? control.options.find(named))?.value ?? '';
}

export function variantLabel({ model, effort }: Pick<AgentFarmProfileVariant, 'model' | 'effort'>): string {
  return [modelDisplayName(model), effort && effort.charAt(0).toUpperCase() + effort.slice(1)].filter(Boolean).join(' · ');
}
