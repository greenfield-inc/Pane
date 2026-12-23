import { getChatTabManager } from '../chatTabs';
import { logsManager } from '../panels/logPanel/logsManager';
import { terminalPanelManager } from '../terminalPanelManager';
import type { RunningWork } from './quitController';

/**
 * What ends with Pane, in every place Pane starts programs: terminals, chat tabs and run scripts.
 * The quit question and the overnight update both ask here, and the shutdown in index.ts stops the
 * same three.
 */
export async function readRunningWork(): Promise<RunningWork> {
  const terminals = await terminalPanelManager.countRunning();
  return {
    agents: terminals.agents + getChatTabManager().runningPanelIds().length,
    programs: terminals.programs + logsManager.runningCount(),
  };
}
