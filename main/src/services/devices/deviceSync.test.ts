import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitSteps } from '../../test/gitBudget';
import { applySnapshot, checkoutHas, snapshotBundle } from './deviceSync';

const roots: string[] = [];
const inflight = new Set<Promise<unknown>>();
afterEach(async () => {
  // Wait for any in-flight git child processes to exit before removing temp folders (avoids Windows EBUSY).
  while (inflight.size > 0) await Promise.allSettled([...inflight]);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function track<T>(work: Promise<T>): Promise<T> {
  inflight.add(work);
  void work.finally(() => inflight.delete(work));
  return work;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pane-device-sync-'));
  roots.push(root);
  const worktree = path.join(root, 'worktree');
  const checkout = path.join(root, 'checkout');
  mkdirSync(worktree);
  git(worktree, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(worktree, '.gitignore'), 'node_modules/\n');
  writeFileSync(path.join(worktree, 'App.tsx'), 'one');
  writeFileSync(path.join(worktree, 'old.txt'), 'old');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'init');
  const sync = (base?: string) => track((async () => {
    const bundle = await snapshotBundle(worktree, 'pane-a', base, path.join(root, 'bundle'));
    if (!bundle.unchanged) await applySnapshot(checkout, bundle.path, bundle.commit);
    return bundle;
  })());
  return { worktree, checkout, sync };
}

// Measured via GIT_TRACE2_EVENT: the delta-sync test starts 31 real git processes.
describe('device checkout sync', { timeout: gitSteps(31) }, () => {
  it('copies tracked and uncommitted files to the checkout, without ignored ones', async () => {
    const { worktree, checkout, sync } = setup();
    writeFileSync(path.join(worktree, 'App.tsx'), 'two, not committed');
    writeFileSync(path.join(worktree, 'new.txt'), 'untracked');
    mkdirSync(path.join(worktree, 'node_modules'));
    writeFileSync(path.join(worktree, 'node_modules', 'big.js'), 'ignored');
    await sync();
    expect(readFileSync(path.join(checkout, 'App.tsx'), 'utf8')).toBe('two, not committed');
    expect(readFileSync(path.join(checkout, 'new.txt'), 'utf8')).toBe('untracked');
    expect(existsSync(path.join(checkout, 'node_modules'))).toBe(false);
  });

  it('applies a later edit and a deletion as a delta, and keeps the checkout\'s ignored build products', async () => {
    const { worktree, checkout, sync } = setup();
    const { commit: first } = await sync();
    mkdirSync(path.join(checkout, 'node_modules'));
    writeFileSync(path.join(checkout, 'node_modules', 'installed.js'), 'built on the Mac');
    writeFileSync(path.join(worktree, 'App.tsx'), 'three');
    rmSync(path.join(worktree, 'old.txt'));
    expect(await checkoutHas(checkout, first)).toBe(true);
    await sync(first);
    expect(readFileSync(path.join(checkout, 'App.tsx'), 'utf8')).toBe('three');
    expect(existsSync(path.join(checkout, 'old.txt'))).toBe(false);
    expect(readFileSync(path.join(checkout, 'node_modules', 'installed.js'), 'utf8')).toBe('built on the Mac');
  });

  it('sends nothing when the worktree has not changed since the last sync', async () => {
    const { sync } = setup();
    const first = await sync();
    const again = await sync(first.commit);
    expect(again).toMatchObject({ unchanged: true, commit: first.commit });
  });

  it('leaves the person\'s index, branch and stash as they were', async () => {
    const { worktree, sync } = setup();
    writeFileSync(path.join(worktree, 'App.tsx'), 'edited');
    const before = { status: git(worktree, 'status', '--porcelain'), head: git(worktree, 'rev-parse', 'HEAD'), branch: git(worktree, 'branch', '--show-current'), stash: git(worktree, 'stash', 'list') };
    await sync();
    expect({ status: git(worktree, 'status', '--porcelain'), head: git(worktree, 'rev-parse', 'HEAD'), branch: git(worktree, 'branch', '--show-current'), stash: git(worktree, 'stash', 'list') }).toEqual(before);
  });
});
