import { describe, expect, it, vi } from 'vitest';

import { RemoteInputQueue } from '@shared/remoteInputQueue';

import { ERR_TERMINAL_SIZE_UNANSWERED, TerminalSession } from './terminalSession';

interface Call {
  channel: string;
  args: unknown[];
}

/** A fake host. `respond` answers a channel; unanswered channels resolve to undefined. */
function fakeHost(respond: Record<string, (args: unknown[]) => unknown> = {}) {
  const calls: Call[] = [];
  const screen: string[] = [];
  const invoke = async (channel: string, args: unknown[]) => {
    calls.push({ channel, args });
    return respond[channel]?.(args);
  };
  const session = new TerminalSession({
    invoke,
    panelId: 'panel-1',
    sessionId: 'pane-1',
    viewerId: 'viewer-1',
    sink: {
      reset: data => screen.splice(0, screen.length, `[reset]${data}`),
      write: data => screen.push(data),
    },
  });
  return { calls, screen, session, channels: () => calls.map(call => call.channel) };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('TerminalSession.restore', () => {
  it('sizes a running panel\'s PTY before reading its snapshot', async () => {
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => ({ scrollbackBuffer: '$ ls\r\nREADME.md\r\n' }),
    });

    await host.session.restore({ cols: 48, rows: 30 });

    expect(host.calls).toEqual([
      { channel: 'panels:checkInitialized', args: ['panel-1'] },
      { channel: 'terminal:resize', args: ['panel-1', 48, 30, { force: false, claim: true, viewerId: 'viewer-1' }] },
      { channel: 'terminal:setVisibility', args: ['panel-1', true, 'viewer-1'] },
      { channel: 'terminal:getState', args: ['panel-1'] },
    ]);
    expect(host.screen).toEqual(['[reset]$ ls\r\nREADME.md\r\n']);
  });

  it('sends the start check, size and visibility together, then reads the screen: two round trips', async () => {
    const answered: string[] = [];
    let release: () => void = () => undefined;
    const roundTrip = new Promise<void>(resolve => { release = resolve; });
    const host = fakeHost({
      'panels:checkInitialized': async () => { await roundTrip; answered.push('check'); return true; },
      'terminal:getState': () => ({ scrollbackBuffer: '$ ' }),
    });

    const restoring = host.session.restore({ cols: 48, rows: 30 });
    await tick();
    // Before the first answer, all three are already on their way.
    expect(host.channels()).toEqual(['panels:checkInitialized', 'terminal:resize', 'terminal:setVisibility']);
    release();
    await restoring;

    expect(host.channels().at(-1)).toBe('terminal:getState');
    expect(host.screen).toEqual(['[reset]$ ']);
  });

  it('sizes the PTY to this screen again on a return, since the desktop may have resized it meanwhile', async () => {
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => ({ scrollbackBuffer: '$ ' }),
    });
    await host.session.restore({ cols: 48, rows: 30 });
    host.session.detach();
    host.calls.length = 0;

    await host.session.restore({ cols: 48, rows: 30 });

    expect(host.calls.find(call => call.channel === 'terminal:resize')?.args).toEqual(['panel-1', 48, 30, { force: false, claim: true, viewerId: 'viewer-1' }]);
    expect(host.channels().indexOf('terminal:resize')).toBeLessThan(host.channels().indexOf('terminal:getState'));
  });

  it('starts an unstarted panel at the screen size and shows everything it prints from the first byte', async () => {
    const host = fakeHost({ 'panels:checkInitialized': () => false });
    let releaseStart: () => void = () => undefined;
    const started = new Promise<void>(resolve => { releaseStart = resolve; });
    const session = new TerminalSession({
      invoke: async (channel, args) => {
        host.calls.push({ channel, args });
        if (channel === 'panels:checkInitialized') return false;
        if (channel === 'panels:initialize') await started;
      },
      panelId: 'panel-1',
      sessionId: 'pane-1',
      viewerId: 'viewer-1',
      sink: { reset: data => host.screen.push(`[reset]${data}`), write: data => host.screen.push(data) },
    });

    const restoring = session.restore({ cols: 48, rows: 30 });
    await tick();
    session.receiveOutput({ panelId: 'panel-1', output: 'first frame' });
    releaseStart();
    await restoring;

    expect(host.screen).toEqual(['[reset]', 'first frame']);
    expect(host.calls).toContainEqual({ channel: 'panels:initialize', args: ['panel-1', { sessionId: 'pane-1', cols: 48, rows: 30 }] });
    expect(host.channels()).not.toContain('terminal:getState');
  });

  it('says when this screen starts the panel, so the screen can wait for its agent', async () => {
    const starts: string[] = [];
    for (const initialized of [false, true]) {
      const session = new TerminalSession({
        invoke: async channel => (channel === 'panels:checkInitialized' ? initialized : null),
        panelId: 'panel-1',
        sessionId: 'pane-1',
        viewerId: 'viewer-1',
        sink: { reset: () => undefined, write: () => undefined },
        onStart: () => starts.push(initialized ? 'running' : 'unstarted'),
      });
      await session.restore({ cols: 48, rows: 30 });
    }
    expect(starts).toEqual(['unstarted']);
  });

  it('learns the size to draw at before it reads the screen, so a watched screen never draws at another', async () => {
    const order: string[] = [];
    const session = new TerminalSession({
      invoke: async channel => {
        order.push(channel);
        return channel === 'panels:checkInitialized' ? true : null;
      },
      panelId: 'panel-1',
      sessionId: 'pane-1',
      viewerId: 'viewer-1',
      beforeSnapshot: async () => {
        await tick();
        order.push('size learned');
      },
      sink: { reset: () => order.push('screen drawn'), write: () => undefined },
    });
    await session.restore({ cols: 48, rows: 30 });
    expect(order.slice(-3)).toEqual(['size learned', 'terminal:getState', 'screen drawn']);
  });

  it('says a stopped panel is not running when the host does not start it for a read-only phone', async () => {
    const notRunning: boolean[] = [];
    for (const started of [false, true]) {
      const session = new TerminalSession({
        invoke: async channel => (channel === 'panels:initialize' ? started : false),
        panelId: 'panel-1',
        sessionId: 'pane-1',
        viewerId: 'viewer-1',
        sink: { reset: () => undefined, write: () => undefined },
        onNotRunning: () => notRunning.push(started),
      });
      await session.restore({ cols: 48, rows: 30 });
    }
    expect(notRunning).toEqual([false]);
  });

  it('shows the serialized frame of a full-screen app and forces it to repaint', async () => {
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => ({
        isAlternateScreen: true,
        scrollbackBuffer: 'shell history',
        serializedBuffer: 'claude frame',
      }),
    });

    await host.session.restore({ cols: 48, rows: 30 });

    expect(host.screen).toEqual(['[reset]claude frame']);
    expect(host.channels()).not.toContain('panels:initialize');
    expect(host.calls.at(-1)).toEqual({ channel: 'terminal:resize', args: ['panel-1', 48, 30, { force: true, claim: false, viewerId: 'viewer-1' }] });
  });

  it('joins a legacy array scrollback', async () => {
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => ({ scrollbackBuffer: ['one\r\n', 'two\r\n'] }),
    });

    await host.session.restore({ cols: 80, rows: 24 });

    expect(host.screen).toEqual(['[reset]one\r\ntwo\r\n']);
  });

  it('sizes the PTY to the latest screen size when the screen resizes mid-restore', async () => {
    let releaseCheck: (initialized: boolean) => void = () => undefined;
    const host = fakeHost({
      'panels:checkInitialized': () => new Promise(resolve => { releaseCheck = resolve; }),
      'terminal:getState': () => ({ isAlternateScreen: true, serializedBuffer: 'frame' }),
    });

    const restoring = host.session.restore({ cols: 80, rows: 24 });
    await tick();
    host.session.resize({ cols: 40, rows: 60 });
    releaseCheck(true);
    await restoring;

    // The PTY is at the latest size before the host serializes the snapshot.
    const beforeSnapshot = host.calls.slice(0, host.channels().indexOf('terminal:getState'));
    const resizes = beforeSnapshot.filter(call => call.channel === 'terminal:resize').map(call => call.args.slice(1, 3));
    expect(resizes.at(-1)).toEqual([40, 60]);
  });

  it('reports a panel that fails to start', async () => {
    const errors: unknown[] = [];
    const session = new TerminalSession({
      invoke: async channel => {
        if (channel === 'panels:checkInitialized') return false;
        if (channel === 'panels:initialize') throw new Error('Worktree is gone');
      },
      panelId: 'panel-1',
      sessionId: 'pane-1',
      viewerId: 'viewer-1',
      sink: { reset: () => undefined, write: () => undefined },
      onError: error => errors.push(error),
    });

    await session.restore({ cols: 80, rows: 24 });

    expect(errors).toEqual([new Error('Worktree is gone')]);
  });

  it('drops a restore that finishes after the screen detached', async () => {
    let releaseState: (state: unknown) => void = () => undefined;
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => new Promise(resolve => { releaseState = resolve; }),
    });

    const restoring = host.session.restore({ cols: 80, rows: 24 });
    await tick();
    host.session.detach();
    releaseState({ scrollbackBuffer: 'late' });
    await restoring;

    expect(host.screen).toEqual([]);
  });
});

