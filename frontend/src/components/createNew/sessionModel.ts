import type { ComposerControls } from '../../../../shared/chatComposerControls';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import type { AgentModelChoices } from '../../../../shared/types/chatTab';
import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import { modelDisplayName } from '../../utils/sessionChoices';

/** A model and effort picked on New Session (T-203): option values, as the agent's chat names them. */
export interface ModelPick {
  model?: string;
  effort?: string;
}

const KEY_PREFIX = 'pane.new.model.';
const pickSchema: BoundarySchema<ModelPick> = boundary.object({ model: boundary.optional(boundary.nonEmptyString), effort: boundary.optional(boundary.nonEmptyString) });

/** The model and effort the last Session for this agent was created with here, if they were picked. */
export function rememberedModelPick(agent: string): ModelPick | undefined {
  try {
    const raw = window.localStorage.getItem(`${KEY_PREFIX}${agent}`);
    if (!raw) return undefined;
    const pick = decodeOptionalBoundary(JSON.parse(raw), pickSchema);
    return pick?.model || pick?.effort ? pick : undefined;
  } catch {
    return undefined;
  }
}

export function rememberModelPick(agent: string, pick: ModelPick): void {
  try {
    window.localStorage.setItem(`${KEY_PREFIX}${agent}`, JSON.stringify(pick));
  } catch {
    // Without storage, New Session starts on the agent's own model next time.
  }
}

const offers = (control: AgentChatConfigOption | undefined, value: string | undefined): value is string =>
  !!control && value !== undefined && control.options.some(option => option.value === value);

/**
 * The model a plain Session starts on when nothing is picked: the agent's Agent Farm model
 * (`chat.profileModel`), matched to the chat's option by value or by its display name.
 */
function defaultModel(model: AgentChatConfigOption, profileModel: string | undefined): string {
  if (profileModel) {
    const shown = modelDisplayName(profileModel).toLowerCase();
    const match = model.options.find(option => option.value === profileModel)
      ?? model.options.find(option => option.name.toLowerCase() === shown)
      ?? model.options.find(option => option.name.toLowerCase().startsWith(`${shown} `));
    if (match) return match.value;
  }
  return model.currentValue;
}

/**
 * The model menu's settings for New Session: the chat's own model and effort settings, as the agent
 * last offered them, set to the pick. The effort follows the model, since another model may offer
 * other efforts or none.
 */
export function pickerControls(choices: AgentModelChoices, pick: ModelPick | undefined, profileModel?: string): ComposerControls {
  const modelValue = offers(choices.model, pick?.model) ? pick.model : defaultModel(choices.model, profileModel);
  const model: AgentChatConfigOption = { ...choices.model, currentValue: modelValue };
  const efforts = choices.efforts[modelValue];
  const effort = efforts ? { ...efforts, currentValue: offers(efforts, pick?.effort) ? pick.effort : efforts.currentValue } : undefined;
  return effort ? { model, effort, more: [] } : { model, more: [] };
}

/** The pick after the menu changed one setting; changing the model keeps the effort only if the new model offers it. */
export function changePick(controls: ComposerControls, id: string, value: string, choices: AgentModelChoices): ModelPick {
  const model = controls.model?.id === id ? value : controls.model?.currentValue;
  const effort = controls.effort?.id === id ? value : controls.effort?.currentValue;
  const efforts = model ? choices.efforts[model] : undefined;
  const pick: ModelPick = {};
  if (model) pick.model = model;
  if (offers(efforts, effort)) pick.effort = effort;
  return pick;
}
