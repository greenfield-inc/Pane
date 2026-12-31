import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { PANE_ONE_TIME_PROMPT_OPENING } from '@shared/types/paneChat';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { MachineCommand } from '@/daemon/machines';

import type { PickedFile } from '../upload/pickFiles';
import { createSession, sessionRequests, type CreatedSession } from './createSession';

const image = { key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: 'AAAA' };
const pdf: PickedFile = { uri: 'file:///picker/spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 20, md5: '', isImage: false, read: async () => '' };
const notes: PickedFile = { uri: 'file:///picker/notes.txt', name: 'notes.txt', mimeType: 'text/plain', size: 10, md5: '', isImage: false, read: async () => '' };

function run(overrides: Partial<Parameters<typeof createSession>[0]> = {}, panelType = 'chat') {
  // SAFETY: createSession reads only the panel, the Session id and the host window id.
  const view = { session: { id: 'session-1' }, internalSession: { id: 'pane-1' }, panel: { id: 'panel-1', type: panelType } } as unknown as CreatedSession;
  const create = vi.fn(async () => view);
  const send = vi.fn(async () => undefined);
  const keepDraft = vi.fn();
  const uploadFile = vi.fn(async (paneId: string, file: PickedFile) => `/host/${paneId}/${file.name}`);
  return {
    create, send, keepDraft, uploadFile,
    result: createSession({ input: { agent: 'claude' }, name: '', defaultName: 'Session 3', text: '', images: [], files: [], uploadFile, operationId: 'op', create, send, keepDraft, ...overrides }),
  };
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

  it('uploads attached documents to the Session host window and sends their paths with the text', async () => {
    const { create, send, uploadFile, keepDraft, result } = run({ text: '  Read these \n', files: [pdf, notes] });
    await expect(result).resolves.not.toHaveProperty('notSent');
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ openingPrompt: expect.anything() }));
    expect(uploadFile.mock.calls).toEqual([['pane-1', pdf], ['pane-1', notes]]);
    expect(send).toHaveBeenCalledExactlyOnceWith('panel-1', { operationId: 'op', text: 'Read these\n/host/pane-1/spec.pdf\n/host/pane-1/notes.txt' });
    expect(keepDraft).not.toHaveBeenCalled();
  });

  it('sends file paths alone when no text or images were attached', async () => {
    const { send, result } = run({ files: [pdf] });
    await result;
    expect(send).toHaveBeenCalledExactlyOnceWith('panel-1', { operationId: 'op', text: '/host/pane-1/spec.pdf' });
  });

  it('keeps the text, images and paths already copied when a file fails, and names every file left', async () => {
    const uploadFile = vi.fn(async (paneId: string, file: PickedFile) => {
      if (file.name === 'notes.txt') throw new Error('No room left.');
      return `/host/${paneId}/${file.name}`;
    });
    const zip = { ...pdf, name: 'bundle.zip' };
    const { send, keepDraft, result } = run({ text: 'Read these', images: [image], files: [pdf, notes, zip], uploadFile });
    const { notSent } = await result;
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).toHaveBeenCalledExactlyOnceWith('panel-1', { text: 'Read these\n/host/pane-1/spec.pdf', images: [image] });
    expect(notSent).toBe('The Session was created, but these files weren\'t copied: notes.txt, bundle.zip. No room left. Attach them again in the Session\'s chat, where the rest of your message is waiting, unsent.');
  });

  it('promises no waiting message when files were all of it', async () => {
    const { keepDraft, result } = run({ files: [pdf], uploadFile: async () => { throw new Error('No room left'); } });
    const { notSent } = await result;
    expect(keepDraft).not.toHaveBeenCalled();
    expect(notSent).toBe('The Session was created, but these files weren\'t copied: spec.pdf. No room left. Attach them again in the Session\'s chat.');
  });

  it('keeps the draft text and uploaded paths when sending the first message fails', async () => {
    const { keepDraft, result } = run({ text: 'Read these', files: [pdf], send: async () => { throw new Error('The agent stopped.'); } });
    const { notSent } = await result;
    expect(keepDraft).toHaveBeenCalledWith('panel-1', { text: 'Read these\n/host/pane-1/spec.pdf', images: [] });
    expect(notSent).toContain('wasn\'t sent: The agent stopped. It is waiting, unsent');
  });

  it('uploads files to the host window, then says where they are when the Session opened in a terminal', async () => {
    const { uploadFile, send, keepDraft, result } = run({ text: 'Read these', files: [pdf] }, 'terminal');
    const { notSent } = await result;
    expect(uploadFile).toHaveBeenCalledWith('pane-1', pdf);
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).not.toHaveBeenCalled();
    expect(notSent).toContain('Send it from the Session: Read these\n/host/pane-1/spec.pdf');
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

describe('copying a file to a new Session\'s computer', () => {
  const start = 'terminal:upload-start';
  type Answer = (channel: string) => unknown;
  const mac = { id: 'mac', label: 'Mac', baseUrl: 'https://mac.example.ts.net' } as RemotePaneConnectionProfile;
  /** The computer, and one real upload to it. */
  function upload(answer: Answer, { file = pdf, profile = mac }: { file?: PickedFile; profile?: RemotePaneConnectionProfile } = {}) {
    const calls: { channel: string; args: unknown[] }[] = [];
    // SAFETY: a fake of the one function every command goes through.
    const command = (async (_machine: unknown, channel: string, args: unknown[]) => { calls.push({ channel, args }); return answer(channel); }) as unknown as MachineCommand;
    const requests = sessionRequests({ command, profile, name: 'Mac', attempt: { id: 'attempt-1' }, timeoutMs: 1000, before: undefined, send: command });
    const ended = requests.uploadFile('pane-9', file).then(path => ({ path }), (error: Error) => ({ error: error.message }));
    return { calls, ended };
  }
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('sends it to the Session\'s window under its own name', async () => {
    const { calls, ended } = upload(channel => (channel === 'terminal:upload-commit' ? { filePath: '/host/spec.pdf' } : { receivedBytes: channel === start ? 0 : 20 }));
    await expect(ended).resolves.toEqual({ path: '/host/spec.pdf' });
    expect(calls[0]).toMatchObject({ channel: start, args: [{ sessionId: 'pane-9', fileName: 'spec.pdf', keepName: true, uploadId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/) }] });
  });

  it.each<[string, Answer]>([
    ['never answers', () => new Promise(() => undefined)],
    ['keeps failing', () => { throw new Error('Network request failed'); }],
  ])('gives up on a computer that %s, and names the file', async (_what, answer) => {
    const { ended } = upload(answer);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(ended).resolves.toEqual({ error: 'Mac stopped answering while spec.pdf was being copied' });
  });

  it('keeps going on a slow link while more of the file arrives', async () => {
    let received = 0;
    const { ended } = upload(async channel => {
      if (channel === 'terminal:upload-commit') return { filePath: '/host/spec.pdf' };
      if (channel === start) return { receivedBytes: received };
      await new Promise(resolve => { setTimeout(resolve, 900); });
      received += 5;
      return { receivedBytes: received };
    });
    // 3.6 s in all, past the 1 s one silence may last.
    await vi.advanceTimersByTimeAsync(3700);
    await expect(ended).resolves.toEqual({ path: '/host/spec.pdf' });
  });

  it('ends at once when the phone can\'t read the file or the computer refuses it', async () => {
    const unreadable = upload(() => ({ receivedBytes: 0 }), { file: { ...pdf, read: async () => { throw new Error('ENOENT'); } } });
    await expect(unreadable.ended).resolves.toEqual({ error: expect.stringContaining('spec.pdf could not be read') });
    const refused = upload(() => { throw new Error('File too large for the free space on this computer'); });
    await expect(refused.ended).resolves.toEqual({ error: expect.stringContaining('File too large') });
    expect(refused.calls).toHaveLength(1);
  });

  it('sends nothing to the demo\'s computers', async () => {
    const { calls, ended } = upload(() => undefined, { profile: { ...mac, baseUrl: 'https://studio-mac.demo.invalid' } });
    await expect(ended).resolves.toEqual({ error: 'Sending files needs your computer' });
    expect(calls).toEqual([]);
  });
});