describe('TerminalSession output', () => {
  it('writes output for its panel once the snapshot is shown, and only acks output that arrived before it', async () => {
    let releaseState: (state: unknown) => void = () => undefined;
    let firstRead = true;
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => {
        if (!firstRead) return { scrollbackBuffer: 'héllo' };
        firstRead = false;
        return new Promise(resolve => { releaseState = resolve; });
      },
    });

    const restoring = host.session.restore({ cols: 80, rows: 24 });
    await tick();
    host.session.receiveOutput({ panelId: 'panel-1', output: 'héllo' });
    releaseState({ scrollbackBuffer: 'héllo' });
    await restoring;
    host.session.receiveOutput({ panelId: 'panel-1', output: ' world' });
    host.session.receiveOutput({ panelId: 'panel-2', output: 'other pane' });

    expect(host.screen).toEqual(['[reset]héllo', ' world']);
    // The host counts output in UTF-16 code units (string length), not bytes.
    expect(host.calls.filter(call => call.channel === 'terminal:ack')).toEqual([
      { channel: 'terminal:ack', args: ['panel-1', 5] },
    ]);
  });

  it('reads the snapshot again when output arrives during the read, which the host may have sent after taking it', async () => {
    const drawn: string[] = [];
    let reads = 0;
    const session: TerminalSession = new TerminalSession({
      invoke: async channel => {
        if (channel === 'panels:checkInitialized') return true;
        if (channel !== 'terminal:getState') return undefined;
        reads++;
        if (reads > 1) return { scrollbackBuffer: 'whole frame' };
        session.receiveOutput({ panelId: 'panel-1', output: 'whole frame' });
        return { scrollbackBuffer: 'half drawn' };
      },
      panelId: 'panel-1', sessionId: 'pane-1', viewerId: 'viewer-1',
      sink: { reset: text => { drawn.push(text); }, write: text => { drawn.push(text); } },
    });
    await session.restore({ cols: 48, rows: 27 });
    expect(drawn).toEqual(['whole frame']);
  });

  it('keeps one ack in flight and folds the bytes rendered meanwhile into the next one', async () => {
    let releaseAck: () => void = () => undefined;
    const host = fakeHost({ 'terminal:ack': () => new Promise<void>(resolve => { releaseAck = resolve; }) });

    host.session.ack(100);
    host.session.ack(20);
    host.session.ack(30);
    releaseAck();
    await tick();

    expect(host.calls).toEqual([
      { channel: 'terminal:ack', args: ['panel-1', 100] },
      { channel: 'terminal:ack', args: ['panel-1', 50] },
    ]);
  });
});

