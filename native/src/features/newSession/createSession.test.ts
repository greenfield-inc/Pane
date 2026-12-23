import { describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { PANE_ONE_TIME_PROMPT_OPENING } from '@shared/types/paneChat';

import { createSession, type CreatedSession } from './createSession';

const image = { key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: 'AAAA' };

function run(overrides: Partial<Parameters<typeof createSession>[0]> = {}, panelType = 'chat') {
  // SAFETY: createSession reads only the panel and the Session id.
  const view = { session: { id: 'session-1' }, panel: { id: 'panel-1', type: panelType } } as unknown as CreatedSession;
  const create = vi.fn(async () => view);
  const send = vi.fn(async () => undefined);
  const keepDraft = vi.fn();
  return { create, send, keepDraft, result: createSession({ input: { agent: 'claude' }, name: '', defaultName: 'Session 3', text: '', images: [], operationId: 'op', create, send, keepDraft, ...overrides }) };
}

describe('createSession', () => {
  it('sends text with the create, and lets the agent name an unnamed Session', async () => {
    const { create, send, result } = run({ text: '  Fix the header \n' });
    await expect(result).resolves.not.toHaveProperty('notSent');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude', name: 'Session 3', nameFromFirstMessage: true }));
    const [input] = create.mock.calls[0] as unknown as [{ openingPrompt: string }];
    expect(input.openingPrompt.startsWith(PANE_ONE_TIME_PROMPT_OPENING)).toBe(true);
    expect(input.openingPrompt.endsWith('Fix the header')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('creates with no message at all, under the name typed', async () => {
    const { create, send, result } = run({ name: ' Checkout ' });
    await result;
    expect(create).toHaveBeenCalledWith({ agent: 'claude', name: 'Checkout', nameFromFirstMessage: false });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a message with images through the new chat, once', async () => {
    const { create, send, keepDraft, result } = run({ text: 'Match this', images: [image] });
    await result;
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ openingPrompt: expect.anything() }));
    expect(send).toHaveBeenCalledExactlyOnceWith('panel-1', { operationId: 'op', text: 'Match this', images: [{ mimeType: 'image/png', data: 'AAAA' }] });
    expect(keepDraft).not.toHaveBeenCalled();
  });

  it('rejects when the create fails, with nothing sent', async () => {
    const { send, keepDraft, result } = run({ text: 'Hi', images: [image], create: async () => { throw new Error('Claude isn\'t installed'); } });
    await expect(result).rejects.toThrow('Claude isn\'t installed');
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).not.toHaveBeenCalled();
  });

  it('puts a message that failed, unsent, in the Session\'s chat', async () => {
    const { keepDraft, result } = run({ text: 'Match this', images: [image], send: async () => { throw new Error('The agent stopped.'); } });
    const { notSent } = await result;
    expect(keepDraft).toHaveBeenCalledWith('panel-1', { text: 'Match this', images: [image] });
    expect(notSent).toContain('wasn\'t sent: The agent stopped. It is waiting, unsent');
  });

  it('says a message with no reply may have arrived', async () => {
    const { keepDraft, result } = run({ images: [image], send: async () => { throw new RemoteUnconfirmedResultError('lost'); } });
    expect((await result).notSent).toContain('may have arrived');
    expect(keepDraft).toHaveBeenCalled();
  });

  it('shows the words when the Session opened in a terminal, which has no box to keep them', async () => {
    const { send, keepDraft, result } = run({ text: 'Match this', images: [image] }, 'terminal');
    expect((await result).notSent).toContain('Send it from the Session: Match this');
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).not.toHaveBeenCalled();
  });
});
