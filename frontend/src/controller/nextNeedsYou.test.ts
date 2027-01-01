// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { useAttentionInboxStore } from '../stores/attentionInboxStore';
import { usePanelStore } from '../stores/panelStore';
import { useSessionStore } from '../stores/sessionStore';
import { openNextNeedsYou } from './nextNeedsYou';

it('opens a Pane whose agent waits while the inbox is off', () => {
  const open = vi.fn(async () => {});
  useAttentionInboxStore.setState({ enabled: false, members: new Set(), marks: {} });
  usePanelStore.setState({ agentStatus: { tab: 'blocked' }, agentStatusSession: { tab: 'waiting' } });
  useSessionStore.setState({ setActiveSession: open, sessions: ['idle', 'waiting'].map(id => ({
    id, name: id, worktreePath: `/w/${id}`, prompt: '', status: 'running', createdAt: '', output: [], jsonMessages: [],
  })) });
  expect(openNextNeedsYou()).toBe(true);
  expect(open).toHaveBeenCalledWith('waiting');

  usePanelStore.setState({ agentStatus: { tab: 'working' } });
  expect(openNextNeedsYou()).toBe(false);
});
