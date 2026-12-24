import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import type { ComputerScreenEvent } from '../../../shared/types/computerScreen';
import { FROM_COMPUTER, REMOTE_SCREEN_COMMANDS } from '../../../shared/types/remoteScreen';
import type { JsonObject, JsonValue } from '../../../shared/validation/boundaryDecoder';
import { ComputerScreens } from './computerScreens';

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  binaryType: 'arraybuffer' | 'nodebuffer' = 'nodebuffer';
  readyState = 1;
  readonly sent: JsonObject[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit('close'); }
  say(line: JsonObject) { this.emit('message', Buffer.from(JSON.stringify(line)), false); }
}

const permissions = { screenRecording: true, accessibility: true };

function setup(answer: () => Promise<JsonValue> = async () => ({ ok: true, ticket: 'secret-ticket', permissions })) {
  const sockets: FakeSocket[] = [];
  const events: ComputerScreenEvent[] = [];
  const invokeOn = vi.fn(answer);
  const openScreenStream = vi.fn((_machineId: string, _ticket: string) => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  });
  const clipboard = { text: 'copied here', readText: () => clipboard.text, writeText: vi.fn((text: string) => { clipboard.text = text; }) };
  const keysChanged = vi.fn();
  const screens = new ComputerScreens({ machines: { invokeOn, openScreenStream }, clipboard, emit: event => events.push(event), keysChanged });
  return { screens, sockets, events, invokeOn, openScreenStream, clipboard, keysChanged };
}

describe('ComputerScreens', () => {
  it('opens one stream per computer: a second open ends the first, and nothing of the first is heard again', async () => {
    const { screens, sockets, events } = setup();
    expect(await screens.open('studio', false)).toEqual({ state: 'open', permissions });
    await screens.open('studio', false);
    expect(sockets.map(socket => socket.readyState)).toEqual([3, 1]);
    sockets[0].emit('message', new ArrayBuffer(4), true);
    expect(events).toEqual([]);
    sockets[1].emit('message', new ArrayBuffer(4), true);
    expect(events).toEqual([{ machineId: 'studio', t: 'picture', data: new ArrayBuffer(4) }]);
  });

  it('keeps no stream when it is closed while still opening', async () => {
    let answer: (value: JsonValue) => void = () => undefined;
    const { screens, openScreenStream } = setup(() => new Promise(resolve => { answer = resolve; }));
    const opening = screens.open('studio', false);
    screens.close('studio');
    answer({ ok: true, ticket: 'late', permissions });
    expect(await opening).toMatchObject({ state: 'refused', code: 'closed' });
    expect(openScreenStream).not.toHaveBeenCalled();
  });

  it('leaves a screen another device has alone, until asked to take it over', async () => {
    const { screens, sockets } = setup(async () => ({ ok: true, ticket: 'a', permissions, usedBy: 'iPhone Duo' }));
    expect(await screens.open('studio', false)).toEqual({ state: 'used', by: 'iPhone Duo' });
    expect(sockets).toHaveLength(0);
    expect(await screens.open('studio', true)).toEqual({ state: 'open', permissions });
    expect(sockets).toHaveLength(1);
  });

  it('says why a computer refused, and checks without opening', async () => {
    const { screens, invokeOn, openScreenStream } = setup(async () => { throw new PaneError('ERR_REMOTE_SCREEN_OFF', 'Turned off on it.', 'Turn it on.'); });
    expect(await screens.check('studio')).toMatchObject({ state: 'refused', code: 'ERR_REMOTE_SCREEN_OFF' });
    expect(invokeOn).toHaveBeenCalledWith('studio', REMOTE_SCREEN_COMMANDS.check, [FROM_COMPUTER], expect.any(Number));
    expect(openScreenStream).not.toHaveBeenCalled();
  });

  it('moves clipboard text only while the computer has the keyboard, and never shows it to the window or a log', async () => {
    const logged = (['log', 'info', 'warn', 'error', 'debug'] satisfies Array<keyof Console>).map(level => vi.spyOn(console, level).mockImplementation(() => undefined));
    const { screens, sockets, events, clipboard, keysChanged } = setup();
    await screens.open('studio', false);
    const [socket] = sockets;
    screens.paste('studio');
    socket.say({ t: 'clipboard', text: 'their password' });
    expect(socket.sent).toEqual([]);
    expect(clipboard.writeText).not.toHaveBeenCalled();

    screens.keys('studio', true);
    screens.paste('studio');
    expect(socket.sent).toEqual([{ t: 'keys', on: true }, { t: 'clipboard', text: 'copied here' }]);
    socket.say({ t: 'clipboard', text: 'copied there' });
    expect(clipboard.text).toBe('copied there');

    screens.keys('studio', false);
    socket.say({ t: 'clipboard', text: 'later' });
    expect(clipboard.text).toBe('copied there');
    expect(events).toEqual([]);
    expect(keysChanged.mock.calls).toEqual([[true], [false]]);
    for (const spy of logged) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }
  });

  it('gives the keyboard back and says so when the stream drops', async () => {
    const { screens, sockets, events, keysChanged } = setup();
    await screens.open('studio', false);
    screens.keys('studio', true);
    sockets[0].say({ t: 'ended', reason: 'replaced', message: 'iPhone Duo took over the screen.', by: 'iPhone Duo' });
    sockets[0].close();
    expect(events).toEqual([
      { machineId: 'studio', t: 'line', line: { t: 'ended', reason: 'replaced', message: 'iPhone Duo took over the screen.', by: 'iPhone Duo' } },
      { machineId: 'studio', t: 'closed' },
    ]);
    expect(keysChanged).toHaveBeenLastCalledWith(false);
  });
});
