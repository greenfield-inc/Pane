import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectProjectConfig } from './projectConfigDetector';
import type { ProjectEnvironment } from '../utils/pathResolver';

describe('projectConfigDetector scripts.install', () => {
  let root: string;
  const environment: ProjectEnvironment = process.platform === 'win32' ? 'windows' : 'linux';

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'pane-project-config-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['a custom command', 'pnpm install --frozen-lockfile', 'pnpm install --frozen-lockfile'],
    ['false', false, false],
    ['a whitespace-only command', '  \n  ', false],
  ])('reads %s even when it is the only script', async (_name, install, expected) => {
    writeFileSync(path.join(root, 'pane.json'), JSON.stringify({ scripts: { install } }));

    await expect(detectProjectConfig(root, environment)).resolves.toMatchObject({
      source: 'pane.json',
      install: expected,
    });
  });

  it.each([true, 42, null, {}, []])('rejects invalid install value %j without throwing', async (install) => {
    writeFileSync(path.join(root, 'pane.json'), JSON.stringify({ scripts: { install } }));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(detectProjectConfig(root, environment)).resolves.toBeNull();
  });
});
