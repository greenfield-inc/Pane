import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../database/models';
import { groupProjects } from './groupProjects';

describe('how a group names a project with no remote', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-group-projects-')); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Pane Test', '-c', 'user.email=pane-test@example.invalid', ...args], { cwd, stdio: 'ignore' });
  function website(client: string, firstCommit?: string): Project {
    const folder = path.join(root, client, 'website');
    fs.mkdirSync(folder, { recursive: true });
    git(folder, 'init', '-q', '-b', 'main');
    if (firstCommit) git(folder, 'commit', '-q', '--allow-empty', '-m', firstCommit);
    return { id: 1, name: client, path: folder, active: false, created_at: '', updated_at: '' };
  }

  it('keeps projects in folders of the same name apart by their first commit', async () => {
    expect((await groupProjects([website('acme', 'Acme'), website('globex', 'Globex')])).map(project => project.name)).toEqual(['acme', 'globex']);
  });

  it('knows a copy of one project, and the project itself as it grows', async () => {
    const acme = website('acme', 'Acme');
    const [{ key }] = await groupProjects([acme]);
    fs.cpSync(path.join(root, 'acme'), path.join(root, 'copy'), { recursive: true });
    git(acme.path, 'commit', '-q', '--allow-empty', '-m', 'More');
    expect(await groupProjects([{ ...acme, path: path.join(root, 'copy', 'website') }, acme])).toEqual([{ key, name: 'acme' }]);
  });

  it('counts each one with no commit yet as its own project', async () => {
    const projects = [website('acme'), website('globex')];
    expect(await groupProjects(projects)).toHaveLength(2);
    expect(await groupProjects(projects)).toEqual(await groupProjects(projects));
  });
});
