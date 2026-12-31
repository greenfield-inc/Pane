import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PtyHostSupervisor } from './ptyHostSupervisor';

// `electron` resolves to the test stand-in in `src/test/setup.ts`: forked
// processes are emitters and each RPC channel is a linked port pair, so these
// tests play the host on the port the supervisor transfers to it.

interface HostFrame {
  id?: number;
  type?: string;
  method?: string;
  args?: object;
}

interface Host {
  proc: UtilityProcess;
  port: MessagePortMain;
  /** Every frame the supervisor has sent this host since it was first looked up. */
  frames: HostFrame[];
}

const hosts = new Map<number, Host>();

/** The nth process the supervisor forked. */
function host(index: number): Host {
  const known = hosts.get(index);
  if (known) return known;
  const proc = vi.mocked(utilityProcess.fork).mock.results[index].value;
  const port = vi.mocked(proc.postMessage).mock.calls[0][1]?.[0];
  if (!port) throw new Error(`host ${index} was not sent its RPC port`);
  const frames: HostFrame[] = [];
  port.on('message', (event) => frames.push(event.data));
  const created = { proc, port, frames };
  hosts.set(index, created);
  return created;
}

function forkCount(): number {
  return vi.mocked(utilityProcess.fork).mock.calls.length;
}

/** The nth host confirms it attached the RPC port. */
function hostReady(index: number): void {
  host(index).proc.emit('message', { type: 'host-ready' });
}

function hostExits(index: number): void {
  host(index).proc.emit('exit', 1);
}

function pings(index: number): HostFrame[] {
  return host(index).frames.filter((frame) => frame.type === 'heartbeat-ping');
}

function requests(index: number): HostFrame[] {
  return host(index).frames.filter((frame) => frame.method !== undefined);
}

/** The nth host answers every request it has received. */
function hostAnswers(index: number): void {
  for (const request of requests(index)) {
    host(index).port.postMessage({ id: request.id, ok: true });
  }
}

