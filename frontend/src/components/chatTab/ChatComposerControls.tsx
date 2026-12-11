import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronDown, Shield, ShieldOff, Sparkles } from 'lucide-react';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { Dropdown } from '../ui/Dropdown';
import { choiceName, isRiskyMode, modelSummary, paneFullAccessOn, triggerLabels, type ComposerControls } from '../../../../shared/chatComposerControls';

type Configure = (id: string, value: string) => void;

/**
 * The setting that lets the agent act without asking right now: a mode that never asks, or
 * Pane's own Full access when it is on. Viewers mark either one the same way.
 */
export function riskySetting(arranged: ComposerControls): AgentChatConfigOption | undefined {
  return isRiskyMode(arranged.mode) ? arranged.mode : paneFullAccessOn(arranged.more);
}

/**
 * The permission mode, a shield and its name, which opens the mode list; amber with an open shield for a
 * mode that never asks (D-267), and while Pane's Full access is on (`risky`). Narrow, only the shield shows.
 * On a phone each choice is a 44px row.
 */
export function ChatModeChip({ control, risky, phone, disabled, configure }: { control: AgentChatConfigOption; risky: boolean; phone: boolean; disabled: boolean; configure: Configure }) {
  return <Dropdown className="chat-anchor chat-anchor-mode" position="top-right" width="md" selectedId={control.currentValue} selectedMark="check" menuLabel={control.name} itemClassName={phone ? 'min-h-11' : undefined}
    items={control.options.map(option => ({ id: option.value, label: option.name, onClick: () => { if (option.value !== control.currentValue) configure(control.id, option.value); } }))}
    trigger={<button type="button" disabled={disabled} title={`${control.name}: ${choiceName(control)}`} className="chat-chip chat-mode" data-tone={risky ? 'warning' : undefined}>
      {risky ? <ShieldOff className="chat-chip-icon" aria-hidden /> : <Shield className="chat-chip-icon" aria-hidden />}
      <span className="sr-only">{control.name}: {choiceName(control)}</span><span className="chat-chip-label" aria-hidden>{choiceName(control)}</span>
    </button>} />;
}

/** Every setting in the model menu is a named field; Tab moves between them and leaves at either edge. */
function stayInFields(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab') return;
  const fields = [...event.currentTarget.querySelectorAll('select:not(:disabled)')];
  const current = fields.findIndex(field => field === document.activeElement);
  const next = current + (event.shiftKey ? -1 : 1);
  if (current >= 0 && next >= 0 && next < fields.length) event.stopPropagation();
}

function Field({ control, disabled, configure }: { control: AgentChatConfigOption; disabled: boolean; configure: Configure }) {
  return <label className="chat-field">
    <span>{control.name}</span>
    <select aria-label={control.name} value={control.currentValue} disabled={disabled} onChange={event => configure(control.id, event.target.value)}
      // The menu moves between items with the arrows; inside a select they pick a choice.
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') event.stopPropagation(); }}>
      {control.options.map(option => <option key={option.value} value={option.value}>{option.name}</option>)}
    </select>
  </label>;
}

/**
 * The model, then its effort muted: "Opus 5.5 Medium", read out as "Model and options: Opus 5.5 · Medium".
 * The chevron says it is a menu, so it stays at every width; in a very narrow box an icon stands in for the names.
 */
function ModelName({ arranged }: { arranged: ComposerControls }) {
  const summary = modelSummary(arranged);
  const { model, effort } = triggerLabels(arranged);
  return <>
    <span className="sr-only">Model and options: {summary}</span>
    <Sparkles className="chat-chip-icon chat-model-icon" aria-hidden />
    {(model || !effort) && <span className="chat-model-name" aria-hidden>{model ?? summary}</span>}
    {effort && <span className="chat-model-effort" aria-hidden>{effort}</span>}
    <ChevronDown className="chat-model-chevron" aria-hidden />
  </>;
}

/**
 * Model and effort on one button; its menu also holds the agent's other settings, each under its own
 * name. The same menu at every width, with taller rows on a phone.
 */
export function ChatModelMenu({ arranged, phone, disabled, configure }: { arranged: ComposerControls; phone: boolean; disabled: boolean; configure: Configure }) {
  const primary = [arranged.model, arranged.effort].flatMap(control => control ? [control] : []);
  if (!primary.length && !arranged.more.length) return null;
  return <Dropdown className="chat-anchor chat-anchor-model" position="top-right" width="auto" items={[]} formLabel="Model and options" menuClassName="chat-model-menu"
    trigger={<button type="button" disabled={disabled} title={modelSummary(arranged)} className="chat-chip chat-model"><ModelName arranged={arranged} /></button>}
    footer={<div className="chat-fields" data-layout={phone ? 'phone' : 'desktop'} onKeyDown={stayInFields}>
      {primary.map(control => <Field key={control.id} control={control} disabled={disabled} configure={configure} />)}
      {!!primary.length && !!arranged.more.length && <hr className="chat-fields-rule" />}
      {arranged.more.map(control => <Field key={control.id} control={control} disabled={disabled} configure={configure} />)}
    </div>} />;
}

/** A composer narrower than this is laid out for a phone (D-118): the PWA on a phone, or a very narrow panel. */
const PHONE_WIDTH = 480;

/** Whether the element is phone-narrow, following its size. */
export function usePhoneWidth(ref: RefObject<HTMLElement | null>): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setPhone(entry.contentRect.width < PHONE_WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return phone;
}

/**
 * An agent may have no mode to show: a setting that lets it act without asking (riskySetting) keeps
 * a small marker so it is never forgotten.
 */
export function ChatRiskyModeMarker({ setting }: { setting: AgentChatConfigOption | undefined }) {
  if (!setting) return null;
  const label = `${isRiskyMode(setting) ? 'Permissions' : setting.name}: ${choiceName(setting)}`;
  return <span role="img" aria-label={label} title={label} className="chat-risk"><ShieldOff aria-hidden /></span>;
}
