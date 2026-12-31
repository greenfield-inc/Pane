import { execFileSync } from 'child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { gitSteps } from '../../test/gitBudget';
import { CommandRunner } from '../../utils/commandRunner';
import { PathResolver } from '../../utils/pathResolver';
import { ensureFastGitConfig, stopFsmonitorDaemon } from '../gitPerformanceConfig';
import { worktreePoolManager } from '../worktreePoolManager';

const roots: string[] = [];
const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });

afterEach(async () => {
  await worktreePoolManager.idle();
  vi.useRealTimers();
});

afterAll(async () => {
  for (const root of roots) {
    const runner = new CommandRunner({ path: root });
    for (const name of readdirSync(join(root, 'worktrees'))) await stopFsmonitorDaemon(join(root, 'worktrees', name), runner);
    rmSync(root, { recursive: true, force: true });
  }
});

type Tree = Map<string, { mode: string; content: string }>;

/** Commits each tree and returns the commits. `parent` is the index of an earlier tree, or null for unrelated history. */
function commitTrees(root: string, commits: Array<{ tree: Tree; parent: number | null }>): string[] {
  let stream = '';
  commits.forEach(({ tree, parent }, index) => {
    stream += `commit refs/heads/made-${index}\nmark :${index + 1}\ncommitter Pane <pane@example.test> ${1_700_000_000 + index} +0000\ndata 1\nm\n`;
    if (parent !== null) stream += `from :${parent + 1}\n`;
    stream += 'deleteall\n';
    for (const [path, { mode, content }] of tree) stream += `M ${mode} inline "${path}"\ndata ${Buffer.byteLength(content)}\n${content}\n`;
  });
  git(root, ['fast-import', '--quiet', '--force'], stream);
  return commits.map((_, index) => git(root, ['rev-parse', `made-${index}`]).trim());
}

/** A repository with line-ending conversion and an LFS-like filter, so content on disk differs from content in Git. */
function repository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pane-pool-')));
  roots.push(root);
  git(root, ['init', '-q', '-b', 'main']);
  for (const [key, value] of [
    ['core.autocrlf', 'true'], ['filter.upper.smudge', 'tr a-z A-Z'], ['filter.upper.clean', 'tr A-Z a-z'], ['filter.upper.required', 'true'],
  ]) git(root, ['config', key, value]);
  mkdirSync(join(root, 'worktrees'));
  return { root, runner: new CommandRunner({ path: root }), resolver: new PathResolver({ path: root }) };
}

/** Everything a person or agent could see in a worktree: files on disk with their bytes and mode, index, status and config. */
function contents(worktree: string) {
  const files = readdirSync(worktree, { recursive: true, encoding: 'utf8' }).filter(path => path !== '.git').sort().map(path => {
    const info = lstatSync(join(worktree, path));
    return [path, info.mode, info.isFile() ? readFileSync(join(worktree, path), 'latin1') : ''];
  });
  return {
    files,
    head: git(worktree, ['rev-parse', 'HEAD']),
    index: git(worktree, ['ls-files', '-s', '-v', '--eol']),
    status: git(worktree, ['status', '--porcelain', '--ignored', '--untracked-files=all']),
    config: git(worktree, ['config', '--list']),
  };
}

const ATTRIBUTES = '*.big filter=upper\n';

