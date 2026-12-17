import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import type { AppServices } from './types';
import { registerUIStateHandlers } from './uiState';

it('round-trips groups through IPC and rejects malformed writes before they reach SQLite', async () => {
  const databaseService = new DatabaseService(':memory:');
  databaseService.initialize();
  try {
    // SAFETY: The group handlers use only the local database and the explicit host argument.
    registerUIStateHandlers({ databaseService } as AppServices);
    const handler = (channel: string) => {
      const registration = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel);
      if (!registration) throw new Error(`Missing IPC handler ${channel}`);
      return registration[1];
    };
    // SAFETY: Neither handler reads the event.
    const event = {} as IpcMainInvokeEvent;
    const read = handler('ui-state:get-project-groups');
    const save = handler('ui-state:save-project-groups');
    const group = { id: 'work', name: 'Work', collapsed: false, color: null, projectIds: [2] };
    const layout = { groups: [group], projectColors: { '2': 'Pink' } };
    await expect(save(event, 'lab', layout)).resolves.toEqual({ success: true });
    await expect(save(event, ' ', layout)).rejects.toThrow(/expected non-empty string.*Next:/);
    await expect(save(event, 'lab', { ...layout, groups: [group, group] }))
      .rejects.toMatchObject({ name: 'Error [PROJECT_GROUPS_SAVE_FAILED]', message: expect.stringContaining('Next:') });
    await expect(read(event, 'lab')).resolves.toEqual({ success: true, data: { layout } });
    await expect(read(event, null)).resolves.toEqual({ success: true, data: { layout: { groups: [], projectColors: {} } } });
    // Simulate another writer repairing the value between the read and the backup.
    databaseService.setUIState('treeView.projectGroups', JSON.stringify(layout));
    vi.spyOn(databaseService, 'getUIState').mockReturnValueOnce('older malformed layout');
    await expect(read(event, null)).rejects.toMatchObject({ name: 'Error [PROJECT_GROUPS_CHANGED]', message: expect.stringContaining('Retry') });
    await expect(read(event, null)).resolves.toEqual({ success: true, data: { layout } });
    databaseService.setUIState('treeView.projectGroups', 'bad');
    await expect(read(event, null)).resolves.toMatchObject({
      success: true, data: { layout: { groups: [], projectColors: {} }, recovery: expect.stringContaining('treeView.unreadableProjectGroups.') },
    });
    await expect(read(event, null)).resolves.toEqual({ success: true, data: { layout: { groups: [], projectColors: {} } } });
    await expect(read(event, ' ')).rejects.toMatchObject({ name: 'Error [PROJECT_GROUPS_READ_FAILED]', message: expect.stringContaining('Retry') });
  } finally {
    databaseService.close();
  }
});
