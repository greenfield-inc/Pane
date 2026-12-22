import { Shield, ShieldOff } from 'lucide-react';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';
import { choiceName, isRiskyMode, paneFullAccessOn, type ComposerControls } from '../../../../shared/chatComposerControls';

/**
 * Show a non-default mode beside the actions menu. A mode that never asks (D-267)
 * and Pane's own Full access always get an amber shield, even without a mode list.
 */
export function ChatModeChip({ controls, disabled, onOpen }: {
  controls: ComposerControls;
  disabled: boolean;
  onOpen: () => void;
}) {
  const control = controls.mode;
  const risky = isRiskyMode(control) ? control : paneFullAccessOn(controls.more);
  if (!control?.options.length) {
    if (!risky) return null;
    const label = `${risky === control ? 'Permissions' : risky.name}: ${choiceName(risky)}`;
    return <span role="img" aria-label={label} title={label} className="chat-risk"><ShieldOff aria-hidden /></span>;
  }
  if (!risky && control.currentValue === 'default') return null;
  const label = `${control.name}: ${choiceName(control)}`;
  return <span className="chat-anchor chat-anchor-mode">
    <ComposerTooltip content={label}>
      <button type="button" disabled={disabled} aria-label={label} aria-haspopup="dialog" onClick={onOpen}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); onOpen(); } }}
        className="chat-chip chat-mode" data-tone={risky ? 'warning' : undefined}>
        {risky ? <ShieldOff className="chat-chip-icon" aria-hidden /> : <Shield className="chat-chip-icon" aria-hidden />}
        <span className="chat-chip-label">{choiceName(control)}</span>
      </button>
    </ComposerTooltip>
  </span>;
}