describe('TerminalSession size ownership', () => {
  const desktop = { panelId: 'panel-1', cols: 125, rows: 30, viewerId: 'window', label: 'studio' };

  /** A host that gives the size to whoever claims it, as `terminalSizeOwners.ts` does. */
  async function opened(alternate = false) {
    let owned = false;
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:getState': () => ({ grid: { cols: 48, rows: 30 }, isAlternateScreen: alternate, serializedBuffer: 'frame', scrollbackBuffer: '$ ' }),
      'terminal:resize': args => {
        owned ||= (args[3] as { claim: boolean }).claim;
        return owned ? { cols: args[1], rows: args[2], viewerId: 'viewer-1', label: 'iPhone', owned } : { ...desktop, owned };
      },
    });
    await host.session.restore({ cols: 48, rows: 30 });
    host.calls.length = 0;
    return { ...host, desktopTakesIt: async () => { owned = false; host.session.receiveSize(desktop); await tick(); } };
  }
  const claims = (calls: Call[]) => calls.filter(call => call.channel === 'terminal:resize').map(call => (call.args[3] as { claim: boolean }).claim);

  it('redraws at the size of the screen that took the terminal, without taking it back', async () => {
    const host = await opened(true);
    await host.desktopTakesIt();

    expect(claims(host.calls)).toEqual([false]);
    expect(host.channels()).toContain('terminal:getState');
    expect(host.screen).toEqual(['[reset]frame']);
  });

  it('takes the size back when the person types or taps, and only then', async () => {
    const host = await opened();
    host.session.claimSize();
    await tick();
    expect(host.calls).toEqual([]);

    await host.desktopTakesIt();
    host.calls.length = 0;
    host.session.claimSize();
    await tick();
    expect(claims(host.calls)).toEqual([true]);
  });

  it('leaves the size alone on a reconnect, and takes it on a return to the app', async () => {
    const host = await opened();
    await host.session.restore({ cols: 48, rows: 30 });
    expect(claims(host.calls)).toEqual([false]);

    host.session.detach();
    host.calls.length = 0;
    await host.session.restore({ cols: 48, rows: 30 });
    expect(claims(host.calls)).toEqual([true]);
  });

  it('reports no size once it has left, which would take the terminal back', async () => {
    const host = await opened();
    host.session.detach();
    host.calls.length = 0;
    host.session.resize({ cols: 90, rows: 20 });
    host.session.receiveSize(desktop);
    await tick();
    expect(host.calls).toEqual([]);
  });

  it('ignores the announcement of its own size and of other terminals', async () => {
    const host = await opened();
    host.session.receiveSize({ ...desktop, viewerId: 'viewer-1' });
    host.session.receiveSize({ ...desktop, panelId: 'panel-2' });
    await tick();
    expect(host.calls).toEqual([]);
  });
});

