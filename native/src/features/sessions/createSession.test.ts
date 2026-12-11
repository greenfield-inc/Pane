import { describe, expect, it } from 'vitest';

import { DEFAULT_PANE_CHAT_AGENT } from '@shared/types/paneChat';

import { agentChoice, sessionCreateInput } from './createSession';

describe('sessionCreateInput', () => {
  it('creates with the default name and the chosen agent when nothing was typed, as before', () => {
    expect(sessionCreateInput({ name: '', purpose: '  ', agent: DEFAULT_PANE_CHAT_AGENT, defaultName: 'Session 4' }))
      .toEqual({ name: 'Session 4', agent: DEFAULT_PANE_CHAT_AGENT });
  });

  it('sends what the Session is for as its goal, as the desktop dialog does', () => {
    expect(sessionCreateInput({ name: ' Refunds ', purpose: ' Close the refund backlog.\n', agent: DEFAULT_PANE_CHAT_AGENT, defaultName: 'Session 4' }))
      .toEqual({ name: 'Refunds', agent: DEFAULT_PANE_CHAT_AGENT, goal: 'Close the refund backlog.' });
  });
});

describe('agentChoice', () => {
  it('names the agent and says when it is the machine default', () => {
    expect(agentChoice('Claude', true)).toBe('Claude · default');
    expect(agentChoice('Codex', false)).toBe('Codex');
  });
});
