import { describe, expect, it } from 'vitest';

import { DEFAULT_PANE_CHAT_AGENT } from '@shared/types/paneChat';

import { agentChoice, promptBlocked, sessionCreateInput } from './createSession';

describe('sessionCreateInput', () => {
  it('creates with the default name and the chosen agent when nothing was typed, as before', () => {
    expect(sessionCreateInput({ name: '', prompt: '  ', agent: DEFAULT_PANE_CHAT_AGENT, defaultName: 'Session 4' }))
      .toEqual({ name: 'Session 4', agent: DEFAULT_PANE_CHAT_AGENT });
  });

  it('sends a typed prompt once as the agent\'s first message, with no goal', () => {
    expect(sessionCreateInput({ name: ' Refunds ', prompt: ' Close the refund backlog.\n', agent: DEFAULT_PANE_CHAT_AGENT, defaultName: 'Session 4' }))
      .toEqual({
        name: 'Refunds',
        agent: DEFAULT_PANE_CHAT_AGENT,
        openingPrompt: "Pane sent this once, with the person's first message from New Session:\n\nClose the refund backlog.",
        // The machine's default custom resume command would start the agent without the prompt.
        customResume: null,
      });
  });

  it('lets the machine name an unnamed Session from its prompt', () => {
    expect(sessionCreateInput({ name: '', prompt: 'Close the refund backlog.', agent: DEFAULT_PANE_CHAT_AGENT, defaultName: 'Session 4' }))
      .toMatchObject({ name: 'Session 4', nameFromFirstMessage: true });
  });
});

describe('agentChoice', () => {
  it('names the agent and says when it is the machine default', () => {
    expect(agentChoice('Claude', true)).toBe('Claude · default');
    expect(agentChoice('Codex', false)).toBe('Codex');
  });
});

describe('promptBlocked', () => {
  const windowsTerminal = { distributions: [], promptAtLaunch: false, chatTabs: false };

  it('lets a prompt through to a chat, to a shell that takes it, and to a machine that does not say', () => {
    expect(promptBlocked({ prompt: 'Fix it', agent: 'claude', runtimes: { distributions: [], promptAtLaunch: false, chatTabs: true }, machine: 'Office PC' })).toBeUndefined();
    expect(promptBlocked({ prompt: 'Fix it', agent: 'claude', runtimes: { distributions: [], promptAtLaunch: true, chatTabs: false }, machine: 'Mac mini' })).toBeUndefined();
    expect(promptBlocked({ prompt: 'Fix it', agent: 'claude', runtimes: undefined, machine: 'Old Mac' })).toBeUndefined();
  });

  it('says why a terminal that cannot take a first message will not get one, and never blocks an empty prompt', () => {
    expect(promptBlocked({ prompt: 'Fix it', agent: 'claude', runtimes: windowsTerminal, machine: 'Office PC' })).toMatch(/Office PC.*can't take a first message/);
    expect(promptBlocked({ prompt: '  ', agent: 'claude', runtimes: windowsTerminal, machine: 'Office PC' })).toBeUndefined();
  });
});
