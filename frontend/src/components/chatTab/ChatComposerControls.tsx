import { Shield, ShieldOff } from 'lucide-react';
import { Dropdown } from '../ui/Dropdown';
import { choiceName, isRiskyMode, paneFullAccessOn, type ComposerControls } from '../../../../shared/chatComposerControls';

/**
 * Show a non-default mode beside the actions menu. A mode that never asks (D-267)
 * and Pane's own Full access always get an amber shield, even without a mode list.
 */
export function ChatModeChip({ controls, phone, disabled, configure }: {
  controls: ComposerControls;
  phone: boolean;
  disabled: boolean;
  configure: (id: string, value: string) => void;
}) {
  const control = controls.mode;
  const risky = isRiskyMode(control) ? control : paneFullAccessOn(controls.more);
  if (!control?.options.length) {
    if (!risky) return null;
    const label = `${risky === control ? 'Permissions' : risky.name}: ${choiceName(risky)}`;
    return <span role="img" aria-label={label} title={label} className="chat-risk"><ShieldOff aria-hidden /></span>;
  }
  if (!risky && control.currentValue === 'default') return null;
  return <Dropdown className="chat-anchor chat-anchor-mode" position="top-right" width="md" selectedId={control.currentValue} selectedMark="check" menuLabel={control.name} itemClassName={phone ? 'min-h-11' : undefined}
    items={control.options.map(option => ({ id: option.value, label: option.name, onClick: () => { if (option.value !== control.currentValue) configure(control.id, option.value); } }))}
    trigger={<button type="button" disabled={disabled} title={`${control.name}: ${choiceName(control)}`} className="chat-chip chat-mode" data-tone={risky ? 'warning' : undefined}>
      {risky ? <ShieldOff className="chat-chip-icon" aria-hidden /> : <Shield className="chat-chip-icon" aria-hidden />}
      <span className="sr-only">{control.name}: {choiceName(control)}</span><span className="chat-chip-label" aria-hidden>{choiceName(control)}</span>
    </button>} />;
}