function randomTrees(seed: number, count: number): Array<{ tree: Tree; parent: number | null }> {
  let state = seed;
  const random = (limit: number): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % limit;
  };
  const paths = ['a.txt', 'A b.txt', 'run.sh', 'dir/a.txt', 'dir/sub/x.big', 'dir/sub/y.txt', 'dir', 'data.big', 'deep/er/z.sh', 'deep', 'Case.txt', 'case.txt', '.gitignore'];
  const text = (): string => Array.from({ length: 1 + random(4) }, () => `line ${random(9)}${random(5) ? '\n' : '\r\n'}`).join('');
  const commits: Array<{ tree: Tree; parent: number | null }> = [];
  for (let index = 0; index < count; index++) {
    const unrelated = index === 0 || random(4) === 0;
    const parent = unrelated ? null : random(index);
    const tree: Tree = new Map(parent === null ? [['.gitattributes', { mode: '100644', content: ATTRIBUTES }]] : commits[parent].tree);
    for (let change = 0; change < 6; change++) {
      const path = paths[random(paths.length)];
      const existing = [...tree.keys()].filter(key => key !== '.gitattributes');
      const from = existing[random(existing.length || 1)];
      const moved = random(3) === 0 && from ? tree.get(from) : undefined;
      if (moved) tree.delete(from);
      // A path cannot be both a file and a folder, or differ from another only in case.
      for (const other of existing) {
        if (other.toLowerCase() === path.toLowerCase() || other.startsWith(`${path}/`) || path.startsWith(`${other}/`)) tree.delete(other);
      }
      if (moved || random(4)) tree.set(path, moved ?? { mode: random(3) ? '100644' : '100755', content: path === '.gitignore' ? '*.log\n' : text() });
    }
    if (random(5) === 0) tree.set('.gitattributes', { mode: '100644', content: `${ATTRIBUTES}*.txt text eol=${random(2) ? 'lf' : 'crlf'}\n` });
    commits.push({ tree, parent });
  }
  return commits;
}

