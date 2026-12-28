import { readFile } from 'fs/promises';
import path from 'path';
import { expect, it } from 'vitest';
import { WORKER_NOTE } from './sessionWorkersGuide';
import { SkillCacheManager } from './skillCacheManager';

it('puts repository Git restrictions and human approval ahead of the worker brief', async () => {
  const manager = new SkillCacheManager();
  await manager.start();
  const file = path.join(manager.paneChatSkillsRoot, 'pane-orchestration', 'SKILL.md');
  const guide = (await readFile(file, 'utf8')).replace(/\s+/g, ' ');
  const templates = guide.match(/```text.*?```/g) ?? [];
  const brief = templates.find(text => text.includes('CLAUDE.local.md')) ?? '';

  expect(guide).toMatch(/pass along [^.]*local restrictions[^.]*worktree/i);
  expect(brief).toContain('CLAUDE.md');
  expect(brief).toContain('AGENTS.md');
  expect(brief).toMatch(/rules .*precedence over .*brief/i);
  for (const action of ['branch', 'commit', 'push', 'pull request']) expect(brief).toContain(action);
  expect(brief).toContain('/commit');
  expect(brief).toContain('runpane report --state blocked --question');
  expect(brief).toMatch(/wait for .*explicit approval/i);
});

it('gives a worker started with runpane start the same rule, since its orchestrator never sees the skill', () => {
  expect(WORKER_NOTE).toMatch(/CLAUDE\.local\.md, CLAUDE\.md and AGENTS\.md/);
  expect(WORKER_NOTE).toMatch(/rules take precedence over this brief/);
  expect(WORKER_NOTE).toMatch(/wait for .*explicit approval/);
});
