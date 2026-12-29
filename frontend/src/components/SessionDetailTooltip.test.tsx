import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { GitStatus } from '../../../shared/types/session';
import type { Session } from '../types/session';
import { SessionDetailTooltip } from './SessionDetailTooltip';

it('opens the links of a pull request’s description outside Pane, never in its window', () => {
  // SAFETY: the card reads only these fields of the Session and its git status.
  const session = { id: 's1', name: 'fix-login', worktreePath: '/repo/fix-login', status: 'stopped', createdAt: '2026-12-26T00:00:00Z' } as Session;
  // SAFETY: as above.
  const gitStatus = { state: 'clean', prNumber: 7, prTitle: 'Fix login', prState: 'OPEN', prBody: 'See [the log](https://docs.example/) and www.example.com' } as GitStatus;
  const html = renderToStaticMarkup(<SessionDetailTooltip session={session} gitStatus={gitStatus} notes={[]} />);
  const links = html.match(/<a [^>]*>/gu) ?? [];
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  }
});
