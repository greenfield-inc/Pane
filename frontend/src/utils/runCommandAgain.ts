import { showActionError } from '../stores/errorStore';

/** Run again on a finished `runpane run` tab: the host starts its command another time in the same tab. */
export async function runCommandAgain(panelId: string): Promise<void> {
  try {
    await window.electronAPI.invoke('runpane:panels:run-again', { panelId });
  } catch (error) {
    showActionError('Could not run the command again', error);
  }
}
