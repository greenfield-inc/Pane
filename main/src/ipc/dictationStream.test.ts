import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { desktopDictationStreamHost, registerDictationStreamHandlers, type DictationStreamHost } from './dictationStream';

const KEY = 'test-key-0123456789abcdef';
type Sent = [channel: string, streamId: string, text?: string];

const servers: WebSocketServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    for (const socket of server.clients) socket.terminate();
    server.close(() => resolve());
  })));
});

/** A stand-in for Deepgram (or another computer's voice stream) that records what reaches it. */
async function farEnd(refuseWith?: number) {
  const received: Array<{ text: string; isBinary: boolean; authorization?: string }> = [];
  const requestUrls: string[] = [];
  let closed = false;
  const server = new WebSocketServer({
    port: 0,
    verifyClient: (_info, done) => (refuseWith ? done(false, refuseWith, 'refused') : done(true)),
  });
  servers.push(server);
  server.on('connection', (socket, request) => {
    requestUrls.push(request.url ?? '');
    socket.on('message', (data, isBinary) => {
      received.push({ text: data.toString(), isBinary, authorization: request.headers.authorization });
      if (!isBinary) socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'hello there' }] } }));
    });
    socket.once('close', () => { closed = true; });
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  // SAFETY: a TCP server that is listening reports an AddressInfo.
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, received, requestUrls, isClosed: () => closed, server };
}

function makeWindow() {
  const sent: Sent[] = [];
  const listeners = new Map<string, () => void>();
  return {
    sent,
    send: (channel: string, streamId: string | number, text?: string | number) => { sent.push(text === undefined ? [channel, String(streamId)] : [channel, String(streamId), String(text)]); },
    isDestroyed: () => false,
    on: (event: string, listener: () => void) => { listeners.set(event, listener); },
    /** The window closed ('destroyed'), reloaded ('did-navigate') or lost its renderer ('render-process-gone'). */
    emit: (event: 'destroyed' | 'did-navigate' | 'render-process-gone') => listeners.get(event)?.(),
  };
}
type TestWindow = ReturnType<typeof makeWindow>;
type Frame = string | Uint8Array | ArrayBuffer;

/** The handlers as one window reaches them, with what main sent back to that window. */
function desktop(host: Partial<DictationStreamHost>) {
  let openStream: (event: { sender: TestWindow }) => Promise<string> = () => Promise.reject(new Error('not registered'));
  const listeners = new Map<string, (event: { sender: TestWindow }, streamId: string, data: Frame) => void>();
  registerDictationStreamHandlers({
    handle: (_channel, listener) => { openStream = listener; },
    on: (channel, listener) => { listeners.set(channel, listener); },
  }, { deepgramApiKey: () => KEY, dictationLanguage: () => 'multi', remoteHost: () => null, ...host });
  const window = makeWindow();
  return {
    window,
    otherWindow: makeWindow(),
    channels: [...listeners.keys()],
    open: () => openStream({ sender: window }),
    send: (from: TestWindow, streamId: string, data: Frame) => listeners.get('dictation-stream:send')?.({ sender: from }, streamId, data),
    close: (from: TestWindow, streamId: string) => listeners.get('dictation-stream:close')?.({ sender: from }, streamId, ''),
  };
}

