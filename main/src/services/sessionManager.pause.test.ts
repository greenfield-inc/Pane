import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { PowerSaveManager } from './powerSaveManager';
import { SessionManager } from './sessionManager';
import { terminalPanelManager } from './terminalPanelManager';
import { panelManager } from '../test/setup';

describe('paused Panes across app restarts', () => {
  it('are left out of the launch Resume dialog and the restart-after-update resume, and still read as paused', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-pause-restart-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    const initializeTerminal = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockResolvedValue(undefined);
    try {
      db.initialize();
      const project = db.createProject('repo', tempDir);
      const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };
      const paused = { at: '2026-11-04T12:00:00.000Z', by: 'manual' };
      for (const id of ['paused-pane', 'running-pane']) {
        db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
        db.updateSession(id, { status: 'interrupted' });
        db.createPanel({ id: `${id}:claude`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: id === 'paused-pane' ? { ...interrupted, paused } : interrupted } });
      }

      expect(manager.getResumableSessions(project.id).map(session => session.sessionId)).toEqual(['running-pane']);
      panelManager.getPanel.mockImplementation((panelId: string) => db.getPanel(panelId));
      await manager.resumeInterruptedSessions(['paused-pane']);
      expect(initializeTerminal).not.toHaveBeenCalled();
      expect(manager.getSession('paused-pane')?.paused).toEqual(paused);
      expect(manager.getSession('running-pane')?.paused).toBeUndefined();
    } finally {
      initializeTerminal.mockRestore();
      panelManager.getPanel.mockReset();
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('paused marks in a list of Panes', () => {
  it('match each listed Pane, alone or among others, past archived Panes and unreadable tabs', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-pause-list-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    try {
      db.initialize();
      const early = { at: '2026-11-04T12:00:00.000Z', by: 'manual' };
      const late = { at: '2026-11-05T12:00:00.000Z', by: 'manual' };
      const addProject = (name: string, panes: Record<string, Array<typeof early | undefined>>) => {
        const project = db.createProject(name, path.join(tempDir, name));
        for (const [id, tabs] of Object.entries(panes)) {
          db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
          tabs.forEach((paused, index) => db.createPanel({ id: `${id}:${index}`, sessionId: id, type: 'terminal', title: 'Terminal', state: { customState: { paused } } }));
        }
        return project.id;
      };
      const many = addProject('many', { paused: [late, early], partly: [early, undefined], unreadable: [early, early], empty: [], archived: [early] });
      const lone = addProject('lone', { alone: [early] });
      const none = addProject('none', { gone: [early] });
      db.getDb().prepare("UPDATE tool_panels SET state = '{' WHERE id = 'unreadable:1'").run();
      db.archiveSession('archived');
      db.archiveSession('gone');

      const marks = (sessions: ReturnType<typeof manager.getAllSessions>) => Object.fromEntries(sessions.map(session => [session.id, session.paused]));
      const manyMarks = { paused: late, partly: undefined, unreadable: undefined, empty: undefined };
      expect(marks(manager.getSessionsForProject(many))).toStrictEqual(manyMarks);
      expect(marks(manager.getSessionsForProject(lone))).toStrictEqual({ alone: early });
      expect(manager.getSessionsForProject(none)).toEqual([]);
      expect(marks(manager.getAllSessions())).toStrictEqual({ ...manyMarks, alone: early });
    } finally {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Panes resumed after an app restart', () => {
  it('are offered at the next start, and still are when one of their agents did not come back', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resume-failed-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    const initializeTerminal = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async panel => {
      if (panel.id === 'broken') throw new Error('the shell did not start');
    });
    try {
      db.initialize();
      const project = db.createProject('repo', tempDir);
      db.createSession({ id: 'pane', name: 'pane', initial_prompt: '', worktree_name: 'pane', worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
      db.updateSession('pane', { status: 'interrupted' });
      const conversations = { broken: '7d1f0f7a-90c5-4c58-8a5b-0c2d2b6f4e22', working: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11' };
      for (const [id, agentSessionId] of Object.entries(conversations)) {
        db.createPanel({ id, sessionId: 'pane', type: 'terminal', title: 'Claude', state: { customState: { agentType: 'claude', agentSessionId, initialCommand: 'claude', wasInterrupted: true } } });
      }
      panelManager.getPanel.mockImplementation((panelId: string) => db.getPanel(panelId));
      const offered = () => manager.getResumableSessions(project.id).flatMap(session => session.panels.map(panel => [panel.panelId, panel.resumeId]));

      manager.initializeFromDatabase();
      expect(offered()).toEqual(expect.arrayContaining(Object.entries(conversations)));

      expect(await manager.resumeInterruptedSessions(['pane'])).toEqual({ failedSessionIds: ['pane'] });
      expect(initializeTerminal).toHaveBeenCalledTimes(2);
      expect(offered()).toContainEqual(['broken', conversations.broken]);
    } finally {
      initializeTerminal.mockRestore();
      panelManager.getPanel.mockReset();
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('let the computer sleep until their agent works', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resume-awake-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    const agents = new EventEmitter();
    const blocker = { start: vi.fn(() => 42), stop: vi.fn() };
    const config = Object.assign(new EventEmitter(), { getConfig: () => ({}) });
    const powerSource = Object.assign(new EventEmitter(), { isOnBattery: () => false });
    const initializeTerminal = vi.spyOn(terminalPanelManager, 'initializeTerminal').mockResolvedValue(undefined);
    let power: PowerSaveManager | undefined;
    try {
      db.initialize();
      const project = db.createProject('repo', tempDir);
      db.createSession({ id: 'pane', name: 'pane', initial_prompt: '', worktree_name: 'pane', worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
      db.updateSession('pane', { status: 'interrupted' });
      db.createPanel({ id: 'pane:claude', sessionId: 'pane', type: 'terminal', title: 'Claude', state: { customState: { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true } } });
      panelManager.getPanel.mockImplementation((panelId: string) => db.getPanel(panelId));
      power = new PowerSaveManager(config, manager, agents, { blocker, powerSource, helper: null });

      expect(await manager.resumeInterruptedSessions(['pane'])).toEqual({ failedSessionIds: [] });
      expect(initializeTerminal).toHaveBeenCalledTimes(1);
      expect(blocker.start).not.toHaveBeenCalled();

      agents.emit('agent-status', { panelId: 'pane:claude', state: 'working' });
      expect(blocker.start).toHaveBeenCalledTimes(1);
    } finally {
      power?.dispose();
      initializeTerminal.mockRestore();
      panelManager.getPanel.mockReset();
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
