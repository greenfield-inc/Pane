import { describe, expect, it, vi } from 'vitest';
import { openDictationStream, type DictationStreamApi } from './dictationStreamSocket';

/** The main process as the window sees it: it records what it was sent and can speak or hang up. */
function mainProcess(streamId = 'dictation-1') {
  const sent: Array<[string, string | number[]]> = [];
  const closed: string[] = [];
  const messageListeners = new Set<(id: string, text: string) => void>();
  const closedListeners = new Set<(id: string) => void>();
  const api: DictationStreamApi = {
    open: async () => streamId,
    send: (id, data) => { sent.push([id, data instanceof Uint8Array ? [...data] : data]); },
    close: (id) => { closed.push(id); },
    onMessage: (callback) => { messageListeners.add(callback); return () => messageListeners.delete(callback); },
    onClosed: (callback) => { closedListeners.add(callback); return () => closedListeners.delete(callback); },
  };
  return {
    api, sent, closed,
    say: (id: string, text: string) => messageListeners.forEach(listener => listener(id, text)),
    hangUp: (id: string) => closedListeners.forEach(listener => listener(id)),
    listening: () => messageListeners.size + closedListeners.size,
  };
}

describe('the desktop dictation stream socket', () => {
  it('is open as soon as main has opened the stream', async () => {
    const socket = await openDictationStream(mainProcess().api);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('fails to open with main\'s own reason', async () => {
    const refused = new Error("Error invoking remote method 'dictation-stream:open': Error [ERR_VOICE_KEY_REJECTED]: Deepgram rejected the key.");
    await expect(openDictationStream({ ...mainProcess().api, open: () => Promise.reject(refused) })).rejects.toBe(refused);
  });

  it('sends audio and control frames to main in the order they were given', async () => {
    const main = mainProcess();
    const socket = await openDictationStream(main.api);
    socket.send(new Blob([new Uint8Array([1, 2])]));
    socket.send(JSON.stringify({ type: 'Finalize' }));
    socket.send(new Uint8Array([3]));
    await vi.waitFor(() => expect(main.sent).toHaveLength(3));
    expect(main.sent).toEqual([
      ['dictation-1', [1, 2]],
      ['dictation-1', '{"type":"Finalize"}'],
      ['dictation-1', [3]],
    ]);
  });

  it('hands on only its own stream\'s transcripts', async () => {
    const main = mainProcess();
    const socket = await openDictationStream(main.api);
    const heard: string[] = [];
    socket.addEventListener('message', event => heard.push(String(event.data)));
    main.say('dictation-2', 'someone else');
    main.say('dictation-1', 'hello');
    expect(heard).toEqual(['hello']);
  });

  it('closes main\'s stream after the frames still on their way, and stops listening', async () => {
    const main = mainProcess();
    const socket = await openDictationStream(main.api);
    const closes = vi.fn();
    socket.addEventListener('close', closes);
    socket.send(new Blob([new Uint8Array([9])]));
    socket.close();
    socket.close();
    await vi.waitFor(() => expect(main.closed).toEqual(['dictation-1']));
    expect(main.sent).toEqual([['dictation-1', [9]]]);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(closes).toHaveBeenCalledTimes(1);
    expect(main.listening()).toBe(0);
    socket.send('late');
    await Promise.resolve();
    expect(main.sent).toHaveLength(1);
  });

  it('reports a close when main ends the stream, without asking main to close it again', async () => {
    const main = mainProcess();
    const socket = await openDictationStream(main.api);
    const closes = vi.fn();
    socket.addEventListener('close', closes);
    main.hangUp('dictation-2');
    main.hangUp('dictation-1');
    await vi.waitFor(() => expect(closes).toHaveBeenCalledTimes(1));
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(main.closed).toEqual([]);
  });
});
