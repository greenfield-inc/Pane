import { describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { PANE_ONE_TIME_PROMPT_OPENING } from '@shared/types/paneChat';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { MachineCommand } from '@/daemon/machines';

import type { PickedFile } from '../upload/pickFiles';
import { createSession, sessionRequests, type CreatedSession } from './createSession';

const pdf: PickedFile = { uri: 'file:///spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 2048, md5: '', isImage: false, read: async () => '' };
const zip: PickedFile = { ...pdf, uri: 'file:///site.zip', name: 'site.zip', mimeType: 'application/zip' };
const image = { key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: 'AAAA' };

function run(overrides: Partial<Parameters<typeof createSession>[0]> = {}, panelType = 'chat') {
  // SAFETY: createSession reads only the panel and the Session's id.
  const view = { session: { id: 'session-1' }, panel: { id: 'panel-1', type: panelType, sessionId: 'pane-1' } } as unknown as CreatedSession;
  const create = vi.fn(async () => view);
  const upload = vi.fn(async (_paneId: string, file: PickedFile) => `/files/${file.name}`);
  const send = vi.fn(async () => undefined);
  const keepDraft = vi.fn();
  return { create, upload, send, keepDraft, result: createSession({ input: { agent: 'claude' }, name: '', defaultName: 'Session 3', text: '', images: [], files: [], operationId: 'op', create, upload, send, keepDraft, ...overrides }) };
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
    expect(keepDraft).toHaveBeenCalledWith('panel-1', { text: 'Match this', images: [image], files: [], uploads: [] });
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

  it('copies the files to the new Session\'s Pane, then sends their paths with the text and images', async () => {
    const { create, upload, send, keepDraft, result } = run({ text: ' Build this ', images: [image], files: [pdf, zip] });
    await expect(result).resolves.not.toHaveProperty('notSent');
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ openingPrompt: expect.anything() }));
    expect(upload.mock.calls).toEqual([['pane-1', pdf], ['pane-1', zip]]);
    expect(send).toHaveBeenCalledExactlyOnceWith('panel-1', { operationId: 'op', text: 'Build this\n/files/spec.pdf\n/files/site.zip', images: [{ mimeType: 'image/png', data: 'AAAA' }] });
    expect(keepDraft).not.toHaveBeenCalled();
  });

  it('hands the chat what was copied and what was not when a file fails, and sends nothing', async () => {
    const upload = vi.fn(async (_paneId: string, file: PickedFile) => { if (file === zip) throw new Error('No space left.'); return '/files/spec.pdf'; });
    const { send, keepDraft, result } = run({ text: 'Build this', files: [pdf, zip], upload });
    expect((await result).notSent).toContain('wasn\'t sent: No space left. It is waiting, unsent');
    expect(send).not.toHaveBeenCalled();
    expect(keepDraft).toHaveBeenCalledExactlyOnceWith('panel-1', { text: 'Build this', images: [], files: [{ name: 'spec.pdf', mimeType: 'application/pdf', size: 2048, path: '/files/spec.pdf' }], uploads: [zip] });
  });

  it('copies nothing for a Session that opened in a terminal', async () => {
    const { upload, result } = run({ files: [pdf] }, 'terminal');
    expect((await result).notSent).toContain('takes no attachments');
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('sessionRequests', () => {
  const requests = (command: MachineCommand, leave = new AbortController()) => ({
    leave, onCopying: vi.fn<(progress: string) => void>(),
    make(onCopying: (progress: string) => void) {
      // SAFETY: only the upload runs here, and `command` alone answers it.
      return sessionRequests({ command, profile: {} as RemotePaneConnectionProfile, name: 'Mac mini', attempt: { id: 'attempt-1' }, timeoutMs: 1, onCopying, leave: leave.signal, before: undefined, send: command, whenConnected: undefined });
    },
  });

  it('copies a file under its own name, and says how far it has got', async () => {
    const asked: [string, unknown][] = [];
    // SAFETY: a stand-in for the computer's own answers.
    const command = (async (_machine: unknown, channel: string, [first]: unknown[]) => {
      asked.push([channel, first]);
      return { 'terminal:upload-start': { receivedBytes: 0 }, 'terminal:upload-chunk': { receivedBytes: 2048 }, 'terminal:upload-commit': { filePath: '/files/1/spec.pdf' } }[channel];
    }) as MachineCommand;
    const { make, onCopying } = requests(command);
    await expect(make(onCopying).upload('pane-1', pdf)).resolves.toBe('/files/1/spec.pdf');
    expect(asked[0]).toEqual(['terminal:upload-start', expect.objectContaining({ sessionId: 'pane-1', fileName: 'spec.pdf', keepName: true })]);
    expect(onCopying.mock.calls.flat()).toEqual(['Copying spec.pdf to Mac mini · 0%', 'Copying spec.pdf to Mac mini · 100%']);
  });

  it('stops waiting at once for a computer that does not answer', async () => {
    // SAFETY: as above, for a computer that never answers.
    const { make, onCopying, leave } = requests((() => new Promise(() => undefined)) as MachineCommand);
    const copy = make(onCopying).upload('pane-1', pdf);
    leave.abort();
    await expect(copy).rejects.toThrow('its files are still being copied');
  });
});
