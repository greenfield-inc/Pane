import { Dir, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureSizesHere } from './sizeWalker';
import { recheckItem, scanStorage, type InventoryDeps, type InventoryPane } from './storageInventory';

const DAY = 86_400_000;
// Real time: the scan compares this with the birth time of folders the test creates now.
const NOW = Date.now();

let root: string;
const file = (rel: string, bytes: number, ageDays = 0) => {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, Buffer.alloc(bytes));
  const at = new Date(NOW - ageDays * DAY);
  utimesSync(full, at, at);
  return full;
};
const dirAge = (rel: string, ageDays: number) => {
  const at = new Date(NOW - ageDays * DAY);
  utimesSync(path.join(root, rel), at, at);
};

beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'pane-inventory-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('continues measuring other roots after a directory read or close fails', () => {
  const broken = path.dirname(file('broken/file', 10));
  const healthy = path.dirname(file('healthy/file', 40));
  const close = Dir.prototype.closeSync;
  const read = vi.spyOn(Dir.prototype, 'readSync').mockImplementationOnce(() => { throw new Error('read failed'); });
  const closing = vi.spyOn(Dir.prototype, 'closeSync').mockImplementationOnce(function (this: Dir) {
    close.call(this);
    throw new Error('close failed');
  });
  try {
    expect(measureSizesHere([{ path: broken }, { path: healthy }]).map(result => result.totalBytes)).toEqual([0, 40]);
  } finally {
    read.mockRestore();
    closing.mockRestore();
  }
});

function deps(panes: InventoryPane[], overrides: Partial<InventoryDeps> = {}): InventoryDeps {
  return {
    now: () => NOW,
    paneDir: path.join(root, 'pane'),
    panes: () => panes,
    worktreeRoots: () => [path.join(root, 'repo', 'worktrees')],
    agentTempRoots: () => [path.join(root, 'claude-temp')],
    installPath: () => null,
    cleanOpenAt: () => null,
    archiveJobsInFlight: () => new Set(),
    readUpdates: async () => [],
    appVersion: () => '2.5.0',
    listGitWorktrees: async () => [],
    ignoredDirs: async () => [],
    processCwds: async () => [],
    otherTools: async () => [],
    appScratchDir: id => path.join(root, 'pane', 'scratch', id),
    measure: async requests => measureSizesHere(requests),
    ...overrides,
  };
}

const pane = (id: string, name: string, extra: Partial<InventoryPane> = {}): InventoryPane & { worktreePath: string } => ({
  id, name, projectPath: path.join(root, 'repo'), branch: name,
  archived: false, paused: false, updatedAt: NOW - 30 * DAY, isMainRepo: false, ownedByPane: true, ...extra, worktreePath: path.join(root, 'repo', 'worktrees', name),
});

