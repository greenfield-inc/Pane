import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SnapshotCallback = (error: Error | null, status: number) => void;
/** Stands in for the system call. `run` makes the real one into the same buffer. */
type SnapshotCall = (buffer: Buffer, run: (done: SnapshotCallback) => void, done: SnapshotCallback) => void;

const TICKS_AT_UNIX_EPOCH = 621_355_968_000_000_000n;
const ticks = (ms: number) => BigInt(ms) * 10_000n + TICKS_AT_UNIX_EPOCH;

describe.runIf(process.platform === 'win32')('the Windows process table', () => {
  const koffi: typeof import('koffi') = createRequire(__filename)('koffi');
  const loadLibrary = koffi.load;
  let child: ChildProcess;
  let warnings: ReturnType<typeof vi.spyOn>;

  /** Fresh modules, so each test's system call is the one they load. */
  async function readers(snapshot?: SnapshotCall) {
    if (snapshot) {
      vi.spyOn(koffi, 'load').mockImplementation(name => {
        const library = loadLibrary(name);
        const func = (definition: string) => {
          const real = library.func(definition);
          if (!definition.includes('NtQuerySystemInformation')) return real;
          return Object.assign(() => undefined, {
            info: real.info,
            async: (kind: number, buffer: Buffer, size: number, needed: number[], done: SnapshotCallback) =>
              snapshot(buffer, after => real.async(kind, buffer, size, needed, after), done),
          });
        };
        return Object.assign(Object.create(library), { func });
      });
    }
    vi.resetModules();
    const { readProcessTable } = await import('./processTree');
    const { readArchiveProcesses } = await import('../services/archiveProcessTracker');
    return { readProcessTable, readArchiveProcesses };
  }

  /** Offset of the table entry for `pid`: next-entry offset at 0, pid at 80. */
  function entryOf(buffer: Buffer, pid: number): number {
    let offset = 0;
    while (buffer.readUInt32LE(offset + 80) !== pid) offset += buffer.readUInt32LE(offset);
    return offset;
  }

  beforeEach(async () => {
    warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    await once(child, 'spawn');
  });

  afterEach(async () => {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('gives a child its parent, path and birth time', async () => {
    const before = Date.now();
    const late = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    try {
      await once(late, 'spawn');
      const after = Date.now();
      const { readProcessTable, readArchiveProcesses } = await readers();
      // A child whose loader has not run yet has only a name.
      const row = await vi.waitFor(async () => {
        const found = (await readProcessTable()).find(item => item.pid === late.pid);
        expect(found?.executable.toLowerCase()).toBe(process.execPath.toLowerCase());
        return found!;
      }, 10_000);

      expect(row.parentPid).toBe(process.pid);
      // Date.now() is rounded down and may lag the kernel clock by a tick.
      expect(row.born).toBeGreaterThanOrEqual(ticks(before - 20));
      expect(row.born).toBeLessThanOrEqual(ticks(after + 20));
      const identity = (await readArchiveProcesses()).find(item => item.pid === late.pid);
      expect(identity).toMatchObject({ parent: process.pid, exited: false });
      expect(identity!.started).toBe(`${String(row.born).slice(0, -1)}0`);
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      late.kill();
    }
  }, 30_000);

  it('keeps the name a program started under after its file is renamed', async () => {
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'pane-process-table-')));
    const program = join(directory, 'agent.exe');
    copyFileSync(process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', program);
    const renamed = spawn(program, ['/d', '/k'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const exited = once(renamed, 'exit');
    try {
      await once(renamed.stdout, 'data');
      renameSync(program, join(directory, 'agent.exe.old'));
      const { readProcessTable } = await readers();
      expect((await readProcessTable()).find(row => row.pid === renamed.pid)?.executable).toBe(program);
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      renamed.kill();
      await exited;
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 30_000);

  it('closes every handle it opens', async () => {
    const count = loadLibrary('kernel32.dll').func('int GetProcessHandleCount(intptr_t, _Out_ uint32_t *)');
    const handles = () => {
      const total = [0];
      count(-1, total); // -1 is this process.
      return total[0];
    };
    const { readProcessTable } = await readers();
    await readProcessTable();
    const before = handles();
    for (let read = 0; read < 20; read++) await readProcessTable();
    // Every read opens dozens of processes, so one leak per process is far over this.
    expect(handles() - before).toBeLessThan(100);
    expect(warnings).not.toHaveBeenCalled();
  }, 30_000);

  it('keeps overlapping reads apart', async () => {
    let calls = 0;
    let startSecond = () => {};
    const { readProcessTable } = await readers((buffer, run, done) => {
      if (++calls === 1) {
        run((error, status) => {
          // The second read fills its own buffer with nonsense before the first one is parsed.
          startSecond();
          done(error, status);
        });
        return;
      }
      startSecond = () => {
        buffer.fill(0xff);
        done(null, -1);
      };
    });
    const first = readProcessTable();
    const second = readProcessTable();
    expect((await first).find(row => row.pid === child.pid)?.parentPid).toBe(process.pid);
    // Only the second one needed PowerShell.
    expect(warnings).toHaveBeenCalledTimes(1);
    await second;
  }, 30_000);

  const faults = {
    'the call fails': (_buffer, _run, done) => done(null, 0xC0000022 | 0),
    'the call throws': (_buffer, _run, done) => done(new Error('worker failed'), 0),
    'the table always outgrows its buffer': (_buffer, _run, done) => done(null, 0xC0000004 | 0),
    'the table is cut short': (buffer, run, done) => run((error, status) => {
      buffer.writeUInt32LE(0x7fffffff, entryOf(buffer, process.pid));
      done(error, status);
    }),
    'a name lies outside the table': (buffer, run, done) => run((error, status) => {
      buffer.writeBigUInt64LE(1n, entryOf(buffer, child.pid!) + 64);
      done(error, status);
    }),
  } satisfies Record<string, SnapshotCall>;

  it.each(Object.entries(faults))('reads the whole table through PowerShell when %s', async (_name, snapshot) => {
    const { readProcessTable } = await readers(snapshot);
    expect((await readProcessTable(20_000)).find(row => row.pid === child.pid)?.parentPid).toBe(process.pid);
    expect(warnings).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('reads through PowerShell when Koffi cannot load', async () => {
    vi.spyOn(koffi, 'load').mockImplementation(() => { throw new Error('koffi.node is missing'); });
    const { readProcessTable, readArchiveProcesses } = await readers();
    const [table, identities] = await Promise.all([readProcessTable(20_000), readArchiveProcesses()]);
    expect(table.find(row => row.pid === child.pid)?.parentPid).toBe(process.pid);
    expect(identities.find(row => row.pid === child.pid)?.parent).toBe(process.pid);
    expect(warnings).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('never presents an unreadable table as an answer', async () => {
    const { readProcessTable, readArchiveProcesses } = await readers(faults['the call fails']);
    vi.stubEnv('PATH', '');
    await expect(readProcessTable()).resolves.toEqual([]);
    await expect(readArchiveProcesses()).rejects.toThrow();
  });

  it('stops waiting for the system call at the timeout', async () => {
    const { readProcessTable } = await readers(() => undefined);
    const started = Date.now();
    await expect(readProcessTable(200)).resolves.toEqual([]);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
