import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SnapshotCallback = (error: Error | null, status: number) => void;
/** Stands in for the system call. `run` makes the real one into the same buffer. */
type SnapshotCall = (buffer: Buffer, run: (done: SnapshotCallback) => void, done: SnapshotCallback) => void;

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

  /** Offset of the table entry for `pid`, and of the one before it: next-entry offset at 0, pid at 80. */
  function entryOf(buffer: Buffer, pid: number) {
    let offset = 0;
    let previous = 0;
    while (buffer.readUInt32LE(offset + 80) !== pid) {
      previous = offset;
      offset += buffer.readUInt32LE(offset);
    }
    return { offset, previous };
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
    const { readProcessTable, readArchiveProcesses } = await readers();
    const row = (await readProcessTable()).find(item => item.pid === child.pid);
    const born = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${child.pid}).StartTime.ToUniversalTime().Ticks`],
      { encoding: 'utf8', windowsHide: true }).trim();

    expect(row).toMatchObject({ parentPid: process.pid, uid: null });
    expect(row?.executable.toLowerCase()).toBe(realpathSync.native(process.execPath).toLowerCase());
    expect(String(row?.born)).toBe(born);
    // Identities saved from PowerShell's list end at microseconds.
    expect((await readArchiveProcesses()).find(item => item.pid === child.pid))
      .toEqual({ pid: child.pid, parent: process.pid, started: `${born.slice(0, -1)}0`, exited: false });
    expect(warnings).not.toHaveBeenCalled();
  }, 60_000);

  /** Starts a copy of cmd.exe as `file`, or through the link `startAs`, and returns the path listed for it after `change`. */
  async function listedPath(file: string, options: { startAs?: string; change?: (directory: string) => void }): Promise<string | undefined> {
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'pane-process-table-')));
    try {
      copyFileSync(process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', join(directory, file));
      if (options.startAs) symlinkSync(join(directory, file), join(directory, options.startAs), 'file');
      const program = spawn(join(directory, options.startAs ?? file), ['/d', '/k'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      const exited = once(program, 'exit');
      try {
        await once(program.stdout, 'data');
        options.change?.(directory);
        const { readProcessTable } = await readers();
        const path = (await readProcessTable()).find(row => row.pid === program.pid)?.executable;
        expect(warnings).not.toHaveBeenCalled();
        return path && relative(directory, path);
      } finally {
        program.kill();
        await exited;
      }
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  it('keeps the name a program started under after its file is renamed', async () => {
    const rename = (directory: string) => renameSync(join(directory, 'agent.exe'), join(directory, 'agent.exe.old'));
    expect(await listedPath('agent.exe', { change: rename })).toBe('agent.exe');
  }, 30_000);

  it('names Codex when winget\'s link started it', async () => {
    expect(await listedPath('codex-x86_64-pc-windows-msvc.exe', { startAs: 'codex.exe' })).toBe('codex.exe');
  }, 30_000);

  it('keeps the build suffix of any other program', async () => {
    // Without it, a close check would take this one for a console host and skip it.
    const file = 'conhost-x86_64-pc-windows-msvc.exe';
    expect(await listedPath(file, {})).toBe(file);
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
    'the list ends before the child': (buffer, run, done) => run((error, status) => {
      buffer.writeUInt32LE(0, entryOf(buffer, child.pid!).previous);
      done(error, status);
    }),
    'an entry reaches past the table': (buffer, run, done) => run((error, status) => {
      buffer.writeUInt32LE(0x7fffffff, entryOf(buffer, process.pid).offset);
      done(error, status);
    }),
    'a name lies outside the table': (buffer, run, done) => run((error, status) => {
      buffer.writeBigUInt64LE(1n, entryOf(buffer, child.pid!).offset + 64);
      done(error, status);
    }),
    'a name is longer than its maximum': (buffer, run, done) => run((error, status) => {
      const { offset } = entryOf(buffer, child.pid!);
      buffer.writeUInt16LE(buffer.readUInt16LE(offset + 58) + 2, offset + 56);
      done(error, status);
    }),
    'the first entry covers the second': (buffer, run, done) => run((error, status) => {
      const second = buffer.readUInt32LE(0);
      buffer.writeUInt32LE(second + buffer.readUInt32LE(second), 0);
      done(error, status);
    }),
    'a second process has pid 0': (buffer, run, done) => run((error, status) => {
      buffer.writeUInt32LE(0, entryOf(buffer, child.pid!).offset + 80);
      done(error, status);
    }),
    'a process has no birth time': (buffer, run, done) => run((error, status) => {
      buffer.writeBigInt64LE(0n, entryOf(buffer, child.pid!).offset + 32);
      done(error, status);
    }),
  } satisfies Record<string, SnapshotCall>;

  it.each(Object.entries(faults))('reads the whole table through PowerShell when %s', async (_name, snapshot) => {
    const { readProcessTable } = await readers(snapshot);
    expect((await readProcessTable(50_000)).find(row => row.pid === child.pid)?.parentPid).toBe(process.pid);
    expect(warnings).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('reads through PowerShell when Koffi cannot load', async () => {
    vi.spyOn(koffi, 'load').mockImplementation(() => { throw new Error('koffi.node is missing'); });
    const { readProcessTable, readArchiveProcesses } = await readers();
    // PowerShell can pass this read's own 5 s limit on a busy computer.
    const identities = await vi.waitFor(() => readArchiveProcesses(), 50_000);
    const table = await readProcessTable(50_000);
    expect(table.find(row => row.pid === child.pid)?.parentPid).toBe(process.pid);
    expect(identities.find(row => row.pid === child.pid)?.parent).toBe(process.pid);
  }, 110_000);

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
