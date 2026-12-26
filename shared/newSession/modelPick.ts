import { agentConfig, agentLabel, agentTerminalCommand, isConfiguredAgent } from '../agents';
import type { ComposerControls } from '../chatComposerControls';
import type { AgentChatConfigOption } from '../types/agentChat';
import { opensInChat, type FirstMessageTarget } from './firstMessageDelivery';
import { modelDisplayName } from './sessionChoices';

/** The rules of New Session's model menu, shared by the desktop and the phone. */

/** The picked value when this computer offers it. */
export function chosenValue(control: AgentChatConfigOption | undefined, value: string | undefined): string | undefined {
  return value !== undefined && control?.options.some(option => option.value === value) ? value : undefined;
}

/** The choice that leaves the agent on its own model: "Default", or the model Pane's plain profile names, by id or as shown. */
export function defaultModelValue(control: AgentChatConfigOption, defaultModel: string): string {
  const shown = modelDisplayName(defaultModel);
  const named = (option: { value: string; name: string }) => option.value === defaultModel || option.name.replace(/\s*\((recommended|default)\)\s*$/i, '') === shown;
  return (control.options.find(option => option.value === 'default') ?? control.options.find(named))?.value ?? '';
}

/** A desktop dialog's model menu: `controls` for the composer's own menu, or `label` alone with the reason in `note`. */
export type ModelMenu = { controls: ComposerControls; /** What the create sends; absent until one is picked. */ model?: string } | { label: string; note: string };

/**
 * The model menu for the Session `target` describes, with `picked` the model chosen for its agent since
 * the dialog opened. A profile and a launch command bring their own model. Undefined for an agent
 * whose model Pane doesn't know.
 */
export function modelMenu(target: FirstMessageTarget, picked: string | undefined): ModelMenu | undefined {
  if (target.profile) return { label: 'Set by profile', note: 'The profile picks its own model.' };
  const defaultModel = agentConfig(target.agent)?.chat?.profileModel;
  if (!defaultModel || !isConfiguredAgent(target.agent)) return undefined;
  const command = target.launchCommand.trim();
  if ((command && command !== agentTerminalCommand(target.agent)) || (target.customResume && !opensInChat(target))) {
    return { label: 'Set by launch command', note: 'The launch command picks the model. Change it where you set the launch command.' };
  }
  const label = modelDisplayName(defaultModel);
  if (target.runtimes === null) return { label, note: `Reading ${target.machineName}'s models…` };
  if (!target.runtimes.chatChoices) return { label, note: `Update Pane on ${target.machineName} to pick the model here.` };
  const offered = target.runtimes.chatChoices[target.agent]?.model;
  if (!offered?.options.length) return { label, note: `Pane can list the models once a ${agentLabel(target.agent)} chat has run on ${target.machineName}. Until then, name one in the launch command.` };
  const model = chosenValue(offered, picked);
  const currentValue = model ?? defaultModelValue(offered, defaultModel);
  // With no default among them, one says so, and picking nothing keeps the agent's own.
  const options = currentValue ? offered.options : [{ value: '', name: 'Default' }, ...offered.options];
  return { controls: { model: { ...offered, options, currentValue }, more: [] }, ...(model && { model }) };
}
