import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { TerminalEmulatorHostConnection } from './terminalEmulatorClient';

describe('RemoteTerminalEmulator', () => {
  it('keeps the same screen when a reply retry reads an unchanged prompt', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(20, 3);
    emulator.write('prompt\x1b]7501;state=working\x1b\\');
    const prompt = await emulator.refresh();
    expect(await emulator.refresh()).toBe(prompt);
    emulator.write('\x1b]7501;state=blocked\x1b\\');
    expect((await emulator.refresh()).programStatus?.state).toBe('blocked');
    emulator.dispose();
  });

  it('pushes screen changes so synchronous reads catch up without a refresh', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(20, 3);
    emulator.write('\x1b]0;agent title\x07\x1b[?1049h\x1b[Hworking\x1b]7501;state=working:app=cargo\x1b\\');

    await vi.waitFor(() => expect(emulator.state).toEqual({
      screenText: 'working',
      inputScreenText: 'working',
      ghostScreenText: '',
      isAlternateScreen: true,
      oscTitle: 'agent title',
      oscProgress: '',
      programStatus: { state: 'working', app: 'cargo' },
      scrollbackFull: false,
    }));
    emulator.dispose();
  });

  it('pushes a change to the program status alone, with the screen unchanged', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(20, 3);
    emulator.write('same\x1b]7501;state=blocked\x1b\\');
    await vi.waitFor(() => expect(emulator.state.programStatus).toEqual({ state: 'blocked' }));
    emulator.write('\x1b]7501;state=working\x1b\\');
    await vi.waitFor(() => expect(emulator.state.programStatus).toEqual({ state: 'working' }));
    expect(emulator.state.screenText).toBe('same');
    emulator.dispose();
  });

  it('keeps the final capture, scrollback included, readable after dispose', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(20, 3);
    emulator.write(Array.from({ length: 8 }, (_, index) => `line ${index}`).join('\r\n'));
    emulator.dispose();
    emulator.write('\r\nignored after dispose');

    const snapshot = await emulator.restoreSnapshot();
    expect(snapshot?.serialized).toContain('line 0');
    expect(snapshot?.serialized).not.toContain('ignored');
    expect(snapshot?.screenText).toBe('line 5\nline 6\nline 7');
    expect((await emulator.refresh()).screenText).toBe('line 5\nline 6\nline 7');
  });

  it('reads rendered scrollback across the thread and returns null once disposed', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(20, 3);
    emulator.write('working 10%\rworking 99%\r\ndone\r\n' + Array.from({ length: 5 }, (_, index) => `line ${index}`).join('\r\n'));

    await expect(emulator.readScrollback(100)).resolves.toBe('working 99%\ndone\nline 0\nline 1\nline 2\nline 3\nline 4');
    await expect(emulator.readScrollback(2)).resolves.toBe('line 3\nline 4');

    emulator.dispose();
    await expect(emulator.readScrollback(2)).resolves.toBeNull();
  });

  it('reports the screen mode with a last row that looks like the previous shell prompt', async () => {
    const emulator = inProcessEmulatorHost().createEmulator(25, 12);
    emulator.write('$ ');
    await emulator.refresh();
    emulator.write('\x1b[?1049h\x1b[2J\x1b[HWaiting for input\r\n$ ');
    expect(await emulator.readScrollback(1)).toBe('$ ');
    expect(emulator.state.isAlternateScreen).toBe(true);
    emulator.dispose();
  });

  it('settles reads instead of hanging when the emulator thread dies', async () => {
    const thread = Object.assign(new EventEmitter(), { postMessage: vi.fn(), unref: vi.fn() });
    const emulator = new TerminalEmulatorHostConnection(thread).createEmulator(20, 3);
    const pending = emulator.restoreSnapshot();
    expect(emulator.isLive).toBe(true);

    thread.emit('exit');

    // Its owner reads this to stop counting on the model's console-request answers.
    expect(emulator.isLive).toBe(false);
    await expect(pending).resolves.toBeNull();
    await expect(emulator.refresh()).resolves.toMatchObject({ screenText: '' });
  });

  it('resolves pending requests to null when the worker does not answer within the request deadline', async () => {
    const thread = Object.assign(new EventEmitter(), { postMessage: vi.fn(), unref: vi.fn() });
    const connection = new TerminalEmulatorHostConnection(thread, 50);
    const emulator = connection.createEmulator(20, 3);

    const started = Date.now();
    await expect(emulator.restoreSnapshot()).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

it('recovers an existing handle with retained history and its latest dimensions after host exit', async () => {
  const deadHost = Object.assign(new EventEmitter(), { postMessage: vi.fn(), unref: vi.fn() });
  const replacement = inProcessEmulatorHost();
  const reconnect = vi.fn(() => replacement);
  const emulator = new TerminalEmulatorHostConnection(deadHost).createEmulator(20, 3, {
    reconnect,
    replay: () => 'retained\x1b[6n\r\n123456789',
  });
  const answers: string[] = [];
  emulator.onConsoleQuery = answer => answers.push(answer);
  emulator.write('discarded old history\r\nretained\r\n123456789');
  emulator.resize(5, 4);
  deadHost.emit('exit');

  expect((await emulator.refresh()).screenText).toBe('retai\nned\n12345\n6789');
  // The program got its answer when it first asked, so the replay answers nothing.
  expect(answers).toEqual([]);
  emulator.write('\r\nlive\x1b[6n');
  expect((await emulator.refresh()).screenText).toBe('ned\n12345\n6789\nlive');
  expect(await emulator.readScrollback(100)).not.toContain('discarded old history');
  expect(answers).toEqual(['\x1b[4;5R']);
  expect(reconnect).toHaveBeenCalledOnce();
  emulator.dispose();
});

it('does not recreate a disposed terminal when its old host exits', async () => {
  const host = Object.assign(new EventEmitter(), { postMessage: vi.fn(), unref: vi.fn() });
  const reconnect = vi.fn(inProcessEmulatorHost);
  const emulator = new TerminalEmulatorHostConnection(host).createEmulator(20, 3, { reconnect, replay: () => 'finished' });
  emulator.dispose();
  host.emit('exit');
  await expect(emulator.restoreSnapshot()).resolves.toBeNull();
  expect(reconnect).not.toHaveBeenCalled();
});