describe('PtyHostSupervisor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hosts.clear();
    vi.mocked(utilityProcess.fork).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accounts for renderer bytes locally without a host round trip', async () => {
    const supervisor = new PtyHostSupervisor();
    const ready = supervisor.start();
    hostReady(0);
    await ready;
    const ack = vi.fn();
    supervisor.on('renderer-ack', ack);
    const postMessage = vi.fn<Electron.WebContents['postMessage']>();
    // SAFETY: The supervisor only uses the window id, destroy listener and port transfer.
    supervisor.attachWindow({ id: 1, once: vi.fn(), postMessage } as Electron.WebContents);
    const port = postMessage.mock.calls[0][2]?.[0];
    if (!port) throw new Error('Missing renderer port');
    for (let i = 0; i < 12; i++) port.postMessage({ type: 'ack', ptyId: 'term', bytes: 512 });
    await vi.advanceTimersByTimeAsync(0);
    expect(ack).toHaveBeenCalledTimes(12);
    expect(ack).toHaveBeenCalledWith('term', 512);
    const frames = requests(0);
    hostAnswers(0);
    supervisor.stop();
    expect(frames).toHaveLength(0);
  });

  it('joins the host already starting or running when start() is called again', async () => {
    const supervisor = new PtyHostSupervisor();
    const first = supervisor.start();
    const second = supervisor.start();
    hostReady(0);
    await Promise.all([first, second]);
    await supervisor.start();

    expect(forkCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pings(0)).toHaveLength(1);
    supervisor.stop();
  });

  it('cancels the pending restart when stopped during backoff', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    hostExits(0);
    const waiting = supervisor.write('pty-1', 'ls\n');

    supervisor.stop();
    supervisor.stop();

    await expect(waiting).rejects.toMatchObject({ code: 'PTY_HOST_STOPPED' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(forkCount()).toBe(1);
    await expect(supervisor.start()).rejects.toMatchObject({ code: 'PTY_HOST_STOPPED' });
    expect(forkCount()).toBe(1);
  });

  it('fails a first start that times out, and starts again on request', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    const startFailure = expect(started).rejects.toThrow('PTY_HOST_READY_TIMEOUT');
    await vi.advanceTimersByTimeAsync(5_000);
    await startFailure;
    expect(host(0).proc.kill).toHaveBeenCalled();

    // The killed host's exit lands after the timeout already failed the start.
    hostExits(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(forkCount()).toBe(1);
    expect(pings(0)).toHaveLength(0);
    await expect(supervisor.write('pty-1', 'ls\n')).rejects.toThrow('PTY_HOST_READY_TIMEOUT');

    const restarted = supervisor.start();
    hostReady(1);
    await restarted;
    const write = supervisor.write('pty-1', 'ls\n');
    hostAnswers(1);
    await write;
    supervisor.stop();
  });

  it('sends an RPC that waited through a timed-out restart to the host that comes up', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    hostExits(0);
    const write = supervisor.write('pty-1', 'ls\n');

    await vi.advanceTimersByTimeAsync(200); // first backoff: host 1 forks
    await vi.advanceTimersByTimeAsync(5_000); // host 1 never signals ready
    await vi.advanceTimersByTimeAsync(400); // second backoff: host 2 forks
    expect(forkCount()).toBe(3);
    hostReady(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(requests(0)).toEqual([]);
    expect(requests(2)).toMatchObject([{ method: 'write', args: { ptyId: 'pty-1', data: 'ls\n' } }]);
    hostAnswers(2);
    await write;
    supervisor.stop();
  });

  it('retries a restart whose fork or init message throws, and kills the half-started host', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    hostExits(0);
    const write = supervisor.write('pty-1', 'ls\n');

    const fork = vi.mocked(utilityProcess.fork);
    const forkHost = fork.getMockImplementation();
    if (!forkHost) throw new Error('the electron stand-in has no fork implementation');
    fork.mockImplementationOnce(() => {
      throw new Error('spawn EAGAIN');
    });
    fork.mockImplementationOnce((...args) => {
      const proc = forkHost(...args);
      vi.mocked(proc.postMessage).mockImplementation(() => {
        throw new Error('init frame refused');
      });
      return proc;
    });

    await vi.advanceTimersByTimeAsync(200); // restart 1: fork throws
    await vi.advanceTimersByTimeAsync(400); // restart 2: the init message throws
    expect(fork.mock.results[2].value.kill).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800); // restart 3: host 3 forks
    expect(forkCount()).toBe(4);
    hostReady(3);
    await vi.advanceTimersByTimeAsync(0);

    expect(requests(3)).toMatchObject([{ method: 'write', args: { ptyId: 'pty-1', data: 'ls\n' } }]);
    hostAnswers(3);
    await write;
    supervisor.stop();
  });

  it('rejects a waiting RPC when the host gives up after five restarts', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    hostExits(0);
    const write = supervisor.write('pty-1', 'ls\n');
    const writeFailure = expect(write).rejects.toMatchObject({ code: 'PTY_HOST_GAVE_UP' });

    for (let restart = 1; restart <= 5; restart += 1) {
      await vi.advanceTimersByTimeAsync(2_000);
      hostExits(restart);
    }

    await writeFailure;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(forkCount()).toBe(6);
    await expect(supervisor.write('pty-1', 'ls\n')).rejects.toMatchObject({ code: 'PTY_HOST_GAVE_UP' });
  });

  it('sends output and exits to their terminal, and drops a frame it cannot read', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    const postMessage = vi.fn<Electron.WebContents['postMessage']>();
    // SAFETY: The supervisor only uses the window id, destroy listener and port transfer.
    supervisor.attachWindow({ id: 1, once: vi.fn(), postMessage } as Electron.WebContents);
    const windowFrames: HostFrame[] = [];
    postMessage.mock.calls[0][2]?.[0].on('message', (event) => windowFrames.push(event.data));

    const { port } = host(0);
    const spawning = supervisor.spawn({ shell: 'sh', args: [], cwd: undefined, cols: 80, rows: 24, env: {} });
    port.postMessage({ id: requests(0)[0].id, ok: true, result: { ptyId: 'pty-1', pid: 7 } });
    await spawning;
    const handle = supervisor.getHandle('pty-1');
    if (!handle) throw new Error('the spawned terminal has no handle');
    const received: (string | number | null)[][] = [];
    const listenerError = new Error('listener failed');
    handle.onData(() => {
      throw listenerError;
    });
    handle.onData((data) => received.push(['data', data]));
    handle.onExit((exitCode, signal) => received.push(['exit', exitCode, signal]));

    const unreadable = { type: 'data', data: 'no terminal' };
    const exit = { type: 'exit', ptyId: 'pty-1', exitCode: null, signal: 11 };
    port.postMessage({ type: 'data', ptyId: 'pty-1', data: 'one' });
    port.postMessage(unreadable);
    port.postMessage({ type: 'data', ptyId: 'pty-2', data: 'other terminal' });
    port.postMessage({ type: 'data', ptyId: 'pty-1', data: 'two' });
    port.postMessage(exit);
    port.postMessage({ type: 'data', ptyId: 'pty-1', data: 'after exit' });

    expect(received).toEqual([['data', 'one'], ['data', 'two'], ['exit', null, 11]]);
    expect(windowFrames).toEqual([exit]);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), listenerError);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('dropping'), unreadable);
    supervisor.stop();
  });

  it('keeps a host that answers pings and kills one that stops', async () => {
    const supervisor = new PtyHostSupervisor();
    const started = supervisor.start();
    hostReady(0);
    await started;
    const { proc, port } = host(0);
    for (let ping = 0; ping < 6; ping += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      port.postMessage({ type: 'heartbeat-pong' });
    }
    expect(proc.kill).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(40_000);
    expect(proc.kill).toHaveBeenCalledTimes(1);
    supervisor.stop();
  });
});
