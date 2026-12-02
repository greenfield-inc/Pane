import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { registerDictationStreamHandlers, type DictationStreamHost } from './dictationStream';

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
  let closed = false;
  const server = new WebSocketServer({
    port: 0,
    verifyClient: (_info, done) => (refuseWith ? done(false, refuseWith, 'refused') : done(true)),
  });
  servers.push(server);
  server.on('connection', (socket, request) => {
    socket.on('message', (data, isBinary) => {
      received.push({ text: data.toString(), isBinary, authorization: request.headers.authorization });
      if (!isBinary) socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'hello there' }] } }));
    });
    socket.once('close', () => { closed = true; });
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  // SAFETY: a TCP server that is listening reports an AddressInfo.
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, received, isClosed: () => closed, server };
}

function makeWindow() {
  const sent: Sent[] = [];
  let destroy = () => {};
  return {
    sent,
    send: (channel: string, streamId: string | number, text?: string | number) => { sent.push(text === undefined ? [channel, String(streamId)] : [channel, String(streamId), String(text)]); },
    isDestroyed: () => false,
    once: (_event: 'destroyed', listener: () => void) => { destroy = listener; },
    destroy: () => destroy(),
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
  }, { deepgramApiKey: () => KEY, remoteHost: () => null, ...host });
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
    window.destroy();
    await vi.waitFor(() => expect(deepgram.isClosed()).toBe(true));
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
});