describe('claiming a reserve worktree', () => {
  it.each([1, 2])('equals a fresh worktree after random base moves (seed %i)', async seed => {
    const { root, runner, resolver } = repository();
    const trees = randomTrees(seed, 4);
    const commits = commitTrees(root, trees);
    git(root, ['update-ref', 'refs/heads/base', commits[0]]);
    await worktreePoolManager.createReserve(root, 'base', undefined, resolver, runner);
    const attributes = (index: number): string | undefined => trees[index].tree.get('.gitattributes')?.content;
    // Git reports some fresh worktrees as modified: a committed CRLF file that attributes now convert.
    let previous = { target: 0, status: git(join(root, 'worktrees', readdirSync(join(root, 'worktrees'))[0]), ['status', '--porcelain']) };
    // Forward through every tree, then back to earlier ones.
    for (const [round, target] of [1, 2, 3, 1, 0].entries()) {
      git(root, ['update-ref', 'refs/heads/base', commits[target]]);
      const fresh = join(root, 'worktrees', `fresh-${round}`);
      git(root, ['worktree', 'add', '-q', '-b', `fresh-${round}`, '--no-track', fresh, commits[target]]);
      const expected = contents(fresh);
      const claimed = await worktreePoolManager.claimReserve(root, 'base', `claimed-${round}`, `claimed-${round}`, undefined, resolver, runner);
      const updatable = !previous.status && !expected.status && attributes(previous.target) === attributes(target);
      expect(claimed !== null, `round ${round}`).toBe(updatable);
      if (claimed) {
        expect(contents(claimed.worktreePath), `round ${round}`).toEqual(expected);
        await worktreePoolManager.idle();
      } else {
        await worktreePoolManager.createReserve(root, 'base', undefined, resolver, runner);
      }
      previous = { target, status: expected.status };
    }
  }, gitSteps(200));

  /** Sets up a fresh worktree only: Git then passes zeros as the previous commit. */
  const HOOK = '#!/bin/sh\ncase $1 in *[!0]*) ;; *) echo made > setup.log ;; esac\n';
  const plain = (content: string): Tree => new Map([
    ['a.txt', { mode: '100644', content }], ['b.txt', { mode: '100644', content: 'b\n' }], ['.gitignore', { mode: '100644', content: '*.log\n' }],
  ]);
  const addHook = (root: string): void => writeFileSync(join(root, '.git', 'hooks', 'post-checkout'), HOOK, { mode: 0o755 });

  /** The base's second commit adds `hooks/post-checkout`, which runs only when a test sets `core.hooksPath`. */
  async function plainReserve(prepare?: (root: string) => void) {
    const { root, runner, resolver } = repository();
    const withHook = plain('two\n').set('hooks/post-checkout', { mode: '100755', content: HOOK });
    const [first, second] = commitTrees(root, [{ tree: plain('one\n'), parent: null }, { tree: withHook, parent: 0 }]);
    git(root, ['update-ref', 'refs/heads/base', first]);
    prepare?.(root);
    await worktreePoolManager.createReserve(root, 'base', undefined, resolver, runner);
    expect(worktreePoolManager.hasReserve(root, 'base')).toBe(true);
    const reserve = join(root, 'worktrees', readdirSync(join(root, 'worktrees'))[0]);
    return {
      root, reserve, runner,
      moveBase: () => git(root, ['update-ref', 'refs/heads/base', second]),
      claim: () => worktreePoolManager.claimReserve(root, 'base', 'claimed', 'claimed', undefined, resolver, runner),
    };
  }

  const waitADay = (): void => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
  };

  type Reserve = Awaited<ReturnType<typeof plainReserve>>;
  it.each<[string, (reserve: Reserve) => void, ((root: string) => void)?]>([
    ['an edited file', ({ reserve }) => appendFileSync(join(reserve, 'b.txt'), 'edit\n')],
    ['an ignored file', ({ reserve }) => writeFileSync(join(reserve, 'x.log'), '')],
    ['an edit hidden by an index flag', ({ reserve }) => {
      git(reserve, ['update-index', '--assume-unchanged', 'b.txt']);
      appendFileSync(join(reserve, 'b.txt'), 'edit\n');
    }],
    ['another branch checked out', ({ reserve }) => git(reserve, ['checkout', '-q', '-b', 'mine'])],
    ['a locked index and a moved base', ({ reserve, moveBase }) => {
      writeFileSync(git(reserve, ['rev-parse', '--path-format=absolute', '--git-path', 'index.lock']).trim(), '');
      moveBase();
    }],
    ['a filter configured since', ({ root }) => git(root, ['config', 'filter.upper.smudge', 'cat'])],
    ['attributes added since', ({ root }) => {
      mkdirSync(join(root, '.git', 'info'), { recursive: true });
      writeFileSync(join(root, '.git', 'info', 'attributes'), '*.txt -text\n');
    }],
    ['a sparse checkout turned on since', ({ root }) => git(root, ['sparse-checkout', 'set', 'dir'])],
    ['a post-checkout hook added since', ({ root }) => addHook(root)],
    ['a post-checkout hook in Git config', () => {}, root => {
      git(root, ['config', 'hook.setup.command', 'true']);
      git(root, ['config', 'hook.setup.event', 'post-checkout']);
    }],
    ['a post-checkout hook that arrives with the base', ({ moveBase }) => moveBase(), root => git(root, ['config', 'core.hooksPath', 'hooks'])],
    ['a setting of its own', ({ reserve }) => git(reserve, ['config', '--worktree', 'core.eol', 'lf']), root => git(root, ['config', 'extensions.worktreeConfig', 'true'])],
    ['settings that depend on the branch name', () => {}, root => git(root, ['config', 'includeIf.onbranch:release/**.path', 'release.config'])],
  ])('discards a day-old reserve with %s', async (_label, change, prepare) => {
    const reserve = await plainReserve(prepare);
    change(reserve);
    waitADay();

    expect(await reserve.claim()).toBeNull();
    expect(readdirSync(join(reserve.root, 'worktrees'))).toEqual([]);
  }, gitSteps(35));

  it('leaves the project alone when the reserve folder is no longer a worktree', async () => {
    const reserve = await plainReserve();
    rmSync(reserve.reserve, { recursive: true, force: true });
    mkdirSync(reserve.reserve);
    reserve.moveBase();
    const before = git(reserve.root, ['symbolic-ref', 'HEAD']);

    expect(await reserve.claim()).toBeNull();
    expect(git(reserve.root, ['symbolic-ref', 'HEAD'])).toBe(before);
  }, gitSteps(35));

  it('keeps a day-old reserve after Pane writes its own Git settings', async () => {
    const reserve = await plainReserve();
    await ensureFastGitConfig(reserve.root, reserve.runner);
    waitADay();

    expect(await reserve.claim()).not.toBeNull();
  }, gitSteps(45));

  it('hands out files a post-checkout hook wrote only while they are fresh', async () => {
    const recent = await plainReserve(addHook);
    const claimed = await recent.claim();
    expect(readdirSync(claimed?.worktreePath ?? '')).toContain('setup.log');

    const old = await plainReserve(addHook);
    waitADay();
    expect(await old.claim()).toBeNull();
  }, gitSteps(70));
});