describe('TerminalSession.sendInput', () => {
  // Through the client's real input queue, with a host that answers each request in 100 ms.
  function slowHost() {
    const writes: string[] = [];
    const queue = new RemoteInputQueue<void>(async (_channel, args) => {
      await new Promise(resolve => setTimeout(resolve, 100));
      writes.push(args[1] as string);
    });
    const session = new TerminalSession({
      invoke: (channel, args) => queue.invoke(channel, args),
      panelId: 'panel-1',
      sessionId: 'pane-1',
      viewerId: 'viewer-1',
      sink: { reset: () => undefined, write: () => undefined },
    });
    return { session, writes };
  }

  it('sends a message within two round trips of a scroll, however many wheel reports it made', async () => {
    vi.useFakeTimers();
    try {
      const { session, writes } = slowHost();
      // A one-second joystick scroll in Claude Code's full screen: 72 one-line wheel reports.
      for (let line = 0; line < 72; line++) void session.sendInput('\x1b[<65;40;12M');
      let delivered = false;
      void session.sendInput('fix it\r').then(() => { delivered = true; });

      await vi.advanceTimersByTimeAsync(200);

      expect(delivered).toBe(true);
      expect(writes.join('')).toBe(`${'\x1b[<65;40;12M'.repeat(72)}fix it\r`);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TerminalSession takeover ordering', () => {
  const desktop = { panelId: 'panel-1', cols: 125, rows: 30, viewerId: 'window', label: 'studio' };

  /**
   * A phone following the desktop, with resize answers held until `answer()`: the host gives the
   * size to whoever claims it. Events arrive on their own connection, so they can beat the answer.
   */
  async function following() {
    const calls: Call[] = [];
    const owners: unknown[] = [];
    const drawn: string[] = [];
    let owned = false;
    let hold = false;
    const held: (() => void)[] = [];
    const resizeAnswer = (args: unknown[]) => {
      owned ||= (args[3] as { claim: boolean }).claim;
      return owned ? { cols: args[1], rows: args[2], viewerId: 'viewer-1', label: 'iPhone', owned } : { ...desktop, owned };
    };
    const session = new TerminalSession({
      invoke: async (channel, args) => {
        calls.push({ channel, args });
        if (channel === 'panels:checkInitialized') return true;
        if (channel === 'terminal:getState') return { scrollbackBuffer: '$ ' };
        if (channel !== 'terminal:resize') return undefined;
        if (!hold) return resizeAnswer(args);
        return new Promise(resolve => held.push(() => resolve(resizeAnswer(args))));
      },
      panelId: 'panel-1',
      sessionId: 'pane-1',
      viewerId: 'viewer-1',
      sink: { reset: data => drawn.push(data), write: () => undefined },
      onSizeOwner: owner => owners.push(owner),
    });
    await session.restore({ cols: 48, rows: 30 });
    owned = false;
    session.receiveSize(desktop);
    await tick();
    calls.length = 0;
    owners.length = 0;
    hold = true;
    return {
      session, calls, owners, drawn,
      answer: async () => { while (held.length) held.shift()!(); await tick(); await tick(); },
    };
  }
  const claims = (calls: Call[]) => calls.filter(call => call.channel === 'terminal:resize').map(call => (call.args[3] as { claim: boolean }).claim);

  it('claims once for one tap, even when its own size event beats the resize answer', async () => {
    const phone = await following();
    phone.session.claimSize();
    await tick();
    // The host gave the phone the size and announced it before the answer came back.
    phone.session.receiveSize({ panelId: 'panel-1', cols: 48, rows: 30, viewerId: 'viewer-1', label: 'iPhone' });
    await tick();
    await phone.answer();
    await phone.answer();

    expect(claims(phone.calls).filter(Boolean)).toEqual([true]);
  });

  it('claims again on a later tap when the claim\'s request failed', async () => {
    let fail = true;
    const calls: Call[] = [];
    const session = new TerminalSession({
      invoke: async (channel, args) => {
        calls.push({ channel, args });
        if (channel === 'panels:checkInitialized') return true;
        if (channel === 'terminal:resize') {
          if (fail && (args[3] as { claim: boolean }).claim) throw new Error('offline');
          return { ...desktop, owned: false };
        }
        return undefined;
      },
      panelId: 'panel-1', sessionId: 'pane-1', viewerId: 'viewer-1',
      sink: { reset: () => undefined, write: () => undefined },
    });
    await session.restore({ cols: 48, rows: 30 });
    fail = false;
    calls.length = 0;
    await session.restore({ cols: 48, rows: 30 });
    expect(claims(calls)).toEqual([true]);
  });

  it('keeps a newer size event over an older resize answer', async () => {
    const phone = await following();
    phone.session.claimSize();
    await tick();
    // The desktop takes it back before the phone's answer, which says the phone owns it, arrives.
    phone.session.receiveSize(desktop);
    await tick();
    await phone.answer();
    await phone.answer();

    // The answer (the phone owns it) is older than the event (the desktop does): the phone keeps following.
    expect(phone.owners).toEqual([]);
  });

  it('sends input typed to take the size only once the takeover resize is answered', async () => {
    const phone = await following();
    phone.session.claimSize();
    const typed = phone.session.sendInput('ls\r');
    await tick();
    expect(phone.calls.map(call => call.channel)).not.toContain('terminal:input');

    await phone.answer();
    await typed;
    const order = phone.calls.map(call => call.channel === 'terminal:resize' ? `resize:${(call.args[3] as { claim: boolean }).claim}` : call.channel);
    expect(order.indexOf('terminal:input')).toBeGreaterThan(order.indexOf('resize:true'));
  });

  const stallingPhone = () => {
    const sent: string[] = [];
    const pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
    const session = new TerminalSession({
      invoke: async (channel, args) => {
        if (channel === 'terminal:input') sent.push(args[1] as string);
        if (channel === 'panels:checkInitialized') return true;
        if (channel === 'terminal:resize') {
          if ((args[3] as { claim: boolean }).claim) return new Promise((resolve, reject) => { pending.push({ resolve, reject }); });
          return { ...desktop, owned: false };
        }
        return undefined;
      },
      panelId: 'panel-1', sessionId: 'pane-1', viewerId: 'viewer-1',
      sink: { reset: () => undefined, write: () => undefined },
    });
    session.detach();
    return { session, sent, pending };
  };

  it('keeps keys in order behind a takeover until its resize settles, and sends them once it fails', async () => {
    vi.useFakeTimers();
    try {
      const { session, sent, pending } = stallingPhone();
      void session.restore({ cols: 48, rows: 30 });
      void session.sendInput('a');
      void session.sendInput('b');
      await vi.advanceTimersByTimeAsync(5_000);
      // Still on its way: a key that went now would reach the program at the old size.
      expect(sent).toEqual([]);
      pending[0]!.reject(new Error('connection lost'));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['a', 'b']);
      // The restore claims again; a key typed now waits for that resize, and goes once it is answered.
      void session.sendInput('c');
      await vi.advanceTimersByTimeAsync(0);
      for (const claim of pending.slice(1)) claim.resolve({ ...desktop, owned: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['a', 'b', 'c']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails the keys held behind a takeover resize that stalls, sends none of them, and lets later keys go', async () => {
    vi.useFakeTimers();
    try {
      const { session, sent, pending } = stallingPhone();
      void session.restore({ cols: 48, rows: 30 });
      const failures: unknown[] = [];
      const held = ['a', 'b'].map(key => session.sendInput(key).catch((error: unknown) => { failures.push(error); }));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(failures).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(held);
      // Not sent, so the composer keeps the draft and the screen says so.
      expect(sent).toEqual([]);
      expect(failures).toHaveLength(2);
      for (const failure of failures) expect(failure).toMatchObject({ code: ERR_TERMINAL_SIZE_UNANSWERED });
      // The stalled resize no longer holds input.
      await session.sendInput('c');
      expect(sent).toEqual(['c']);
      // Its late answer changes nothing.
      pending[0]!.resolve({ ...desktop, owned: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['c']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('claims again on the next tap after a takeover resize stalled', async () => {
    vi.useFakeTimers();
    try {
      const { session, sent, pending } = stallingPhone();
      void session.restore({ cols: 48, rows: 30 });
      await vi.advanceTimersByTimeAsync(0);
      pending[0]!.resolve({ ...desktop, owned: false });
      await vi.advanceTimersByTimeAsync(0);
      session.claimSize();
      const typed = session.sendInput('a').catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      await typed;
      expect(sent).toEqual([]);
      // The desktop still owns the size, so a tap claims it again and the key behind it waits.
      session.claimSize();
      const again = session.sendInput('b');
      await vi.advanceTimersByTimeAsync(0);
      expect(pending).toHaveLength(3);
      expect(sent).toEqual([]);
      pending[2]!.resolve({ ...desktop, owned: true });
      await again;
      expect(sent).toEqual(['b']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a size again after answers arrive out of order, since the host has the last one sent', async () => {
    const answers: Array<() => void> = [];
    const host = fakeHost({
      'panels:checkInitialized': () => true,
      'terminal:resize': args => new Promise(resolve => { answers.push(() => resolve({ cols: args[1], rows: args[2], viewerId: 'viewer-1', owned: true })); }),
    });
    const opening = host.session.restore({ cols: 48, rows: 30 });
    await tick();
    answers.shift()!();
    await opening;
    host.calls.length = 0;
    host.session.resize({ cols: 60, rows: 20 });
    await tick();
    host.session.resize({ cols: 70, rows: 22 });
    await tick();
    // The second answer arrives first.
    answers[1]!();
    await tick();
    answers[0]!();
    await tick();
    host.session.resize({ cols: 60, rows: 20 });
    await tick();
    expect(host.calls.filter(call => call.channel === 'terminal:resize').map(call => call.args.slice(1, 3))).toEqual([[60, 20], [70, 22], [60, 20]]);
  });

  it('claims at the size the screen has now, even before its resize settled', async () => {
    const phone = await following();
    phone.session.claimSize({ cols: 90, rows: 20 });
    await phone.answer();
    expect(phone.calls.filter(call => call.channel === 'terminal:resize').map(call => call.args.slice(1))).toEqual([
      [90, 20, { force: false, claim: true, viewerId: 'viewer-1' }],
    ]);
  });

  it('reports the size it would fit while following without taking it, and claims at that size', async () => {
    const phone = await following();
    phone.session.resize({ cols: 70, rows: 22 });
    await phone.answer();
    expect(phone.calls.filter(call => call.channel === 'terminal:resize').map(call => call.args.slice(1))).toEqual([
      [70, 22, { force: false, claim: false, viewerId: 'viewer-1' }],
    ]);
    expect(phone.owners).toEqual([]);

    phone.calls.length = 0;
    phone.session.claimSize();
    await phone.answer();
    expect(phone.calls.find(call => call.channel === 'terminal:resize')?.args.slice(1, 3)).toEqual([70, 22]);
  });
});

describe('TerminalSession snapshot grid', () => {
  it('hands over the grid returned with the snapshot right before drawing it', async () => {
    const order: string[] = [];
    const session = new TerminalSession({
      invoke: async channel => {
        if (channel === 'panels:checkInitialized') return true;
        return channel === 'terminal:getState' ? { grid: { cols: 125, rows: 30 }, scrollbackBuffer: '$ ' } : undefined;
      },
      panelId: 'panel-1', sessionId: 'pane-1', viewerId: 'viewer-1',
      beforeSnapshot: async () => { order.push('size fetched'); },
      onSnapshotGrid: grid => order.push(`grid ${grid.cols}x${grid.rows}`),
      sink: { reset: () => order.push('screen drawn'), write: () => undefined },
    });
    await session.restore({ cols: 48, rows: 30 });
    expect(order).toEqual(['size fetched', 'grid 125x30', 'screen drawn']);
  });

  it('hands over no grid from an older host, which leaves the separate fetch in charge', async () => {
    const grids: unknown[] = [];
    const session = new TerminalSession({
      invoke: async channel => (channel === 'panels:checkInitialized' ? true : channel === 'terminal:getState' ? { scrollbackBuffer: '$ ', grid: { cols: 0, rows: 30 } } : undefined),
      panelId: 'panel-1', sessionId: 'pane-1', viewerId: 'viewer-1',
      onSnapshotGrid: grid => grids.push(grid),
      sink: { reset: () => undefined, write: () => undefined },
    });
    await session.restore({ cols: 48, rows: 30 });
    expect(grids).toEqual([]);
  });
});
