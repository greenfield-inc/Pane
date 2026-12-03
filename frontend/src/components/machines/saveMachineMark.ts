import { useConfigStore } from '../../stores/configStore';
import { showActionError } from '../../stores/errorStore';
import { createMarkSaver, type MarkChange } from './machineMarkSaves';

// One queue for every editor: they all write the same machineMarks map.
const queueMarkSave = createMarkSaver({
  read: () => useConfigStore.getState().config?.machineMarks,
  write: async (machineMarks) => { await useConfigStore.getState().updateConfig({ machineMarks }); },
});

/** Saves one machine's mark on this computer, after any save still in flight; an empty override goes back to automatic. */
export async function saveMark(key: string, change: MarkChange): Promise<void> {
  try {
    await queueMarkSave(key, change);
  } catch (cause) {
    showActionError('Could not save the machine mark', cause instanceof Error ? cause.message : 'The config file could not be written. Nothing changed; try again.');
  }
}
