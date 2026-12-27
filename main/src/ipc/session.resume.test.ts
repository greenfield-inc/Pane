import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalPanelState } from '../../../shared/types/panels';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { databaseService as db } from '../services/database';
import { takeUpdateRestoreResult } from '../services/restartToUpdate/restartToUpdate';
import { writeRestoreNote } from '../services/restartToUpdate/restoreNote';
import { SessionManager } from '../services/sessionManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { getAppDirectory } from '../utils/appDirectory';
import { registerSessionHandlers } from './session';
import type { AppServices } from './types';

const directory = getAppDirectory();
const conversation = '7d1f0f7a-90c5-4c58-8a5b-0c2d2b6f4e22';
const paused = { at: '2026-11-04T12:00:00.000Z', by: 'manual' } as const;

function interruptedPane(id: string, projectId: number | null = null) {
  db.createSession({
    id, name: id, initial_prompt: '', worktree_name: id, worktree_path: path.join(directory, id),
    project_id: projectId, is_hidden: projectId === null, tool_type: 'none',
  });
  db.updateSession(id, { status: 'interrupted' });
}

function tab(sessionId: string, id: string, state: TerminalPanelState = {}) {
  db.createPanel({
    id, sessionId, type: 'terminal', title: id,
    state: { customState: { initialCommand: 'codex', agentType: 'codex', wasInterrupted: true, ...state } },
  });
}

function host(ownerIds: string[]) {
  const sessionManager = new SessionManager(db);
  const services = {
    databaseService: db, sessionManager, archiveProgressManager: new ArchiveProgressManager(),
    orchestrationSessionManager: { ownerPaneIds: () => ownerIds },
  };
  const registry = new PaneCommandRegistry();
  // SAFETY: Only the resume handlers run. The registry handles IPC and the Session store supplies owner ids.
  registerSessionHandlers({ handle: vi.fn() } as never, services as AppServices, registry);
  const launch = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockResolvedValue(undefined);
  return { services, registry, launch };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const pane of db.getAllSessions(undefined, { includeHidden: true })) db.archiveSession(pane.id);
});

describe('Session terminal recovery', () => {
  it('offers a Session without an active project and launches only the tab with a saved conversation', async () => {
    const owner = '__orchestration_session_demo__terminal__';
    const state = { orchestrationSessionId: '__orchestration_session_demo__', orchestrationWorkspace: directory };
    interruptedPane(owner);
    tab(owner, 'lead', { ...state, agentSessionId: conversation });
    tab(owner, 'paused', { ...state, agentSessionId: 'another', paused });
    tab(owner, 'unreported', state);
    tab(owner, 'stopped', { ...state, agentSessionId: 'old', wasInterrupted: false });
    interruptedPane('unrelated');
    tab('unrelated', 'hidden');
    const { registry, launch } = host([owner]);

    expect(await registry.invoke('sessions:get-resumable')).toEqual({
      success: true,
      data: [{ sessionId: owner, sessionName: owner, panels: [{ panelId: 'lead', panelType: 'terminal', resumeId: conversation }] }],
    });
    expect(await registry.invoke('sessions:resume-interrupted', [[owner]])).toEqual({ success: true });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0][0]).toMatchObject({ id: 'lead', state: { customState: { ...state, agentSessionId: conversation } } });
    expect(await registry.invoke('sessions:get-resumable')).toEqual({ success: true, data: [] });
  });

  it('offers the active project once, restores all projects once after an update and offers a failed Session again', async () => {
    const active = db.createProject('active', path.join(directory, 'active'));
    const other = db.createProject('other', path.join(directory, 'other'));
    interruptedPane('worker', active.id);
    tab('worker', 'active-tab');
    interruptedPane('shared', active.id);
    tab('shared', 'shared-tab');
    interruptedPane('elsewhere', other.id);
    tab('elsewhere', 'other-tab');
    interruptedPane('owner');
    tab('owner', 'orchestrator', { orchestrationSessionId: 'session', agentSessionId: conversation });
    interruptedPane('sleeping');
    tab('sleeping', 'paused-tab', { paused, agentSessionId: 'sleeping' });
    const { services, registry, launch } = host(['shared', 'owner', 'owner', 'sleeping']);
    services.sessionManager.setActiveProject(active);
    launch.mockImplementation(async panel => {
      if (panel.id === 'orchestrator') throw new Error('Shell unavailable');
    });

    const prompt = await registry.invoke('sessions:get-resumable');
    expect(prompt).toMatchObject({ success: true, data: expect.arrayContaining([
      expect.objectContaining({ sessionId: 'worker' }),
      expect.objectContaining({ sessionId: 'shared' }),
      expect.objectContaining({ sessionId: 'owner' }),
    ]) });
    expect(prompt).toMatchObject({ data: { length: 3 } });

    writeRestoreNote(directory, { source: 'toast', fromVersion: '2.4.276', toVersion: '2.4.277', navigation: null });
    expect(await takeUpdateRestoreResult(services)).toMatchObject({ panesRestored: 3, panesFailed: 1 });
    expect(await takeUpdateRestoreResult(services)).toBeNull();
    expect(launch.mock.calls.map(([panel]) => panel.id).sort()).toEqual(['active-tab', 'orchestrator', 'other-tab', 'shared-tab']);
    expect(await registry.invoke('sessions:get-resumable')).toMatchObject({ success: true, data: [{ sessionId: 'owner' }] });
  });
});
