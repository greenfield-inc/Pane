import { describe, expect, it, vi } from 'vitest';

import { UploadRefusedError } from '@shared/chunkedUpload';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { PANE_ONE_TIME_PROMPT_OPENING } from '@shared/types/paneChat';

import type { PickedFile } from '../upload/pickFiles';
import { createSession, type CreatedSession } from './createSession';

const image = { key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: 'AAAA' };
const file = (name: string): PickedFile => ({ uri: `file:///${name}`, name, mimeType: 'application/zip', size: 3, md5: '', isImage: false, read: async () => '' });
const inChat = (name: string) => ({ key: `/files/${name}`, name, size: 3, mimeType: 'application/zip', path: `/files/${name}` });

function run(overrides: Partial<Parameters<typeof createSession>[0]> = {}, panelType = 'chat') {
  // SAFETY: createSession reads only the panel and the Session id.
  const view = { session: { id: 'session-1' }, panel: { id: 'panel-1', sessionId: 'pane-1', type: panelType } } as unknown as CreatedSession;
  const create = vi.fn(async () => view);
  const send = vi.fn(async () => undefined);
  const copy = vi.fn(async (_pane: string, { name }: PickedFile) => `/files/${name}`);
  const keepDraft = vi.fn();
  return { create, copy, send, keepDraft, result: createSession({ input: { agent: 'claude' }, name: '', defaultName: 'Session 3', text: '', images: [], files: [], operationId: 'op', create, copy, send, keepDraft, ...overrides }) };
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

  it('copies files into the new Session\'s Pane, then sends the message once with their paths', async () => {
    const { create, copy, send, result } = run({ text: ' Read these ', images: [image], files: [file('a.zip'), file('b.zip')] });
    await expect(result).resolves.not.toHaveProperty('notSent');
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ openingPrompt: expect.anything() }));
    expect(copy.mock.calls.map(([pane, { name }]) => [pane, name])).toEqual([['pane-1', 'a.zip'], ['pane-1', 'b.zip']]);
    expect(send).toHaveBeenCalledExactlyOnceWith('panel-1', { operationId: 'op', text: 'Read these\n/files/a.zip\n/files/b.zip', images: [{ mimeType: 'image/png', data: 'AAAA' }] });
  });

  it('holds the message back when a file is refused, names it, and keeps the rest in the chat', async () => {
    const copy = async (_pane: string, { name }: PickedFile) => {
      if (name === 'big.zip') throw new UploadRefusedError('File too large for the free space on this computer.');
      return `/files/${name}`;
    };
    const { send, keepDraft, result } = run({ text: 'Read these', images: [image], files: [file('big.zip'), file('b.zip')], copy });
    expect((await result).notSent).toContain('big.zip could not be copied (File too large for the free space on this computer). The rest is waiting, unsent');
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).toHaveBeenCalledExactlyOnceWith('panel-1', { text: 'Read these', images: [image], files: [inChat('b.zip')] });
  });

  it('stops at a lost computer, and names every file that is not there', async () => {
    const copy = vi.fn(async () => { throw new Error('the computer stopped answering'); });
    const { send, result } = run({ files: [file('a.zip'), file('b.zip')], copy });
    expect((await result).notSent).toContain('a.zip could not be copied (the computer stopped answering); b.zip was not copied');
    expect(copy).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps copied files as files, not as words, when the message itself fails', async () => {
    const { keepDraft, result } = run({ text: 'Read this', files: [file('a.zip')], send: async () => { throw new Error('The agent stopped.'); } });
    await result;
    expect(keepDraft).toHaveBeenCalledWith('panel-1', { text: 'Read this', images: [], files: [inChat('a.zip')] });
  });

  it('hands a message with no reply to the chat as the same request, as it may have arrived', async () => {
    const { keepDraft, result } = run({ images: [image], send: async () => { throw new RemoteUnconfirmedResultError('lost'); } });
    expect((await result).notSent).toContain('may have arrived');
    expect(keepDraft).toHaveBeenCalledExactlyOnceWith('panel-1', { images: [], unconfirmed: { operationId: 'op', text: '', images: [{ mimeType: 'image/png', data: 'AAAA' }] } });
  });

  it('shows the words when the Session opened in a terminal, which has no box to keep them', async () => {
    const { send, keepDraft, result } = run({ text: 'Match this', images: [image] }, 'terminal');
    expect((await result).notSent).toContain('Send it from the Session: Match this');
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).not.toHaveBeenCalled();
  });
});
