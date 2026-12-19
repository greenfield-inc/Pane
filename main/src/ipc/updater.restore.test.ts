import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import { DatabaseService } from '../database/database';
import { SessionManager } from '../services/sessionManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { panelManager } from '../services/panelManager';
import { writeRestoreNote } from '../services/restartToUpdate/restoreNote';
import { getAppDirectory } from '../utils/appDirectory';
import { interruptedOwner, sessionRecord, sessionsOver } from '../test/sessionOwnerFixtures';
import type { AppServices } from './types';
import { registerUpdaterHandlers } from './updater';

const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('updater:take-restore-result', () => {
  it('resumes the orchestrators the app\'s Sessions store names', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-updater-restore-'));
    const db = new DatabaseService(path.join(directory, 'sessions.db'));
    db.initialize();
    const sessionManager = new SessionManager(db);
    const live = sessionRecord('live', 'Pane development');
    const archived = sessionRecord('archived', 'Archived', { archived: true });
    const { manager: orchestrationSessionManager, directory: storeDirectory } = sessionsOver(sessionManager, [live, archived]);
    cleanups.push(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); fs.rmSync(storeDirectory, { recursive: true, force: true }); });
    for (const record of [live, archived]) interruptedOwner(db, record, directory);
    const launched: string[] = [];
    vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async panel => { launched.push(panel.id); });
    vi.spyOn(panelManager, 'getPanel').mockImplementation((panelId: string) => db.getPanel(panelId));
    vi.spyOn(panelManager, 'updatePanel').mockImplementation(async (panelId, update) => { db.updatePanel(panelId, update); });

    const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
    const ipcMain: Pick<IpcMain, 'handle'> = { handle: (channel, handler) => { handlers.set(channel, handler); } };
    // SAFETY: The restore handler reads only these services; the other updater handlers are never invoked here.
    const services = { sessionManager, databaseService: db, orchestrationSessionManager } as AppServices;
    // SAFETY: Registration calls only ipcMain.handle.
    registerUpdaterHandlers(ipcMain as IpcMain, services);
    writeRestoreNote(getAppDirectory(), { source: 'pill', fromVersion: '0.0.9', toVersion: '0.1.0', navigation: null });

    // SAFETY: The handler ignores its event argument.
    const result = await handlers.get('updater:take-restore-result')?.({} as Electron.IpcMainInvokeEvent);

    expect(result).toMatchObject({ success: true, data: { panesFailed: 0 } });
    expect(launched).toEqual([live.panelIds.claude]);
  });
});
