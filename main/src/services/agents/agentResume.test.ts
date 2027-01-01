import { createHash } from 'crypto';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { getAppDirectory } from '../../utils/appDirectory';
import { resolveResumeId } from './agentResume';

const PANEL_ID = '11111111-1111-4111-8111-111111111111';
const CAPTURED_ID = '7403f755-6758-40d3-bb69-2cd356dd9bf0';
const OPENCODE_SESSION_ID = 'ses_123ABCxyz';

describe('resolveResumeId', () => {
  it('skips Session launches that would ignore the recorded conversation', () => {
    const state = { orchestrationSessionId: 'session', agentSessionId: CAPTURED_ID };
    expect(resolveResumeId('codex', PANEL_ID, { ...state, initialCommand: 'codex resume --last' })).toBeUndefined();
    expect(resolveResumeId('codex', PANEL_ID, { ...state, initialCommand: 'bash -lc codex', preserveLaunchCommand: true })).toBeUndefined();
    expect(resolveResumeId('claude', PANEL_ID, { ...state, initialCommand: 'claude --continue' })).toBeUndefined();
    expect(resolveResumeId('cursor', PANEL_ID, { ...state, initialCommand: 'agent --resume other' })).toBeUndefined();
    expect(resolveResumeId('opencode', PANEL_ID, {
      ...state, initialCommand: 'opencode', agentSessionId: 'ses_ba586d4622f44c55b6f595aec9b95fb7',
    })).toBeUndefined();
  });

  it('prefers the saved Claude ID and retains the legacy panel ID fallback', () => {
    expect(resolveResumeId('claude', PANEL_ID, {})).toBe(PANEL_ID);
    expect(resolveResumeId('claude', PANEL_ID, { agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
  });

  it('resumes Codex by captured session id, falling back to the interactive picker', () => {
    expect(resolveResumeId('codex', PANEL_ID, { agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('codex', PANEL_ID, {})).toBe('interactive');
  });

  it('resumes Cursor by captured chat id, falling back to the latest chat', () => {
    expect(resolveResumeId('cursor', PANEL_ID, { agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('cursor', PANEL_ID, {})).toBe('latest');
  });

  it('resumes OpenCode only with a valid captured session id', () => {
    expect(resolveResumeId('opencode', PANEL_ID, { agentSessionId: OPENCODE_SESSION_ID })).toBe(OPENCODE_SESSION_ID);
    expect(resolveResumeId('opencode', PANEL_ID, {})).toBeUndefined();
    expect(resolveResumeId('opencode', PANEL_ID, { agentSessionId: 'malformed' })).toBeUndefined();
    expect(resolveResumeId('opencode', PANEL_ID, { agentSessionId: 'latest' })).toBeUndefined();
    expect(resolveResumeId('opencode', PANEL_ID, { agentSessionId: 'interactive' })).toBeUndefined();
    expect(resolveResumeId('opencode', PANEL_ID, { agentSessionId: PANEL_ID })).toBeUndefined();
  });

  it('resumes Pi only with the session id Pane gave it', () => {
    expect(resolveResumeId('pi', PANEL_ID, { agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('pi', PANEL_ID, {})).toBeUndefined();
    expect(resolveResumeId('pi', PANEL_ID, { agentSessionId: '-not-a-pi-id' })).toBeUndefined();
  });

  it('resumes Antigravity only with a captured conversation UUID', () => {
    expect(resolveResumeId('agy', PANEL_ID, { agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('agy', PANEL_ID, {})).toBeUndefined();
    expect(resolveResumeId('agy', PANEL_ID, { agentSessionId: 'latest' })).toBeUndefined();
    expect(resolveResumeId('agy', PANEL_ID, { agentSessionId: 'not-a-uuid' })).toBeUndefined();
  });

  it('recovers an Antigravity conversation UUID from the panel log file when state was not yet saved', () => {
    const logDir = path.join(getAppDirectory(), 'agent-id-logs');
    const logFile = path.join(logDir, `${createHash('sha256').update(PANEL_ID).digest('hex').slice(0, 32)}.log`);
    mkdirSync(logDir, { recursive: true });
    writeFileSync(logFile, `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${CAPTURED_ID} (backend=BACKEND_TYPE_UNSPECIFIED)\n`);
    try {
      expect(resolveResumeId('agy', PANEL_ID, { initialCommand: 'agy --dangerously-skip-permissions' })).toBe(CAPTURED_ID);
      expect(resolveResumeId('agy', PANEL_ID, {})).toBeUndefined();
      expect(resolveResumeId('agy', PANEL_ID, { initialCommand: 'agy --continue' })).toBeUndefined();
      expect(resolveResumeId('agy', PANEL_ID, { initialCommand: 'agy', launchMode: 'wrapped' })).toBeUndefined();
      expect(resolveResumeId('agy', PANEL_ID, { initialCommand: 'agy', preserveLaunchCommand: true })).toBeUndefined();
      expect(resolveResumeId('agy', PANEL_ID, { initialCommand: 'agy', sshHost: 'box' })).toBeUndefined();
    } finally {
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  it('resumes custom CLIs only with a recorded ID', () => {
    const customResume = { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' } as const;
    expect(resolveResumeId(undefined, PANEL_ID, { customResume, agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('claude', PANEL_ID, { customResume })).toBeUndefined();
  });

  it('resumes a recognized Agent Farm command like a reported custom resume', () => {
    const initialCommand = 'agent-farm run greenfield/implementer';
    expect(resolveResumeId(undefined, PANEL_ID, { initialCommand, agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    expect(resolveResumeId('claude', PANEL_ID, { initialCommand, agentSessionId: CAPTURED_ID })).toBe(CAPTURED_ID);
    // Without a reported ID there is nothing to resume, not Claude's panel-id fallback.
    expect(resolveResumeId('claude', PANEL_ID, { initialCommand })).toBeUndefined();
  });

  it('returns undefined for unknown agents', () => {
    expect(resolveResumeId(undefined, PANEL_ID, {})).toBeUndefined();
  });
});
