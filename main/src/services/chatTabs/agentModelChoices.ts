import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import { arrangeComposerControls } from '../../../../shared/chatComposerControls';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import type { AgentModelChoices } from '../../../../shared/types/chatTab';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';

const control = boundary.object({
  id: boundary.string,
  name: boundary.string,
  category: boundary.optional(boundary.string),
  currentValue: boundary.string,
  options: boundary.array(boundary.object({ value: boundary.string, name: boundary.string })),
});
const schema = boundary.record(boundary.object({ model: control, efforts: boundary.record(control) }));

/**
 * What a picker needs: the choices, and the value the chat that offered them last was on. New Session
 * shows that value (for effort, and for the model when the agent's own model isn't among the choices)
 * and sends it as the Session's choice, so the label is what starts (#1990 review).
 */
function stored(option: AgentChatConfigOption): AgentChatConfigOption {
  const kept: AgentChatConfigOption = { id: option.id, name: option.name, currentValue: option.currentValue, options: option.options.map(({ value, name }) => ({ value, name })) };
  if (option.category) kept.category = option.category;
  return kept;
}

/**
 * The model and effort choices each agent's chat offered last, so the New Session page can offer the
 * same ones before that Session's agent has started (T-203). Effort is kept per model, because an
 * agent may offer other efforts (or none) for another model. One small file; a lost write only means
 * New Session shows the model without a picker until a chat with that agent starts again.
 */
export class AgentModelChoicesStore {
  private cache?: Record<string, AgentModelChoices>;

  constructor(private readonly file: string) {}

  get(agent: string): AgentModelChoices | undefined {
    return this.all()[agent];
  }

  /** Called with a live chat's controls; writes only when what the agent offers changed. */
  record(agent: string, controls: readonly AgentChatConfigOption[]): void {
    const { model, effort } = arrangeComposerControls(controls);
    if (!model || model.options.length === 0) return;
    const all = this.all();
    const previous = all[agent];
    const efforts: Record<string, AgentChatConfigOption> = {};
    if (previous?.model.id === model.id) Object.assign(efforts, previous.efforts);
    if (effort && effort.options.length > 0) efforts[model.currentValue] = stored(effort);
    else delete efforts[model.currentValue];
    const next: AgentModelChoices = { model: stored(model), efforts };
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
    all[agent] = next;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(`${this.file}.partial`, JSON.stringify(all), { mode: 0o600 });
      renameSync(`${this.file}.partial`, this.file);
    } catch (error) {
      console.warn(`[ChatTabs] ${agent}'s model choices were not saved for New Session: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private all(): Record<string, AgentModelChoices> {
    if (this.cache) return this.cache;
    let read: Record<string, AgentModelChoices> | undefined;
    try { read = decodeOptionalBoundary(JSON.parse(readFileSync(this.file, 'utf8')), schema); }
    catch { read = undefined; }
    this.cache = { ...read };
    return this.cache;
  }
}
