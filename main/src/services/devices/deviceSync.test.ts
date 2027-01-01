import { execFileSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { gitSteps } from '../../test/gitBudget';
import { applySnapshot, checkoutHas, snapshotBundle } from './deviceSync';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
}

function syncer(root: string) {
  const worktree = path.join(root, 'worktree');
  const checkout = path.join(root, 'checkout');
  const sync = async (base?: string) => {
    const bundle = await snapshotBundle(worktree, 'pane-a', base, path.join(root, 'bundle'));
    if (!bundle.unchanged) await applySnapshot(checkout, bundle.path, bundle.commit);
    return bundle;
  };
  return { worktree, checkout, sync };
}

// A sync starts 13 Git processes and the repository before it 4 more, which a busy Windows runner takes
// seconds over. Both are made once, and each test works on a copy. Each test's limit is the Git
// processes its own body starts, counted as gitBudget.ts says.
const templates = mkdtempSync(path.join(os.tmpdir(), 'pane-device-sync-template-'));
const fresh = path.join(templates, 'fresh');
const synced = path.join(templates, 'synced');
let firstCommit: string;

beforeAll(() => {
  const worktree = path.join(fresh, 'worktree');
  mkdirSync(worktree, { recursive: true });
  git(worktree, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(worktree, '.gitignore'), 'node_modules/\n');
  writeFileSync(path.join(worktree, 'App.tsx'), 'one');
  writeFileSync(path.join(worktree, 'old.txt'), 'old');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'init');
});
beforeAll(async () => {
  cpSync(fresh, synced, { recursive: true });
  firstCommit = (await syncer(synced).sync()).commit;
});
afterAll(() => { rmSync(templates, { recursive: true, force: true }); });

function copyOf(template: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pane-device-sync-'));
  roots.push(root);
  cpSync(template, root, { recursive: true });
  return syncer(root);
}

describe('device checkout sync', () => {
  it('copies tracked and uncommitted files to the checkout, without ignored ones', async () => {
    const { worktree, checkout, sync } = copyOf(fresh);
    writeFileSync(path.join(worktree, 'App.tsx'), 'two, not committed');
    writeFileSync(path.join(worktree, 'new.txt'), 'untracked');
    mkdirSync(path.join(worktree, 'node_modules'));
    writeFileSync(path.join(worktree, 'node_modules', 'big.js'), 'ignored');
    await sync();
    expect(readFileSync(path.join(checkout, 'App.tsx'), 'utf8')).toBe('two, not committed');
    expect(readFileSync(path.join(checkout, 'new.txt'), 'utf8')).toBe('untracked');
    expect(existsSync(path.join(checkout, 'node_modules'))).toBe(false);
  }, gitSteps(13));

  it('applies a later edit and a deletion as a delta, and keeps the checkout\'s ignored build products', async () => {
    const { worktree, checkout, sync } = copyOf(synced);
    mkdirSync(path.join(checkout, 'node_modules'));
    writeFileSync(path.join(checkout, 'node_modules', 'installed.js'), 'built on the Mac');
    writeFileSync(path.join(worktree, 'App.tsx'), 'three');
    rmSync(path.join(worktree, 'old.txt'));
    expect(await checkoutHas(checkout, firstCommit)).toBe(true);
    await sync(firstCommit);
    expect(readFileSync(path.join(checkout, 'App.tsx'), 'utf8')).toBe('three');
    expect(existsSync(path.join(checkout, 'old.txt'))).toBe(false);
    expect(readFileSync(path.join(checkout, 'node_modules', 'installed.js'), 'utf8')).toBe('built on the Mac');
  }, gitSteps(14));

  it('sends nothing when the worktree has not changed since the last sync', async () => {
    const { sync } = copyOf(synced);
    expect(await sync(firstCommit)).toMatchObject({ unchanged: true, commit: firstCommit });
  });

  it('leaves the person\'s index, branch and stash as they were', async () => {
    const { worktree, sync } = copyOf(fresh);
    writeFileSync(path.join(worktree, 'App.tsx'), 'edited');
    // One command reports HEAD, branch, stash count, and each file's index and worktree state.
    const state = () => git(worktree, 'status', '--porcelain=v2', '--branch', '--show-stash');
    const before = state();
    await sync();
    expect(state()).toBe(before);
  }, gitSteps(15));
});
