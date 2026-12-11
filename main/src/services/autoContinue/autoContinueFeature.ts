import { hasReadableComposer } from '../agents/agentScreenSignature';
import { autoContinueEnabled } from '../../../../shared/autoContinue';
import type { AppConfig } from '../../types/config';

type TabType = 'terminal' | 'chat';

/** What the switch reads from the running Pane. */
interface AutoContinueSource {
  config(): Pick<AppConfig, 'autoContinueSessions' | 'usePtyHost' | 'chatTabsEnabled'> | undefined;
  tabType(panelId: string): TabType | undefined;
}

let source: AutoContinueSource = { config: () => undefined, tabType: () => undefined };

/** Startup points the switch at the live config and tabs once; until then (and in tests that don't) it reads as off. */
export function readAutoContinueFrom(next: AutoContinueSource): void {
  source = next;
}

/** The switch, for the guides Pane writes for every Session on this computer. */
export function autoContinueOn(): boolean {
  return source.config() !== undefined && autoContinueEnabled(source.config());
}

/** Whether Pane starts this orchestrator tab's next turn: the switch is on, and Pane can type there. */
export function autoContinuesTab(panelId: string, agent: string): boolean {
  return autoContinueOn() && paneTypesInto(panelId, agent);
}

/**
 * Whether Pane can type messages into this orchestrator tab. Pane can't name what runs in a Windows,
 * WSL or isolated PTY host terminal, so it never types into one (F-7) and its orchestrator keeps its
 * own watch. Draft PR #1946 lifts that. In a terminal it must also read the agent's input box before
 * each Enter (hasReadableComposer).
 */
export function paneTypesInto(panelId: string, agent: string): boolean {
  const config = source.config();
  const type = source.tabType(panelId) ?? (config?.chatTabsEnabled ? 'chat' : 'terminal');
  return type === 'chat' || (process.platform !== 'win32' && config?.usePtyHost !== true && hasReadableComposer(agent));
}
