import type { ModelMenu } from '../../../../shared/newSession/modelPick';
import { AgentChatConfiguration } from '../agentChat/AgentChatConfiguration';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';

/** A new Session's model: the chat composer's own menu, or plain text where it can't be picked. */
export function SessionModelMenu({ menu, disabled, onPick }: { menu: ModelMenu; disabled: boolean; onPick: (model: string) => void }) {
  if ('controls' in menu) return <AgentChatConfiguration controls={menu.controls} disabled={disabled} configure={(_id, model) => onPick(model)} />;
  return (
    <ComposerTooltip content={menu.note}>
      <span data-testid="create-new-model" className="chat-chip chat-model cursor-help">
        <span className="chat-model-name">{menu.label}</span>
      </span>
    </ComposerTooltip>
  );
}
