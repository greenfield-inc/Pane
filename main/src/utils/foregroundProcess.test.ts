import { describe, expect, it } from 'vitest';
import { shellsWithJobs } from './foregroundProcess';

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
