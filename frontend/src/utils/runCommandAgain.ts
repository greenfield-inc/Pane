import { commandOf, type ToolPanel } from '../../../shared/types/panels';
import { showActionError } from '../stores/errorStore';

/**
 * Run again on a finished `runpane run` tab: the host starts its command another time in the same
 * tab. It names the run it was pressed for, so a request that arrives twice runs the command once.
 */
export async function runCommandAgain(panel: ToolPanel): Promise<void> {
  try {
    await window.electronAPI.invoke('runpane:panels:run-again', { panelId: panel.id, startedAt: commandOf(panel)?.startedAt ?? null });
  } catch (error) {
    showActionError('Could not run the command again', error);
  }
}
