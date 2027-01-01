import { createWriteStream, mkdtempSync, mkdirSync, rmSync, writeFileSync, type WriteStream } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ConfigManager } from '../services/configManager';
import { formatForDatabase } from '../../../shared/utils/timestampUtils';

const previousPaneDir = process.env.PANE_DIR;

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  if (previousPaneDir === undefined) delete process.env.PANE_DIR;
  else process.env.PANE_DIR = previousPaneDir;
});

it('keeps a failed log write from crashing the process, including after rotation', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pane-logger-'));
  process.env.PANE_DIR = root;
  const logs = path.join(root, 'logs');
  mkdirSync(logs);
  const day = formatForDatabase().split('T')[0];
  writeFileSync(path.join(logs, `pane-${day}.log`), Buffer.alloc(10 * 1024 * 1024));
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.resetModules();
  const streams: WriteStream[] = [];
  const { Logger } = await import('./logger');
  // SAFETY: construction only stores this stub. The test never calls verbose().
  const logger = new Logger({ isVerbose: () => false } as ConfigManager, (file, options) => {
    const stream = createWriteStream(file, options);
    streams.push(stream);
    return stream;
  });
  try {
    expect(streams[0]?.listenerCount('error')).toBe(1);
    logger.info('rotate the full log');
    expect(streams).toHaveLength(2);
    expect(streams[1].listenerCount('error')).toBe(1);
    const failure = Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    expect(() => streams[1].emit('error', failure)).not.toThrow();
    expect(consoleError).toHaveBeenCalledWith('[Logger] Failed to write to log file:', failure);
  } finally {
    await Promise.all(streams.map(stream => new Promise<void>(resolve => {
      stream.once('close', () => resolve());
      stream.destroy();
    })));
    rmSync(root, { recursive: true, force: true });
  }
});
