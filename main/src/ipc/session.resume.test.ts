import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalPanelState } from '../../../shared/types/panels';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { ConfigManager } from '../services/configManager';
import { databaseService as db } from '../services/database';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { OrchestrationSessionStore } from '../services/orchestrationSessionStore';
import { panelManager } from '../services/panelManager';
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

function host(leads: Record<string, string>) {
  const sessionManager = new SessionManager(db);
  const store = new OrchestrationSessionStore(path.join(directory, 'sessions.json'));
  // SAFETY: Recovery reads only the current agent, its tab, name, owner and availability.
  const sessions = Object.entries(leads).map(([internalSessionId, panelId]) => ({
    id: internalSessionId, internalSessionId, name: 'Planning', agent: 'codex', panelIds: { codex: panelId },
  } as OrchestrationSessionRecord));
  vi.spyOn(store, 'look').mockReturnValue({ version: 1, sessions });
  const services = {
    databaseService: db, sessionManager, archiveProgressManager: new ArchiveProgressManager(),
    orchestrationSessionManager: new OrchestrationSessionManager(new ConfigManager(), sessionManager, undefined, undefined, undefined, store),
  };
  const registry = new PaneCommandRegistry();
  // SAFETY: Only the resume handlers run. The registry handles IPC and the Session store supplies owner ids.
  registerSessionHandlers({ handle: vi.fn() } as never, services as AppServices, registry);
  const launch = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockResolvedValue(undefined);
  return { services, registry, launch, sessions };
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
    tab(owner, 'previous', { ...state, agentSessionId: 'previous-conversation' });
    interruptedPane('unsaved');
    tab('unsaved', 'unreported', state);
    interruptedPane('moving');
    tab('moving', 'moving-tab', { ...state, agentSessionId: 'moving-conversation' });
    interruptedPane('unrelated');
    tab('unrelated', 'hidden');
    const { registry, launch, services } = host({ [owner]: 'lead', unsaved: 'unreported', moving: 'moving-tab' });
    services.orchestrationSessionManager.holdTimersForMove('moving', true);

    expect(await registry.invoke('sessions:get-resumable')).toEqual({
      success: true,
      data: [{ sessionId: owner, sessionName: 'Session: Planning', panels: [{ panelId: 'lead', panelType: 'terminal', resumeId: conversation }] }],
    });
    expect(await registry.invoke('sessions:resume-interrupted', [[owner]])).toEqual({ success: true });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0][0]).toMatchObject({ id: 'lead', state: { customState: { ...state, agentSessionId: conversation } } });
    expect(await registry.invoke('sessions:get-resumable')).toEqual({ success: true, data: [] });
  });

  it('leaves a Session stopped if it was archived while the prompt was open', async () => {
    interruptedPane('archived');
    tab('archived', 'farm', {
      orchestrationSessionId: 'planning', initialCommand: 'agent-farm run greenfield/implementer',
      preserveLaunchCommand: true, agentSessionId: conversation,
    });
    const { registry, launch, sessions } = host({ archived: 'farm' });
    expect(await registry.invoke('sessions:get-resumable')).toMatchObject({ data: [{ sessionId: 'archived' }] });
    sessions[0].archived = true;
    await registry.invoke('sessions:resume-interrupted', [['archived']]);
    expect(launch).not.toHaveBeenCalled();
    expect(db.getSession('archived')?.status).toBe('interrupted');
  });

  it('restores all projects once after an update and lets the user retry a failed Session', async () => {
    const active = db.createProject('active', path.join(directory, 'active'));
    const other = db.createProject('other', path.join(directory, 'other'));
    interruptedPane('worker', active.id);
    tab('worker', 'active-tab');
    tab('worker', 'paused-sibling', { paused });
    interruptedPane('shared', active.id);
    tab('shared', 'shared-tab');
    interruptedPane('elsewhere', other.id);
    tab('elsewhere', 'other-tab');
    interruptedPane('owner');
    tab('owner', 'orchestrator', {
      orchestrationSessionId: 'session', initialCommand: 'opencode', agentType: 'opencode', agentSessionId: 'ses_KeepSaved123',
    });
    interruptedPane('sleeping');
    tab('sleeping', 'paused-tab', { paused, agentSessionId: 'sleeping' });
    const { services, registry, launch } = host({ shared: 'shared-tab', owner: 'orchestrator', sleeping: 'paused-tab' });
    services.sessionManager.setActiveProject(active);
    launch.mockImplementation(async panel => {
      if (panel.id !== 'orchestrator') return;
      // The native launcher saves its conversation before attempting to spawn the PTY.
      await panelManager.updatePanel(panel.id, {
        state: { ...panel.state, customState: { ...panel.state.customState, wasInterrupted: undefined } },
      });
      throw new Error('Shell unavailable');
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
    expect(await registry.invoke('sessions:get-resumable')).toMatchObject({
      success: true, data: [{ sessionId: 'owner', panels: [{ resumeId: 'ses_KeepSaved123' }] }],
    });
    launch.mockReset().mockResolvedValue(undefined);
    expect(await registry.invoke('sessions:resume-interrupted', [['owner']])).toEqual({ success: true });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(db.getSession('owner')?.status).toBe('stopped');
  });
});
