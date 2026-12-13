import { useEffect, useState, type RefObject } from 'react';
import { Shield, ShieldOff } from 'lucide-react';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { Dropdown } from '../ui/Dropdown';
import { choiceName, isRiskyMode, paneFullAccessOn, type ComposerControls } from '../../../../shared/chatComposerControls';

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
