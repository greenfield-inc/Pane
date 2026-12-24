import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteScreenPermissions } from '../../../../shared/types/remoteScreen';
import { RemoteScreenHost, type ScreenDevice, type ScreenHelperEvents, type ScreenSocket, type ScreenNotice, type ScreenPlatform } from './remoteScreenHost';
import type { HelperCommand } from './screenInput';

const DUO: ScreenDevice = { id: 'duo', label: 'iPhone Duo', kind: 'phone', allowed: () => true };
const BOTH = { phone: true, computer: true };

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: Array<string | Buffer> = [];
  send(data: string | Buffer) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
  lines(): unknown[] { return this.sent.flatMap(item => (Buffer.isBuffer(item) ? [] : [JSON.parse(item)])); }
}

function setup(initial: RemoteScreenPermissions = { screenRecording: true, accessibility: true }) {
  let permissions = initial;
  let away = false;
  const helpers: Array<{ commands: HelperCommand[]; events: ScreenHelperEvents; stopped: boolean }> = [];
  const turnedOn: string[] = [];
  const platform: ScreenPlatform = {
    supported: () => true,
    permissions: async () => permissions,
    turnOn: kind => turnedOn.push(kind),
    away: () => away,
    startHelper: (events) => {
      const commands: HelperCommand[] = [];
      const helper = { commands, events, stopped: false };
      helpers.push(helper);
      return { send: command => helper.commands.push(command), stop: () => { helper.stopped = true; } };
    },
  };
  const notice = { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() } satisfies ScreenNotice;
  let now = 1_000;
  const host = new RemoteScreenHost(platform, notice, () => now, BOTH);
  return {
    host, notice, helpers, turnedOn,
    setPermissions: (next: RemoteScreenPermissions) => { permissions = next; },
    setAway: (next: boolean) => { away = next; },
    advance: (ms: number) => { now += ms; },
    attach: (label = 'iPhone Duo', device: Partial<ScreenDevice> = {}) => {
      const socket = new FakeSocket();
      // SAFETY: ScreenSocket's `on` is ws's overloaded one; FakeSocket's EventEmitter `on` takes the same events.
      host.attach(socket as ScreenSocket, { ...DUO, id: label, label, ...device });
      return socket;
    },
  };
}

describe('RemoteScreenHost tickets', () => {
  it('opens a stream once per ticket, within 30 seconds', async () => {
    const { host, advance } = setup();
    const first = await host.open(DUO);
    if (!first.ok) throw new Error('expected a ticket');
    expect(first.permissions).toEqual({ screenRecording: true, accessibility: true });
    expect(host.redeem(first.ticket)).toEqual(DUO);
    expect(host.redeem(first.ticket)).toBeNull();
    const second = await host.open(DUO);
    if (!second.ok) throw new Error('expected a ticket');
    advance(30_001);
    expect(host.redeem(second.ticket)).toBeNull();
    expect(host.redeem(null)).toBeNull();
    expect(host.redeem('0'.repeat(32))).toBeNull();
  });

  it('says so where no screen helper exists', async () => {
    // SAFETY: open asks supported() first and stops when it is false.
    const platform = { supported: () => false } as ScreenPlatform;
    const host = new RemoteScreenHost(platform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() });
    await expect(host.open(DUO)).resolves.toMatchObject({ ok: false, reason: 'unsupported' });
  });
});

