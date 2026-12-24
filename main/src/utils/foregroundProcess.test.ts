import { describe, expect, it } from 'vitest';
import { onlyShellsBetween, shellsWithJobs } from './foregroundProcess';

describe('shellsWithJobs', () => {
  // Process IDs, parents, groups and terminals as macOS ps printed them for real shells.
  it('finds zsh and bash jobs, disowned ones and pipelines included', () => {
    expect(shellsWithJobs(`
      43320 43316 43320 ttys002
      44704 43320 44704 ttys002
      44839 44836 44839 ttys003
      44951 44839 44951 ttys003
      44952 44951 44951 ttys003
      44953 44951 44951 ttys003`)).toEqual(new Set([43320, 44839]));
  });

  it("leaves out a prompt's helpers: gitstatusd, powerlevel10k's worker and zsh-async", () => {
    expect(shellsWithJobs(`
      43320 43316 43320 ttys002
      43379     1 43378 ttys002
      43391 43379 43378 ttys002
      44455     1 44454 ttys002
      44526 43320 44526 ttys024
      44529 44526 44526 ttys024`)).toEqual(new Set());
  });
});

describe('onlyShellsBetween', () => {
  const table = (...rows: string[]) => ['1 0 /sbin/launchd', '10 1 -zsh', ...rows].join('\n');
  const typed = (...rows: string[]) => onlyShellsBetween(table(...rows), 99, 10);

  it('is true for a runpane typed at the prompt, through a script, its launcher or an older runpane', () => {
    expect(typed('99 10 node /pane/bin/runpane.cjs')).toBe(true);
    expect(typed('20 10 /bin/bash ./send.sh', '21 20 node /opt/bin/runpane workspace studio', '22 21 /bin/sh /pane/bin/runpane', '99 22 node /pane/bin/runpane.cjs')).toBe(true);
  });

  it('is false for a command an agent ran, whatever the agent is called', () => {
    for (const agent of ['claude --resume runpane', '/x/claude/versions/2.1.200', 'node /opt/bin/codex /runpane', 'node /src/runpane/agent.js', 'my-agent']) {
      expect(typed(`20 10 ${agent}`, '21 20 /bin/zsh -c runpane', '99 21 node /pane/bin/runpane.cjs')).toBe(false);
    }
  });

  it('is false when the command left the tab, or the agent took the place of its shell', () => {
    expect(typed('99 1 node /pane/bin/runpane.cjs')).toBe(false);
    expect(onlyShellsBetween('1 0 launchd\n10 1 claude\n99 10 node runpane', 99, 10)).toBe(false);
    expect(onlyShellsBetween('', 99, 10)).toBe(false);
  });
});