describe('scanStorage', () => {
  it('splits an open Pane into dependencies, build outputs and scratch', async () => {
    file('repo/worktrees/homepage/src/a.ts', 1000);
    file('repo/worktrees/homepage/node_modules/x/index.js', 5000);
    file('repo/worktrees/homepage/dist/out.js', 3000);
    file('repo/worktrees/homepage/.pane/scratch/qa.png', 2000);
    file('pane/scratch/p1/log.txt', 700);
    const inventory = await scanStorage(deps([pane('p1', 'homepage')], { ignoredDirs: async () => ['dist/', 'node_modules/', '.pane/'] }));
    expect(inventory.panes).toEqual([expect.objectContaining({
      sessionId: 'p1', worktreeBytes: 11000, dependencyBytes: 5000, buildOutputBytes: 3000, scratchBytes: 2700, agentTempBytes: 0,
    })]);
    expect(inventory.buckets).toMatchObject({ paneWorktrees: 4000, dependencies: 5000, qaAndScratch: 2700 });
    expect(inventory.items).toEqual([]);
  });

  it('attributes agent temp by folder name and offers only what belongs to gone Panes or sat idle 2 days', async () => {
    const open = pane('p1', 'homepage');
    const gone = pane('p2', 'old-feature', { archived: true });
    mkdirSync(open.worktreePath, { recursive: true });
    const tempOf = (p: { worktreePath: string }) => `claude-temp/${p.worktreePath.replace(/[^a-zA-Z0-9]/gu, '-')}`;
    file(`${tempOf(open)}/tasks/a.out`, 400);
    file(`${tempOf(gone)}/tasks/b.out`, 900);
    file('claude-temp/qa1.noindex/home/big.bin', 3000, 3);
    dirAge('claude-temp/qa1.noindex/home', 3);
    dirAge('claude-temp/qa1.noindex', 3);
    file('claude-temp/fresh.noindex/x.bin', 100);
    const busyCwd = path.join(root, 'claude-temp', 'busy.noindex', 'work');
    file('claude-temp/busy.noindex/work/y.bin', 100, 5);
    dirAge('claude-temp/busy.noindex/work', 5);
    dirAge('claude-temp/busy.noindex', 5);
    // The temp root is reached through a symlink (macOS /tmp -> /private/tmp) while the process reports the real path.
    symlinkSync(path.join(root, 'claude-temp'), path.join(root, 'temp-link'));

    const inventory = await scanStorage(deps([open, gone], {
      agentTempRoots: () => [path.join(root, 'temp-link')],
      processCwds: async () => [busyCwd],
    }));
    expect(inventory.panes[0].agentTempBytes).toBe(400);
    expect(inventory.items.map(item => [item.kind, item.tier, path.basename(item.path), item.sessionId, item.sizeBytes])).toEqual([
      ['agent-temp', 2, 'qa1.noindex', null, 3000],
      ['agent-temp', 2, path.basename(tempOf(gone)), 'p2', 900],
    ]);
  });

  it('offers no agent temp or paused scratch when running processes could not be listed', async () => {
    const paused = pane('p1', 'homepage', { paused: true });
    file('repo/worktrees/homepage/.pane/scratch/qa.png', 2000);
    file('claude-temp/qa1.noindex/big.bin', 3000, 3);
    dirAge('claude-temp/qa1.noindex', 3);
    const inventory = await scanStorage(deps([paused], { processCwds: async () => null }));
    expect(inventory.items).toEqual([]);
    expect(inventory.buckets.agentTemp).toBe(3000);
  });

  it('never offers the temp folder of an open main-repo Pane', async () => {
    const mainRepo = { ...pane('m1', 'repo', { isMainRepo: true }), worktreePath: path.join(root, 'repo') };
    mkdirSync(mainRepo.worktreePath, { recursive: true });
    const temp = `claude-temp/${mainRepo.worktreePath.replace(/[^a-zA-Z0-9]/gu, '-')}`;
    file(`${temp}/scratchpad/notes.md`, 500, 3);
    dirAge(`${temp}/scratchpad`, 3);
    dirAge(temp, 3);
    const inventory = await scanStorage(deps([mainRepo]));
    expect(inventory.items).toEqual([]);
  });

  it('removes replaced update copies and old backups alone, and only shows copies Pane did not write', async () => {
    file('pane/updates/u-old/snapshot/data/sessions.db', 9000);
    file('pane/updates/u-new/status.json', 10);
    file('pane/sessions.db.pre-panel-buffers-1.bak', 1800, 40);
    file('pane/sessions.db.before-repair', 1300, 3);
    file('pane/sessions.db', 500);
    const inventory = await scanStorage(deps([], {
      readUpdates: async () => [
        { id: 'u-old', phase: 'needs-attention', updatedAt: NOW - 15 * DAY, version: '2.5.0', fromVersion: '2.4.0', installed: true },
        { id: 'u-new', phase: 'complete', updatedAt: NOW - 1 * DAY, version: '2.5.0', fromVersion: '2.5.0', installed: true },
      ],
      cleanOpenAt: () => NOW - DAY,
    }));
    expect(inventory.items.map(item => [item.kind, item.tier, path.basename(item.path), item.sizeBytes])).toEqual([
      ['update-snapshot', 1, 'u-old', 9000],
      ['migration-backup', 1, 'sessions.db.pre-panel-buffers-1.bak', 1800],
      ['foreign-pane-data', 3, 'sessions.db.before-repair', 1300],
    ]);
  });

  it('removes a failed update\'s copies once the running Pane is newer, with no completed update after it', async () => {
    file('pane/updates/u-failed/snapshot/data/sessions.db', 7000);
    file('Applications/Pane.app.before-u-failed/Contents/Info.plist', 300);
    file('Applications/Pane.app/Contents/Info.plist', 300);
    const inventory = await scanStorage(deps([], {
      readUpdates: async () => [{ id: 'u-failed', phase: 'needs-attention', updatedAt: NOW - 15 * DAY, version: '2.4.0', fromVersion: '2.3.0', installed: true }],
      installPath: () => path.join(root, 'Applications', 'Pane.app'),
      appVersion: () => '2.5.0',
    }));
    expect(inventory.items.map(item => [item.kind, item.tier, path.basename(item.path), item.sizeBytes])).toEqual([
      ['update-snapshot', 1, 'u-failed', 7000],
      ['update-snapshot', 1, 'Pane.app.before-u-failed', 300],
    ]);
  });

  it('leaves folders in Pane\'s data folder out of the worktree scan', async () => {
    file('pane/sessions/pane-chat/notes.md', 500);
    file('pane/sessions/orchestration-session-1/notes.md', 500);
    const chat = pane('c1', 'chat', { worktreePath: path.join(root, 'pane', 'sessions', 'pane-chat') });
    const inventory = await scanStorage(deps([{ ...chat, worktreePath: path.join(root, 'pane', 'sessions', 'pane-chat') }], {
      worktreeRoots: () => [path.join(root, 'pane', 'sessions')],
    }));
    expect(inventory.items.filter(item => item.kind === 'foreign-worktree')).toEqual([]);
  });

  it('offers a folder at an archived Pane\'s path only when git shows it as that Pane\'s worktree', async () => {
    const mine = pane('p3', 'merged-feature', { archived: true, updatedAt: Date.now() + DAY });
    const recreated = pane('p4', 'reused-name', { archived: true, updatedAt: Date.now() + DAY });
    file('repo/worktrees/merged-feature/a.txt', 600);
    file('repo/worktrees/reused-name/a.txt', 700);
    file('repo/worktrees/agent-made/a.txt', 800);
    const inventory = await scanStorage(deps([mine, recreated], {
      listGitWorktrees: async () => [
        { path: mine.worktreePath, branch: 'merged-feature' },
        { path: recreated.worktreePath, branch: 'someone-else' },
        { path: path.join(root, 'repo', 'worktrees', 'agent-made'), branch: 'agent-made' },
      ],
    }));
    expect(inventory.items.map(item => [item.kind, item.tier, path.basename(item.path)])).toEqual([
      ['archived-pane-folder', 2, 'merged-feature'],
      ['foreign-worktree', 3, 'agent-made'],
      ['foreign-worktree', 3, 'reused-name'],
    ]);
  });


  it('never offers an adopted worktree kept at an archived Pane\'s path', async () => {
    const adopted = pane('p5', 'my-feature', { archived: true, updatedAt: NOW + DAY, ownedByPane: false });
    file('repo/worktrees/my-feature/work.txt', 600);
    const inventory = await scanStorage(deps([adopted], { listGitWorktrees: async () => [{ path: adopted.worktreePath, branch: 'my-feature' }] }));
    expect(inventory.items.map(item => [item.kind, item.tier])).toEqual([['foreign-worktree', 3]]);
  });

  it('credits a temp folder to the open Pane when an archived Pane had the same path', async () => {
    const old = pane('old', 'feat', { archived: true });
    const current = pane('new', 'feat');
    mkdirSync(current.worktreePath, { recursive: true });
    file(`claude-temp/${current.worktreePath.replace(/[^a-zA-Z0-9]/gu, '-')}/a.out`, 300);
    const inventory = await scanStorage(deps([old, current]));
    expect(inventory.items).toEqual([]);
    expect(inventory.panes[0]).toMatchObject({ sessionId: 'new', agentTempBytes: 300 });
  });

  it('offers the scratch of a paused Pane and never of an open one', async () => {
    file('repo/worktrees/paused/.pane/scratch/qa/a.bin', 500);
    file('repo/worktrees/working/.pane/scratch/qa/b.bin', 500);
    const inventory = await scanStorage(deps([pane('p1', 'paused', { paused: true }), pane('p2', 'working')]));
    expect(inventory.items.map(item => [item.kind, item.sessionId, path.relative(root, item.path)])).toEqual([
      ['paused-scratch', 'p1', path.join('repo', 'worktrees', 'paused', '.pane', 'scratch')],
    ]);
  });

  it('rechecks an item before cleanup: gone, Pane restored or unpaused, opened again, or touched recently', async () => {
    const loose = file('claude-temp/loose/a.bin', 10, 3);
    dirAge('claude-temp/loose', 3);
    const looseItem = { id: 'x', kind: 'agent-temp' as const, tier: 2 as const, path: path.dirname(loose), sizeBytes: 10, modifiedAt: 0, sessionId: null, reason: '' };
    const archived = pane('p2', 'old', { archived: true });
    const recheck = { now: () => NOW, panes: () => [archived], listGitWorktrees: async () => [], measure: async (requests: Parameters<typeof measureSizesHere>[0]) => measureSizesHere(requests) };
    expect(await recheckItem(looseItem, recheck)).toBeNull();
    file('claude-temp/loose/new.bin', 10, 0);
    expect(await recheckItem(looseItem, recheck)).toBe('Something in it changed in the last 2 days.');
    expect(await recheckItem({ ...looseItem, sessionId: 'p2' }, { ...recheck, panes: () => [{ ...archived, archived: false }] })).toBe('Its Pane is no longer archived.');
    expect(await recheckItem({ ...looseItem, path: path.join(root, 'nope') }, recheck)).toBe('It is already gone.');
    const scratch = { ...looseItem, kind: 'paused-scratch' as const, path: path.dirname(loose), sessionId: 'p1' };
    expect(await recheckItem(scratch, { ...recheck, panes: () => [pane('p1', 'a', { paused: true })] })).toBeNull();
    expect(await recheckItem(scratch, { ...recheck, panes: () => [pane('p1', 'a')] })).toBe('Its Pane is no longer paused.');
  });

  it('rechecks that an archived Pane\'s temp and folder still belong to it and to no Pane opened since', async () => {
    // Birth times are real, so the archive time is set from the real clock.
    const old = pane('p3', 'feat', { archived: true, updatedAt: Date.now() + DAY });
    file('repo/worktrees/feat/a.txt', 600);
    const tempPath = path.dirname(file(`claude-temp/${old.worktreePath.replace(/[^a-zA-Z0-9]/gu, '-')}/a.out`, 300));
    const temp = { id: 't', kind: 'agent-temp' as const, tier: 2 as const, path: tempPath, sizeBytes: 300, modifiedAt: 0, sessionId: 'p3', reason: '' };
    const leftover = { ...temp, id: 'f', kind: 'archived-pane-folder' as const, path: old.worktreePath, projectPath: old.projectPath };
    const gitShows = async () => [{ path: old.worktreePath, branch: 'feat' }];
    const recheck = { now: () => NOW, panes: () => [old], listGitWorktrees: gitShows };
    expect(await recheckItem(temp, recheck)).toBeNull();
    expect(await recheckItem(leftover, recheck)).toBeNull();

    // A new Pane opened at the same path on the kept branch.
    const reopened = { ...recheck, panes: () => [old, pane('p4', 'feat')] };
    expect(await recheckItem(temp, reopened)).toBe('A Pane that is open now uses it.');
    expect(await recheckItem(leftover, reopened)).toBe('A Pane that is open now uses it.');
    expect(await recheckItem(leftover, { ...recheck, listGitWorktrees: async () => [{ path: old.worktreePath, branch: 'other' }] }))
      .toBe('Git no longer shows it as that archived Pane\'s worktree.');
    expect(await recheckItem(leftover, { ...recheck, panes: () => [{ ...old, updatedAt: Date.now() - 30 * DAY }] }))
      .toBe('Git no longer shows it as that archived Pane\'s worktree.');
    expect(await recheckItem(leftover, { ...recheck, listGitWorktrees: async () => { throw new Error('git failed'); } }))
      .toBe('Pane could not check it with git.');
  });

  describe('a folder a failed worktree removal left behind', () => {
    /** What archive left on Windows: the Pane's folder, holding only a file something had open. */
    const plant = (name: string, ageDays: number, extra: Partial<InventoryPane> = {}) => {
      file(`repo/worktrees/${name}/node_modules/electron/default_app.asar`, 900, ageDays);
      settle(name, ageDays);
      // Birth times are real, so the archive time is set from the real clock.
      return pane(`id-${name}`, name, { archived: true, updatedAt: Date.now() + DAY, ...extra });
    };
    const settle = (name: string, ageDays: number) => {
      for (const rel of ['node_modules/electron', 'node_modules', '']) dirAge(path.join('repo', 'worktrees', name, rel), ageDays);
    };
    const mainCheckout = () => ({ path: path.join(root, 'repo'), branch: 'main' });

    it('is offered once git no longer lists it, it holds no checkout, and nothing in it changed for a day', async () => {
      const orphan = plant('orphan', 3);
      const fresh = plant('fresh', 0);
      const checkout = plant('checkout', 3);
      file('repo/worktrees/checkout/.git', 40, 3);
      settle('checkout', 3);
      const registered = plant('registered', 3);
      const adopted = plant('adopted', 3, { ownedByPane: false });
      const inventory = await scanStorage(deps([orphan, fresh, checkout, registered, adopted], {
        listGitWorktrees: async () => [mainCheckout(), { path: registered.worktreePath, branch: 'someone-else' }],
      }));
      expect(inventory.items.map(item => [item.kind, item.tier, path.basename(item.path)]).sort()).toEqual([
        ['foreign-worktree', 3, 'adopted'],
        ['foreign-worktree', 3, 'checkout'],
        ['foreign-worktree', 3, 'fresh'],
        ['foreign-worktree', 3, 'registered'],
        ['orphaned-worktree-folder', 2, 'orphan'],
      ]);
      expect(inventory.items.find(item => item.kind === 'orphaned-worktree-folder')).toMatchObject({ sessionId: 'id-orphan', sizeBytes: 900 });
      // The hint names a step that can work: git's own command only for a folder git still lists.
      const hint = (name: string) => inventory.items.find(item => path.basename(item.path) === name)?.howToFree;
      expect(hint('registered')).toBe(`git worktree remove "${registered.worktreePath}"`);
      expect(hint('checkout')).toBe(`Git does not list it as a worktree. Delete ${checkout.worktreePath} once you no longer need it.`);
    });

    it('is never offered when git could not be asked, or while a process works in it', async () => {
      const orphan = plant('orphan', 3);
      const kinds = async (overrides: Partial<InventoryDeps>) => (await scanStorage(deps([orphan], overrides))).items.map(item => item.kind);
      expect(await kinds({ listGitWorktrees: async () => { throw new Error('git failed'); } })).toEqual(['foreign-worktree']);
      // An empty answer is no answer: git always lists the main checkout.
      expect(await kinds({ listGitWorktrees: async () => [] })).toEqual(['foreign-worktree']);
      expect(await kinds({ listGitWorktrees: async () => [mainCheckout()], processCwds: async () => [path.join(orphan.worktreePath, 'node_modules')] })).toEqual(['foreign-worktree']);
      expect(await kinds({ listGitWorktrees: async () => [mainCheckout()], processCwds: async () => null })).toEqual(['foreign-worktree']);
      expect(await kinds({ listGitWorktrees: async () => [mainCheckout()] })).toEqual(['orphaned-worktree-folder']);
    });

    it('matches git\'s spelling of a Windows path, so a listed worktree is never taken for an orphan', async () => {
      const orphan = plant('orphan', 3);
      const listed = process.platform === 'win32' ? orphan.worktreePath.toUpperCase().replaceAll('\\', '/') : orphan.worktreePath;
      const inventory = await scanStorage(deps([orphan], { listGitWorktrees: async () => [mainCheckout(), { path: listed, branch: 'other' }] }));
      expect(inventory.items.map(item => item.kind)).toEqual(['foreign-worktree']);
    });

    it('is checked again before it is removed', async () => {
      const orphan = plant('orphan', 3);
      const item = { id: 'o', kind: 'orphaned-worktree-folder' as const, tier: 2 as const, path: orphan.worktreePath, sizeBytes: 900, modifiedAt: 0, sessionId: orphan.id, reason: '' };
      const recheck = { now: () => NOW, panes: () => [orphan], listGitWorktrees: async () => [mainCheckout()], measure: async (requests: readonly { path: string }[]) => measureSizesHere(requests) };
      expect(await recheckItem(item, recheck)).toBeNull();
      expect(await recheckItem(item, { ...recheck, panes: () => [{ ...orphan, archived: false }] })).toBe('Its Pane is no longer archived.');
      expect(await recheckItem(item, { ...recheck, panes: () => [orphan, pane('p9', 'orphan')] })).toBe('A Pane that is open now uses it.');
      expect(await recheckItem(item, { ...recheck, listGitWorktrees: async () => [mainCheckout(), { path: orphan.worktreePath, branch: 'orphan' }] })).toBe('Git shows it as a worktree now.');
      expect(await recheckItem(item, { ...recheck, listGitWorktrees: async () => [] })).toBe('Pane could not check it with git.');
      expect(await recheckItem(item, { ...recheck, listGitWorktrees: async () => { throw new Error('git failed'); } })).toBe('Pane could not check it with git.');
      file('repo/worktrees/orphan/new-work.txt', 10, 0);
      expect(await recheckItem(item, recheck)).toBe('Something in it changed in the last day.');
      file('repo/worktrees/orphan/.git', 40, 3);
      expect(await recheckItem(item, recheck)).toBe('It holds a git checkout now.');
    });
  });
});
