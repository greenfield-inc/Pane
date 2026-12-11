import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager, type SessionOwnerPane } from './sessionManager';
import { terminalPanelManager } from './terminalPanelManager';
import { panelManager } from './panelManager';

const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };
const LIVE = '__orchestration_session_live__terminal__';
const ARCHIVED = '__orchestration_session_archived__terminal__';
const DISMISSED = '__orchestration_session_dismissed__terminal__';
const lead = (paneId: string) => `${paneId}_claude`;

let tempDir: string;
let db: DatabaseService;
let manager: SessionManager;
let projectId: number;

const ownerRow = (id: string, folder = tempDir) => {
  // The row keeps the name the Session had when it was created.
  db.createSession({ id, name: 'Session: Old name', initial_prompt: '', worktree_name: id, worktree_path: folder, tool_type: 'none', is_hidden: true });
  db.updateSession(id, { status: 'interrupted' });
  db.createPanel({ id: lead(id), sessionId: id, type: 'terminal', title: 'Lead · Claude', state: { customState: interrupted } });
};

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-owner-resume-'));
  db = new DatabaseService(path.join(tempDir, 'sessions.db'));
  manager = new SessionManager(db);
  db.initialize();
  projectId = db.createProject('repo', tempDir).id;
  db.createSession({ id: 'repo-pane', name: 'repo-pane', initial_prompt: '', worktree_name: 'repo-pane', worktree_path: tempDir, project_id: projectId, tool_type: 'none' });
  db.updateSession('repo-pane', { status: 'interrupted' });
  db.createPanel({ id: 'repo-pane:claude', sessionId: 'repo-pane', type: 'terminal', title: 'Claude', state: { customState: interrupted } });
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('Session orchestrator tabs across app restarts', () => {
  it('are offered for resume by their owner Pane, which has no project, and only for Sessions that are not archived', async () => {
    for (const id of [LIVE, ARCHIVED, DISMISSED]) ownerRow(id);
    await manager.dismissInterruptedSessions([DISMISSED]);

    // The archived Session is not among the live owners the Sessions store names.
    const liveOwners: SessionOwnerPane[] = [
      { paneId: LIVE, name: 'Pane development', leadPanelId: lead(LIVE) },
      { paneId: DISMISSED, name: 'Dismissed', leadPanelId: lead(DISMISSED) },
    ];
    expect(manager.getResumableSessionOwners(() => liveOwners)).toEqual([{
      sessionId: LIVE,
      sessionName: 'Session: Pane development',
      panels: [{ panelId: lead(LIVE), panelType: 'terminal', resumeId: interrupted.agentSessionId }],
    }]);
    expect(manager.getResumableSessions(projectId).map(session => session.sessionId)).toEqual(['repo-pane']);
  });

  it('are left out, and nothing else is, when the Sessions store cannot be read', () => {
    ownerRow(LIVE);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manager.getResumableSessionOwners(() => { throw new Error('Unable to read orchestration Session store: EBUSY'); })).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EBUSY'));
    expect(manager.getResumableSessions(projectId).map(session => session.sessionId)).toEqual(['repo-pane']);
  });

  it('offer only the Session\'s lead tab, not a tab left from the agent it used before', () => {
    ownerRow(LIVE);
    db.createPanel({ id: `${LIVE}_codex`, sessionId: LIVE, type: 'terminal', title: 'Lead · Codex', state: { customState: { ...interrupted, agentType: 'codex', initialCommand: 'codex', agentSessionId: '1d5d2f3e-4b1b-4e8e-9c4a-2f8f5b8a1d22' } } });

    const offered = manager.getResumableSessionOwners(() => [{ paneId: LIVE, name: 'Lead', leadPanelId: lead(LIVE) }]);
    expect(offered.flatMap(session => session.panels.map(panel => panel.panelId))).toEqual([lead(LIVE)]);
  });
});

describe('resuming Session orchestrator tabs', () => {
  const launched: Array<{ panelId: string; cwd: string }> = [];

  beforeEach(() => {
    launched.length = 0;
    vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async (panel, cwd) => { launched.push({ panelId: panel.id, cwd }); });
    vi.spyOn(panelManager, 'getPanel').mockImplementation((panelId: string) => db.getPanel(panelId));
    vi.spyOn(panelManager, 'updatePanel').mockImplementation(async (panelId, update) => { db.updatePanel(panelId, update); });
  });

  it('launches the lead tab on its conversation in the Session folder, and the owner is no longer interrupted', async () => {
    const folder = path.join(tempDir, 'sessions', 'live');
    ownerRow(LIVE, folder);
    db.createPanel({ id: `${LIVE}_codex`, sessionId: LIVE, type: 'terminal', title: 'Lead · Codex', state: { customState: { ...interrupted, agentType: 'codex', initialCommand: 'codex' } } });

    const result = await manager.resumeInterruptedSessions(['repo-pane', LIVE], () => [{ paneId: LIVE, name: 'Lead', leadPanelId: lead(LIVE) }]);

    expect(result.failedSessionIds).toEqual([]);
    expect(launched).toEqual([{ panelId: 'repo-pane:claude', cwd: tempDir }, { panelId: lead(LIVE), cwd: folder }]);
    expect(db.getPanel(lead(LIVE))?.state.customState).toMatchObject({ agentSessionId: interrupted.agentSessionId, hasClaudeSessionId: true });
    expect(db.getSession(LIVE)?.status).not.toBe('interrupted');
  });

  it('skips a Session archived or moved after the Resume dialog listed it', async () => {
    ownerRow(LIVE);

    const result = await manager.resumeInterruptedSessions(['repo-pane', LIVE], () => []);

    expect(result.failedSessionIds).toEqual([]);
    expect(launched.map(launch => launch.panelId)).toEqual(['repo-pane:claude']);
    expect(db.getSession(LIVE)?.status).toBe('interrupted');
  });
});