describe('RemoteScreenHost viewers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts filming with both switches on, shows the notice, and passes pictures and input along', async () => {
    const t = setup();
    const socket = t.attach();
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'set', sharpness: 'half' })), false);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.notice.viewing).toHaveBeenCalledWith('iPhone Duo', expect.any(Date), expect.any(Function));
    const [helper] = t.helpers;
    expect(helper.commands[0]).toEqual({ t: 'start', sharpness: 'half' });
    helper.events.onLine({ t: 'hello', width: 3024, height: 1964, bounds: { x: 0, y: 0, w: 1512, h: 982 } });
    expect(socket.lines()).toContainEqual({ t: 'hello', width: 3024, height: 1964 });
    helper.events.onPicture(Buffer.from([1, 2, 3]));
    expect(socket.sent).toContainEqual(Buffer.from([1, 2, 3]));
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'click', x: 1, y: 1, button: 'left', count: 1 })), false);
    expect(helper.commands).toContainEqual({ t: 'mouse', kind: 'down', x: 1512, y: 982, button: 'left', count: 1 });
    // Anything that isn't a known message is dropped.
    socket.emit('message', Buffer.from('{"t":"shell","cmd":"rm"}'), false);
    socket.emit('message', Buffer.from('not json'), false);
    expect(helper.commands).toHaveLength(3);
  });

  it('waits for setup, showing it on the Mac only while someone is there, and tells the phone each change', async () => {
    const t = setup({ screenRecording: false, accessibility: false });
    t.setAway(true);
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.lines()).toEqual([{ t: 'status', permissions: { screenRecording: false, accessibility: false }, away: true }]);
    expect(t.notice.setup).not.toHaveBeenCalled();
    t.setAway(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.notice.setup).toHaveBeenCalledWith('iPhone Duo', { screenRecording: false, accessibility: false }, expect.any(Function));
    t.notice.setup.mock.calls[0][2]('accessibility');
    expect(t.turnedOn).toEqual(['accessibility']);
    t.setPermissions({ screenRecording: true, accessibility: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.lines().at(-1)).toEqual({ t: 'status', permissions: { screenRecording: true, accessibility: true }, away: false });
    expect(t.helpers).toHaveLength(1);
  });

  it('lets a second phone take over and ends the first with the reason', async () => {
    const t = setup();
    const first = t.attach('iPhone Duo');
    await vi.advanceTimersByTimeAsync(0);
    const second = t.attach('Pocket phone');
    await vi.advanceTimersByTimeAsync(0);
    expect(first.lines()).toContainEqual({ t: 'ended', reason: 'replaced', message: 'Pocket phone took over the screen.', by: 'Pocket phone' });
    expect(first.readyState).toBe(3);
    expect(t.helpers[0].stopped).toBe(true);
    expect(second.readyState).toBe(1);
  });

  it('passes copied text to the viewer, and its keyboard and clipboard to the helper', async () => {
    const t = setup();
    const socket = t.attach('travel-laptop');
    await vi.advanceTimersByTimeAsync(0);
    socket.emit('message', Buffer.from('{"t":"keys","on":true}'), false);
    socket.emit('message', Buffer.from('{"t":"clipboard","text":"SPRING"}'), false);
    expect(t.helpers[0].commands.slice(-2)).toEqual([{ t: 'keys', on: true }, { t: 'clipboard', text: 'SPRING' }]);
    t.helpers[0].events.onLine({ t: 'clipboard', text: 'copied there' });
    expect(socket.lines()).toContainEqual({ t: 'clipboard', text: 'copied there' });
  });

  it('lets go of a held mouse button and key when the phone leaves mid-drag', async () => {
    const t = setup();
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    const helper = t.helpers[0];
    helper.events.onLine({ t: 'hello', width: 100, height: 100, bounds: { x: 0, y: 0, w: 100, h: 100 } });
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'down', x: 0.5, y: 0.5, button: 'left' })), false);
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'move', x: 0.6, y: 0.5 })), false);
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'key', code: 'MetaLeft', down: true })), false);
    socket.emit('close');
    expect(helper.commands.slice(-2)).toEqual([
      { t: 'mouse', kind: 'up', x: 60, y: 50, button: 'left', count: 1 },
      { t: 'key', keycode: 0x37, down: false, flags: 0 },
    ]);
    expect(helper.stopped).toBe(true);
  });

  it('Stop on the Mac ends the phone’s screen, lets go of held keys and hides the notice', async () => {
    const t = setup();
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    const helper = t.helpers[0];
    helper.events.onLine({ t: 'hello', width: 100, height: 100, bounds: { x: 0, y: 0, w: 100, h: 100 } });
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'key', code: 'ShiftLeft', down: true })), false);
    // SAFETY: viewing's third argument is Stop's callback (ScreenNotice).
    const stop = t.notice.viewing.mock.calls[0][2] as () => void;
    stop();
    expect(socket.lines().at(-1)).toEqual({ t: 'ended', reason: 'stopped', message: 'Stopped on the Mac.' });
    expect(helper.commands.at(-1)).toEqual({ t: 'key', keycode: 0x38, down: false, flags: 0 });
    expect(helper.stopped).toBe(true);
    expect(t.notice.hide).toHaveBeenCalled();
  });

  it('turning the setting off ends a screen in use, lets go of what the phone held, and voids unused tickets', async () => {
    const t = setup();
    const unused = await t.host.open(DUO);
    if (!unused.ok) throw new Error('expected a ticket');
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    const helper = t.helpers[0];
    helper.events.onLine({ t: 'hello', width: 100, height: 100, bounds: { x: 0, y: 0, w: 100, h: 100 } });
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'down', x: 0.2, y: 0.3, button: 'left' })), false);
    t.host.settingsChanged({ phone: false, computer: true });
    expect(socket.lines().at(-1)).toEqual({ t: 'ended', reason: 'stopped', message: 'Turned off on the Mac.' });
    expect(helper.commands.at(-1)).toEqual({ t: 'mouse', kind: 'up', x: 20, y: 30, button: 'left', count: 1 });
    expect(helper.stopped).toBe(true);
    expect(t.notice.hide).toHaveBeenCalled();
    expect(t.host.redeem(unused.ticket)).toBeNull();
  });

  it('has a switch for phones and one for computers, and each ends only its own', async () => {
    const t = setup();
    const laptop = t.attach('travel-laptop', { kind: 'computer' });
    t.host.settingsChanged({ phone: false, computer: true });
    expect(laptop.readyState).toBe(1);
    expect([t.host.enabledFor('phone'), t.host.enabledFor('computer')]).toEqual([false, true]);
    t.host.settingsChanged({ phone: true, computer: false });
    expect(laptop.lines().at(-1)).toMatchObject({ t: 'ended', reason: 'stopped' });
  });

  it('checks who has it again as settings change', async () => {
    const t = setup();
    let marked = true;
    const laptop: ScreenDevice = { id: 'laptop', label: 'travel-laptop', kind: 'computer', allowed: () => marked };
    const unused = await t.host.open(laptop);
    if (!unused.ok) throw new Error('expected a ticket');
    const socket = t.attach('travel-laptop', laptop);
    await vi.advanceTimersByTimeAsync(0);
    t.host.settingsChanged(BOTH);
    expect(socket.readyState).toBe(1);
    marked = false;
    t.host.settingsChanged(BOTH);
    expect(socket.lines().at(-1)).toMatchObject({ t: 'ended', reason: 'stopped' });
    expect(t.helpers[0].stopped).toBe(true);
    marked = true;
    expect(t.host.redeem(unused.ticket)).toBeNull();
  });

  it.each(['the viewer leaves', 'Stop', 'the switch', 'another device', 'the Mac'])('lets go of every held key when %s ends it', async (by) => {
    const t = setup();
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    const [helper] = t.helpers;
    for (const code of ['ShiftLeft', 'ArrowDown', 'KeyA']) socket.emit('message', Buffer.from(JSON.stringify({ t: 'key', code, down: true })), false);
    socket.emit('message', Buffer.from(JSON.stringify({ t: 'key', code: 'KeyA', down: false })), false);
    helper.commands.length = 0;
    if (by === 'the viewer leaves') socket.emit('close');
    else if (by === 'Stop') t.host.stop();
    else if (by === 'the switch') t.host.settingsChanged({ phone: false, computer: false });
    else if (by === 'another device') t.attach('Pocket phone');
    else helper.events.onLine({ t: 'ended', reason: 'sleep' });
    expect(helper.commands).toEqual([{ t: 'key', keycode: 0x38, down: false, flags: 0 }, { t: 'key', keycode: 0x7d, down: false, flags: 0 }]);
  });

  it('passes on why the helper ended, such as the lid closing', async () => {
    const t = setup();
    const socket = t.attach();
    await vi.advanceTimersByTimeAsync(0);
    t.helpers[0].events.onLine({ t: 'ended', reason: 'lid' });
    t.helpers[0].events.onExit();
    expect(socket.lines().filter(line => line.t === 'ended')).toEqual([{ t: 'ended', reason: 'lid' }]);
  });
});
