import { agentConfig } from '@shared/agents';
import type { OrchestrationSessionCreateInput, SessionRuntimes } from '@shared/types/orchestrationSession';
import { newSessionFirstMessagePrompt, type PaneChatAgent } from '@shared/types/paneChat';

/**
 * What New's Session form sends. A blank name takes the machine's next free name. A typed prompt
 * travels as the Session's opening prompt: the machine sends it once as the agent's first message
 * when the agent is ready, and names an unnamed Session from it. A custom resume command starts the
 * agent without that message, so the machine's default one is left out. With no prompt the request
 * is the name and the agent alone.
 */
export function sessionCreateInput({ name, prompt, agent, defaultName }: {
  name: string;
  prompt: string;
  agent: PaneChatAgent;
  defaultName: string;
}): OrchestrationSessionCreateInput {
  const typedName = name.trim();
  const openingPrompt = newSessionFirstMessagePrompt(prompt);
  return {
    name: typedName || defaultName,
    agent,
    ...(openingPrompt ? { openingPrompt, customResume: null, ...(typedName ? {} : { nameFromFirstMessage: true }) } : {}),
  };
}

/** The collapsed Advanced row's word for the agent: "Claude · default". */
export function agentChoice(label: string, isDefault: boolean): string {
  return isDefault ? `${label} · default` : label;
}

/**
 * Why a typed prompt can't go with a Session on that machine, or undefined when it can. A chat
 * takes it, and so does a terminal agent started from a POSIX shell; PowerShell and cmd can't
 * pass it on the launch line. A machine that doesn't say is sent the prompt as before.
 */
export function promptBlocked({ prompt, agent, runtimes, machine }: {
  prompt: string;
  agent: PaneChatAgent;
  runtimes: Partial<SessionRuntimes> | undefined;
  machine: string;
}): string | undefined {
  if (!prompt.trim() || runtimes?.promptAtLaunch !== false) return undefined;
  if (runtimes.chatTabs === true && agentConfig(agent)?.chat) return undefined;
  return `On ${machine} this Session starts in a terminal whose shell (PowerShell or cmd) can't take a first message. Turn on Chat tabs in Settings › AI & Agents on ${machine}, or remove the message.`;
}
