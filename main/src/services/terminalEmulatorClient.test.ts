import { EventEmitter } from 'events';
import { MessageChannel } from 'worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { TerminalEmulatorHostConnection } from './terminalEmulatorClient';
import { serveTerminalEmulators, type EmulatorRequest, type RestoreSnapshot } from './terminalEmulatorHost';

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

describe('restore reuse', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  /** A real emulator host behind a MessagePort that counts the restores the client asks it for. */
  function countingHost() {
    const { port1, port2 } = new MessageChannel();
    serveTerminalEmulators(port2);
    port2.unref();
    let restores = 0;
    const post = port1.postMessage.bind(port1);
    port1.postMessage = (message: EmulatorRequest) => {
      if (message.op === 'restore') restores += 1;
      post(message);
    };
    return { connection: new TerminalEmulatorHostConnection(port1), restores: () => restores };
  }

  /** A host the test answers by hand, to control when each reply arrives. */
  function manualHost(requestTimeoutMs?: number) {
    const asked: number[] = [];
    const thread = Object.assign(new EventEmitter(), {
      unref: vi.fn(),
      postMessage: (message: EmulatorRequest) => { if (message.op === 'restore') asked.push(message.req); },
    });
    return {
      thread,
      asked,
      connection: new TerminalEmulatorHostConnection(thread, requestTimeoutMs),
      reply: (req: number, state: RestoreSnapshot | null) => { thread.emit('message', { op: 'reply', req, state }); },
    };
  }

  const snapshotOf = (text: string): RestoreSnapshot => ({
    screenText: text, inputScreenText: text, ghostScreenText: '', isAlternateScreen: false,
    oscTitle: '', oscProgress: '', programStatus: null, scrollbackFull: false, serialized: text,
  });

  const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`).join('\r\n');

  it('asks the worker once while the terminal is unchanged', async () => {
    const { connection, restores } = countingHost();
    const emulator = connection.createEmulator(20, 3);
    emulator.write(lines(8));
    const first = await emulator.restoreSnapshot();
    expect(first?.serialized).toContain('line 0');
    await emulator.refresh();
    expect(await emulator.restoreSnapshot()).toEqual(first);
    expect(restores()).toBe(1);
    emulator.dispose();
  });

  it('asks the worker every time with PANE_REUSE_EMULATOR_RESTORE=0', async () => {
    const { connection, restores } = countingHost();
    const emulator = connection.createEmulator(20, 3);
    emulator.write(lines(8));
    const first = await emulator.restoreSnapshot();
    vi.stubEnv('PANE_REUSE_EMULATOR_RESTORE', '0');
    expect(await emulator.restoreSnapshot()).toEqual(first);
    expect(restores()).toBe(2);
    emulator.dispose();
  });

  it('reads again after a write that only changes history above the same screen', async () => {
    const { connection, restores } = countingHost();
    const emulator = connection.createEmulator(20, 2);
    emulator.write('old\r\nsame\r\nsame');
    const before = await emulator.restoreSnapshot();
    emulator.write('\r\nsame');
    const after = await emulator.restoreSnapshot();
    expect(after?.screenText).toBe(before?.screenText);
    expect(before?.serialized).toBe('old\r\nsame\r\nsame');
    expect(after?.serialized).toBe('old\r\nsame\r\nsame\r\nsame');
    expect(restores()).toBe(2);
    emulator.dispose();
  });

  it('reads again after a resize reflows the screen, and after a resize back', async () => {
    const { connection, restores } = countingHost();
    const emulator = connection.createEmulator(10, 4);
    emulator.write('1234567890\r\n');
    await emulator.restoreSnapshot();
    emulator.resize(5, 4);
    expect((await emulator.restoreSnapshot())?.screenText).toBe('12345\n67890');
    emulator.resize(10, 4);
    expect((await emulator.restoreSnapshot())?.screenText).toBe('1234567890');
    expect(restores()).toBe(3);
    emulator.dispose();
  });

  it('keeps the content right after a resize to the same size', async () => {
    const { connection } = countingHost();
    const emulator = connection.createEmulator(20, 3);
    emulator.write(lines(8));
    const before = await emulator.restoreSnapshot();
    emulator.resize(20, 3);
    expect(await emulator.restoreSnapshot()).toEqual(before);
    emulator.dispose();
  });

  it('drops the history from the next restore after a clear', async () => {
    const emulator = countingHost().connection.createEmulator(20, 3);
    emulator.write(lines(8));
    expect((await emulator.restoreSnapshot())?.serialized).toContain('line 0');
    emulator.clearScrollback();
    const cleared = await emulator.restoreSnapshot();
    expect(cleared?.serialized).not.toContain('line 0');
    expect(cleared?.screenText).toBe('line 7');
    emulator.dispose();
  });

  it('shows the program status left after a drop, not the dropped one', async () => {
    const emulator = countingHost().connection.createEmulator(20, 3);
    emulator.write('\x1b]7501;state=working:id=a\x1b\\\x1b]7501;state=done:id=b\x1b\\');
    expect((await emulator.restoreSnapshot())?.programStatus?.state).toBe('working');
    emulator.dropProgramStatus('running');
    expect((await emulator.restoreSnapshot())?.programStatus?.state).toBe('done');
    emulator.dropProgramStatus('finished');
    expect((await emulator.restoreSnapshot())?.programStatus).toBeNull();
    emulator.dispose();
  });

  it('does not reuse a reply for output written while it was on its way', async () => {
    const { connection, asked, reply } = manualHost();
    const emulator = connection.createEmulator(20, 3);
    const early = emulator.restoreSnapshot();
    emulator.write('after');
    reply(asked[0], snapshotOf('before'));
    expect((await early)?.serialized).toBe('before');

    const next = emulator.restoreSnapshot();
    expect(asked).toHaveLength(2);
    reply(asked[1], snapshotOf('after'));
    expect((await next)?.serialized).toBe('after');
  });

  it('returns null, not the last restore, when the worker has none or is late, then asks again', async () => {
    const { connection, asked, reply } = manualHost(20);
    const emulator = connection.createEmulator(20, 3);
    const first = emulator.restoreSnapshot();
    reply(asked[0], snapshotOf('old'));
    await first;
    emulator.write('new');

    const missing = emulator.restoreSnapshot();
    reply(asked[1], null);
    await expect(missing).resolves.toBeNull();

    await expect(emulator.restoreSnapshot()).resolves.toBeNull();
    reply(asked[2], snapshotOf('late'));

    const answered = emulator.restoreSnapshot();
    expect(asked).toHaveLength(4);
    reply(asked[3], snapshotOf('new'));
    expect((await answered)?.serialized).toBe('new');
  });

  it('returns null once the host has died, even with a restore of the same output', async () => {
    const { connection, thread, asked, reply } = manualHost();
    const emulator = connection.createEmulator(20, 3);
    const first = emulator.restoreSnapshot();
    reply(asked[0], snapshotOf('old'));
    await first;
    thread.emit('exit');
    await expect(emulator.restoreSnapshot()).resolves.toBeNull();
  });

  // Same empty screen as before, so only the host change tells the old history from the new.
  it.each([['new history\r\n\r\n\r\n\x1b[2J', 'new history'], ['', '']])('reads a replacement host that replayed %j', async (replay, history) => {
    const old = manualHost();
    const replacement = countingHost();
    const emulator = old.connection.createEmulator(20, 3, { reconnect: () => replacement.connection, replay: () => replay });
    const first = emulator.restoreSnapshot();
    old.reply(old.asked[0], { ...snapshotOf(''), serialized: 'old history' });
    await first;
    old.thread.emit('exit');
    await emulator.refresh();
    expect(emulator.isLive).toBe(true);
    const restored = await emulator.restoreSnapshot();
    expect(restored?.screenText).toBe('');
    expect(restored?.serialized).toContain(history);
    expect(restored?.serialized).not.toContain('old history');
    expect(replacement.restores()).toBe(1);
    emulator.dispose();
  });

  it('returns the final capture, scrollback included, when disposed after an alternate-screen restore', async () => {
    const emulator = countingHost().connection.createEmulator(20, 3);
    emulator.write(`${lines(8)}\x1b[?1049h\x1b[Hmenu`);
    expect((await emulator.restoreSnapshot())?.serialized).not.toContain('line 0');
    emulator.dispose();
    expect((await emulator.restoreSnapshot())?.serialized).toContain('line 0');
  });

  // The reference asks the worker for every snapshot through the raw connection, so it never reuses one.
  it('matches 1,000 fresh worker snapshots over a seeded mix of output and lifecycle changes', async () => {
    let seed = 14873;
    const random = (below: number) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return Math.floor(seed / 2 ** 32 * below);
    };
    const subject = countingHost();
    const emulator = subject.connection.createEmulator(80, 20);
    const reference = countingHost().connection;
    const ignore = () => {};
    const id = reference.register(80, 20, ignore, ignore, ignore, ignore);
    const write = (data: string) => {
      emulator.write(data);
      reference.post({ op: 'write', id, data });
    };
    const sequences = [
      '\x1b[?1049h', '\x1b[?1049l', '\x1b[2J\x1b[H', '\x1b[2mghost\x1b[0m', '\x1b[?9001h', '\x1b[?9001l', '\x1b[?1006h', '\x1bc',
      '\x1b]0;title\x07', '\x1b]133;A\x07$ ', '\x1b]7501;state=working:id=a\x1b\\', '\x1b]7501;state=done:id=b\x1b\\',
    ];
    const changes: Array<(step: number) => void> = [
      () => { emulator.clearScrollback(); reference.post({ op: 'clear', id }); },
      () => { emulator.dropProgramStatus('running'); reference.post({ op: 'dropProgramStatus', id, which: 'running' }); },
      () => { emulator.dropProgramStatus('finished'); reference.post({ op: 'dropProgramStatus', id, which: 'finished' }); },
      () => {
        const [cols, rows] = [10 + random(100), 5 + random(25)];
        emulator.resize(cols, rows);
        reference.post({ op: 'resize', id, cols, rows });
      },
      () => { write(sequences[random(sequences.length)]); },
      step => { write(`中文 ✔ 😀 ${step}\r\n`); },
      step => { write(`${step} `.repeat(200)); },
      () => {},
    ];

    let compared = 0;
    for (let step = 0; compared < 1000; step += 1) {
      // Some reads are still on their way when the change is sent.
      const early = random(4) === 0 ? [emulator.restoreSnapshot(), reference.readRestore(id)] : [];
      changes[random(changes.length)](step);
      const reads = [early, [emulator.restoreSnapshot(), reference.readRestore(id)]];
      for (const pair of reads.filter(read => read.length)) {
        const [actual, expected] = await Promise.all(pair);
        expect(expected).not.toBeNull();
        expect(actual, `step ${step}`).toEqual(expected);
        compared += 1;
      }
      expect(await emulator.restoreSnapshot(), `step ${step}, repeated`).toEqual(await reference.readRestore(id));
      compared += 1;
    }
    expect(subject.restores()).toBeLessThan(compared * 0.6);

    emulator.dispose();
    expect(await emulator.restoreSnapshot()).toEqual(await reference.release(id));
  }, 30_000);
});
