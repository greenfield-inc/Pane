import fs from 'fs';
import os from 'os';
import path from 'path';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { ConfigManager } from '../services/configManager';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { OrchestrationSessionStore } from '../services/orchestrationSessionStore';
import type { DatabaseService } from '../database/database';
import type { SessionManager } from '../services/sessionManager';

const INTERRUPTED_CLAUDE = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };

/** A Session as the Sessions store keeps it, with a Claude lead; `extra` marks it archived or moving. */
export function sessionRecord(id: string, name: string, extra: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
  const at = '2026-12-11T09:00:00.000Z';
  return {
    id,
    name,
    agent: 'claude',
    internalSessionId: `__orchestration_session_${id}__terminal__`,
    panelIds: { claude: `${id}-claude`, codex: `${id}-codex`, cursor: `${id}-cursor`, opencode: `${id}-opencode`, pi: `${id}-pi`, agy: `${id}-agy` },
    goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], associations: [],
    activity: [{ id: `${id}-created`, kind: 'created', message: 'Created.', at, source: 'user' }],
    revision: 1, createdAt: at, updatedAt: at,
    ...extra,
  };
}

/** The Session's hidden owner Pane, interrupted with its Claude lead tab interrupted. */
export function interruptedOwner(db: DatabaseService, record: OrchestrationSessionRecord, folder: string): void {
  const id = record.internalSessionId;
  db.createSession({ id, name: 'Session: Old name', initial_prompt: '', worktree_name: id, worktree_path: folder, tool_type: 'none', is_hidden: true });
  db.updateSession(id, { status: 'interrupted' });
  db.createPanel({ id: record.panelIds.claude, sessionId: id, type: 'terminal', title: `${record.name} · Claude`, state: { customState: INTERRUPTED_CLAUDE } });
}

/** A real Sessions manager over a store file holding `records`; it starts nothing. */
export function sessionsOver(sessionManager: SessionManager, records: OrchestrationSessionRecord[]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-session-owners-'));
  const store = new OrchestrationSessionStore(path.join(directory, 'orchestration-sessions.json'));
  store.write({ version: 1, sessions: records });
  const config: Partial<ConfigManager> = {};
  // SAFETY: Constructing the manager and reading the store's resumable owners never reach the config.
  const configManager = config as ConfigManager;
  return { manager: new OrchestrationSessionManager(configManager, sessionManager, undefined, undefined, undefined, store), directory };
}