describe('the desktop dictation stream', () => {
  it("sends the window's audio to Deepgram with the saved key and the transcript back, without a token", async () => {
    const deepgram = await farEnd();
    const { window, open, send } = desktop({ deepgramListenEndpoint: deepgram.url });
    const streamId = await open();

    send(window, streamId, new Uint8Array([1, 2, 3]));
    send(window, streamId, JSON.stringify({ type: 'Finalize' }));

    await vi.waitFor(() => expect(window.sent).toHaveLength(1));
    expect(window.sent[0]).toEqual(['dictation-stream:message', streamId, expect.stringContaining('hello there')]);
    expect(deepgram.received).toEqual([
      { text: '\u0001\u0002\u0003', isBinary: true, authorization: `Token ${KEY}` },
      { text: '{"type":"Finalize"}', isBinary: false, authorization: `Token ${KEY}` },
    ]);
  });

  it("closes Deepgram's connection when the window stops, and tells the window when Deepgram closes first", async () => {
    const deepgram = await farEnd();
    const { window, open, close } = desktop({ deepgramListenEndpoint: deepgram.url });
    const first = await open();
    close(window, first);
    await vi.waitFor(() => expect(deepgram.isClosed()).toBe(true));
    expect(window.sent).toEqual([]);

    const second = await open();
    for (const socket of deepgram.server.clients) socket.close();
    await vi.waitFor(() => expect(window.sent).toEqual([['dictation-stream:closed', second]]));
  });

  it("closes a window's streams when the window goes away, and takes nothing from another window", async () => {
    const deepgram = await farEnd();
    const { window, otherWindow, open, send, close } = desktop({ deepgramListenEndpoint: deepgram.url });
    const streamId = await open();
    send(otherWindow, streamId, 'not mine');
    close(otherWindow, streamId);
    send(window, streamId, 'mine');
    await vi.waitFor(() => expect(deepgram.received.map(frame => frame.text)).toEqual(['mine']));
    window.emit('destroyed');
    await vi.waitFor(() => expect(deepgram.isClosed()).toBe(true));
  });

  it.each(['did-navigate', 'render-process-gone'] as const)("closes a window's stream when the window reports %s", async (event) => {
    const deepgram = await farEnd();
    const { window, open } = desktop({ deepgramListenEndpoint: deepgram.url });
    await open();
    window.emit(event);
    await vi.waitFor(() => expect(deepgram.isClosed()).toBe(true));
  });

  it('gives a window one stream at a time: opening another ends the one before', async () => {
    const deepgram = await farEnd();
    const { window, open, send } = desktop({ deepgramListenEndpoint: deepgram.url });
    const first = await open();
    const second = await open();
    await vi.waitFor(() => expect(deepgram.server.clients.size).toBe(1));
    send(window, first, 'to the ended stream');
    send(window, second, 'to the open stream');
    await vi.waitFor(() => expect(deepgram.received.map(frame => frame.text)).toEqual(['to the open stream']));
  });

  it('passes on the reason and then the close when the far end fails after the stream opened, keeping the words already sent', async () => {
    const deepgram = await farEnd();
    const { window, open, send } = desktop({ deepgramListenEndpoint: deepgram.url });
    const streamId = await open();
    send(window, streamId, JSON.stringify({ type: 'KeepAlive' }));
    await vi.waitFor(() => expect(window.sent).toHaveLength(1));
    // The network drops: the socket ends without a close frame.
    for (const socket of deepgram.server.clients) socket.terminate();
    await vi.waitFor(() => expect(window.sent.at(-1)).toEqual(['dictation-stream:closed', streamId]));
    expect(window.sent[0]).toEqual(['dictation-stream:message', streamId, expect.stringContaining('hello there')]);
  });

  it('never sends the key to the window, in a frame or in a refusal', async () => {
    const deepgram = await farEnd();
    const working = desktop({ deepgramListenEndpoint: deepgram.url });
    const streamId = await working.open();
    working.send(working.window, streamId, JSON.stringify({ type: 'Finalize' }));
    await vi.waitFor(() => expect(working.window.sent).toHaveLength(1));
    const refusing = await farEnd(401);
    const refused = await desktop({ deepgramListenEndpoint: refusing.url }).open().then(() => null, (error: Error) => error);
    expect(JSON.stringify([working.window.sent, streamId, refused?.name, refused?.message])).not.toContain(KEY);
  });

  it('says a failed connection as a full sentence with a next step', async () => {
    // Nothing listens on this port, so the connection is refused.
    const closed = await farEnd();
    const url = closed.url;
    await new Promise<void>(resolve => closed.server.close(() => resolve()));
    await expect(desktop({ deepgramListenEndpoint: url }).open()).rejects.toMatchObject({
      name: 'Error [ERR_VOICE_UPSTREAM]',
      message: expect.stringMatching(/^Deepgram streaming connection failed: .+[^.]\. Nothing was recorded\. Next: Check the network, then try again\.$/),
    });
  });

  it.each([
    [401, 'ERR_VOICE_KEY_REJECTED', /Deepgram rejected the key saved on this computer \(HTTP 401\).*Settings › Integrations.*Nothing was recorded\./],
    [403, 'ERR_VOICE_KEY_REJECTED', /HTTP 403/],
    [500, 'ERR_VOICE_UPSTREAM', /Deepgram refused the stream \(HTTP 500\)/],
  ])('fails to open with the reason when Deepgram answers HTTP %i', async (status, code, message) => {
    const deepgram = await farEnd(status);
    const { window, open } = desktop({ deepgramListenEndpoint: deepgram.url });
    // The code travels in the error's name, as Electron IPC keeps only an error's text.
    await expect(open()).rejects.toMatchObject({ name: `Error [${code}]`, message: expect.stringMatching(message) });
    expect(window.sent).toEqual([]);
  });

  it('fails to open, without calling Deepgram, when no key is saved or the saved text cannot be a key', async () => {
    const deepgram = await farEnd();
    await expect(desktop({ deepgramListenEndpoint: deepgram.url, deepgramApiKey: () => undefined }).open())
      .rejects.toMatchObject({ name: 'Error [ERR_VOICE_KEY_MISSING]', message: expect.stringContaining('Settings › Integrations') });
    await expect(desktop({ deepgramListenEndpoint: deepgram.url, deepgramApiKey: () => 'has a space' }).open())
      .rejects.toMatchObject({ name: 'Error [ERR_VOICE_KEY_INVALID]' });
    expect(deepgram.server.clients.size).toBe(0);
  });

  it('fails to open when Deepgram does not answer in time', async () => {
    // Accepts the TCP connection and never answers the upgrade.
    const silent = (await import('net')).createServer(() => {});
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    try {
      // SAFETY: a TCP server that is listening reports an AddressInfo.
      const { open } = desktop({ deepgramListenEndpoint: `ws://127.0.0.1:${(silent.address() as AddressInfo).port}`, openTimeoutMs: 50 });
      await expect(open()).rejects.toMatchObject({ name: 'Error [ERR_VOICE_UPSTREAM]', message: expect.stringContaining('did not answer') });
    } finally {
      silent.close();
    }
  });

  describe('while the window shows another computer', () => {
    it("sends the audio to that computer's voice stream instead, and never reads this computer's key", async () => {
      const other = await farEnd();
      const keyRead = vi.fn(() => KEY);
      const { window, open, send } = desktop({ deepgramApiKey: keyRead, remoteHost: () => ({ label: 'Studio Mac', openVoiceStream: () => new WebSocket(other.url) }) });
      const streamId = await open();
      send(window, streamId, JSON.stringify({ type: 'Finalize' }));
      await vi.waitFor(() => expect(window.sent).toHaveLength(1));
      expect(other.received).toEqual([{ text: '{"type":"Finalize"}', isBinary: false, authorization: undefined }]);
      expect(keyRead).not.toHaveBeenCalled();
    });

    it('says that computer has no key when it answers 503, and passes on that it is not connected', async () => {
      const other = await farEnd(503);
      await expect(desktop({ remoteHost: () => ({ label: 'Studio Mac', openVoiceStream: () => new WebSocket(other.url) }) }).open())
        .rejects.toMatchObject({ name: 'Error [ERR_VOICE_KEY_INVALID]', message: expect.stringContaining('Studio Mac has no Deepgram key saved') });
      const offline = new Error('offline');
      await expect(desktop({ remoteHost: () => { throw offline; } }).open()).rejects.toBe(offline);
    });
  });

  describe('the desktop host', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
    const config = (deepgramApiKey?: string) => ({ getConfig: () => ({ deepgramApiKey }) });

    it("uses this computer's saved key, or the environment's, while the window shows this computer", () => {
      vi.spyOn(remotePaneClientController, 'isRemoteModeActive').mockReturnValue(false);
      vi.stubEnv('DEEPGRAM_API_KEY', ' from-the-environment ');
      // SAFETY: the host reads only getConfig().deepgramApiKey.
      expect(desktopDictationStreamHost(config(KEY) as never).deepgramApiKey()).toBe(KEY);
      // SAFETY: as above.
      const unset = desktopDictationStreamHost(config() as never);
      expect(unset.deepgramApiKey()).toBe('from-the-environment');
      expect(unset.remoteHost()).toBeNull();
    });

    it('asks Deepgram for Multilingual unless English is saved', async () => {
      vi.spyOn(remotePaneClientController, 'isRemoteModeActive').mockReturnValue(false);
      const deepgram = await farEnd();
      const languageSent = async (voiceDictationLanguage?: string) => {
        // SAFETY: the host reads only getConfig().deepgramApiKey and voiceDictationLanguage.
        const host = desktopDictationStreamHost({ getConfig: () => ({ deepgramApiKey: KEY, voiceDictationLanguage }) } as never);
        await desktop({ ...host, deepgramListenEndpoint: deepgram.url }).open();
        await vi.waitFor(() => expect(deepgram.requestUrls.length).toBeGreaterThan(0));
        return new URL(deepgram.requestUrls.splice(0).join(''), deepgram.url).searchParams.get('language');
      };
      expect(await languageSent(undefined)).toBe('multi');
      expect(await languageSent('en')).toBe('en-US');
      expect(await languageSent('multi')).toBe('multi');
    });

    it("opens the shown computer's voice stream while the window shows another computer", () => {
      const openVoiceStream = vi.fn();
      vi.spyOn(remotePaneClientController, 'isRemoteModeActive').mockReturnValue(true);
      // SAFETY: the host reads only the client's label and its voice stream.
      vi.spyOn(remotePaneClientController, 'getActiveRemoteClient').mockReturnValue({ profile: { label: 'Studio Mac' }, openVoiceStream } as never);
      // SAFETY: the host reads only getConfig().deepgramApiKey.
      const remote = desktopDictationStreamHost(config(KEY) as never).remoteHost();
      expect(remote?.label).toBe('Studio Mac');
      remote?.openVoiceStream();
      expect(openVoiceStream).toHaveBeenCalledTimes(1);
    });

    it('says the shown computer is not connected, without falling back to this computer', () => {
      vi.spyOn(remotePaneClientController, 'isRemoteModeActive').mockReturnValue(true);
      vi.spyOn(remotePaneClientController, 'getActiveRemoteClient').mockReturnValue(null);
      // SAFETY: the host reads only getConfig().deepgramApiKey.
      expect(() => desktopDictationStreamHost(config(KEY) as never).remoteHost()).toThrow(expect.objectContaining({ code: 'ERR_REMOTE_OFFLINE' }));
    });
  });
});
