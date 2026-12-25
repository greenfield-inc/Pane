import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CONFIGURED_AGENT_IDS } from '../../../../shared/agents';
import {
  ORCHESTRATION_SESSION_STORE_VERSION,
  type OrchestrationSessionRecord,
} from '../../../../shared/types/orchestrationSession';
import type { TerminalPanelState } from '../../../../shared/types/panels';
import { DatabaseService } from '../../database/database';
import { getAppDirectory } from '../../utils/appDirectory';
import { openAppStore } from '../orchestrationSessionStore';
import { SessionManager } from '../sessionManager';
import { takeUpdateRestoreResult } from './restartToUpdate';
import { writeRestoreNote } from './restoreNote';

const HIDDEN_OWNER = '__orchestration_session_release__terminal__';
const resumableState: TerminalPanelState = {
  agentType: 'claude',
  agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11',
  initialCommand: 'claude',
  wasInterrupted: true,
};

function orchestrationRecord(id: string, internalSessionId: string): OrchestrationSessionRecord {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    id,
    name: id,
    archived: false,
    isPinned: false,
    agent: 'claude',
    internalSessionId,
    // SAFETY: built from every configured agent id, so it has exactly the PaneChatAgent keys.
    panelIds: Object.fromEntries(CONFIGURED_AGENT_IDS.map(agent => [agent, `${id}:${agent}`])) as OrchestrationSessionRecord['panelIds'],
    goal: '',
    context: '',
    decisions: [],
    blockers: [],
    nextAction: '',
    evidence: [],
    outputs: [],
    associations: [],
    activity: [{ id: `${id}:created`, kind: 'created', message: 'Created Session.', at: timestamp, source: 'user' }],
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function saveOrchestrator(internalSessionId = HIDDEN_OWNER): void {
  openAppStore().write({
    version: ORCHESTRATION_SESSION_STORE_VERSION,
    sessions: [orchestrationRecord(internalSessionId.replace(/terminal__$/, ''), internalSessionId)],
  });
}

function addSession(db: DatabaseService, directory: string, id: string, projectId: number | null, hidden: boolean): void {
  db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: projectId, tool_type: 'none', is_hidden: hidden });
  db.updateSession(id, { status: 'interrupted' });
  db.createPanel({ id: `${id}:agent`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: resumableState } });
}

/** A fresh launch per case: takeUpdateRestoreResult answers the first caller only. */
async function takeResult(manager: SessionManager, db: DatabaseService) {
  return takeUpdateRestoreResult({ sessionManager: manager, databaseService: db }, { taken: false });
}

async function fixture(run: (db: DatabaseService, manager: SessionManager, directory: string) => Promise<void>): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-session-resume-'));
  const db = new DatabaseService(path.join(directory, 'sessions.db'));
  const manager = new SessionManager(db);
  try {
    db.initialize();
    await run(db, manager, directory);
  } finally {
    await manager.cleanup();
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function noteRestore(): void {
  writeRestoreNote(getAppDirectory(), { source: 'toast', fromVersion: '0.0.1', toVersion: '0.1.0', navigation: null });
}

describe('restart-to-update Pane restoration', () => {
  it('resumes an interrupted Session orchestrator alongside repository Panes', async () => {
    await fixture(async (db, manager, directory) => {
      const project = db.createProject('repo', directory);
      addSession(db, directory, 'project-pane', project.id, false);
      addSession(db, directory, HIDDEN_OWNER, null, true);
      saveOrchestrator();
      const resume = vi.spyOn(manager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [] });
      noteRestore();

      expect(await takeResult(manager, db)).toMatchObject({ source: 'toast', panesFailed: 0, panesRestored: 2 });
      expect(resume).toHaveBeenCalledOnce();
      expect(resume.mock.calls[0][0]).toEqual(['project-pane', HIDDEN_OWNER]);
      expect(new Set(resume.mock.calls[0][0]).size).toBe(2);
      resume.mockRestore();
    });
  });

  it('counts a hidden-orchestrator-only failure as failed and restored as 0, never -1', async () => {
    await fixture(async (db, manager, directory) => {
      addSession(db, directory, HIDDEN_OWNER, null, true);
      saveOrchestrator();
      const resume = vi.spyOn(manager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [HIDDEN_OWNER] });
      noteRestore();

      expect(await takeResult(manager, db)).toMatchObject({ panesFailed: 1, panesRestored: 0 });
      resume.mockRestore();
    });
  });

  it('counts a visible Pane restored when only the hidden orchestrator fails', async () => {
    await fixture(async (db, manager, directory) => {
      const project = db.createProject('repo', directory);
      addSession(db, directory, 'project-pane', project.id, false);
      addSession(db, directory, HIDDEN_OWNER, null, true);
      saveOrchestrator();
      const resume = vi.spyOn(manager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [HIDDEN_OWNER] });
      noteRestore();

      expect(await takeResult(manager, db)).toMatchObject({ panesFailed: 1, panesRestored: 1 });
      resume.mockRestore();
    });
  });

  it('counts a hidden orchestrator that resumes as restored', async () => {
    await fixture(async (db, manager, directory) => {
      addSession(db, directory, HIDDEN_OWNER, null, true);
      saveOrchestrator();
      const resume = vi.spyOn(manager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [] });
      noteRestore();

      expect(await takeResult(manager, db)).toMatchObject({ panesFailed: 0, panesRestored: 1 });
      resume.mockRestore();
    });
  });
});
