import type { OrchestrationSessionCreateInput } from '@shared/types/orchestrationSession';
import type { PaneChatAgent } from '@shared/types/paneChat';

/**
 * What New's Session form sends. A blank name takes the machine's next free name; what the
 * Session is for travels as its `goal`, the field the desktop dialog's "What is this Session
 * for?" fills, and is left out when blank.
 */
export function sessionCreateInput({ name, purpose, agent, defaultName }: {
  name: string;
  purpose: string;
  agent: PaneChatAgent;
  defaultName: string;
}): OrchestrationSessionCreateInput {
  const goal = purpose.trim();
  return { name: name.trim() || defaultName, agent, ...(goal ? { goal } : {}) };
}

/** The collapsed Advanced row's word for the agent: "Claude · default". */
export function agentChoice(label: string, isDefault: boolean): string {
  return isDefault ? `${label} · default` : label;
}
