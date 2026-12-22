import { describe, expect, it } from 'vitest';

import type { ToolPanel } from '@shared/types/panels';

import { pageToShow, sessionPages } from './sessionPages';

const page = (id: string, title: string, customState: object): ToolPanel => ({ id, sessionId: 'p', type: 'browser', title, state: { isActive: false, customState }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });

describe('the pages a Session’s switch lists', () => {
  const pages = sessionPages([
    page('a', 'status.html', { currentUrl: 'file:///Users/you/status.html' }),
    { ...page('t', 'Terminal', {}), type: 'terminal' },
    page('b', 'Checkout', { currentUrl: 'http://localhost:5173/checkout?cart=2#pay', driver: { by: 'agent', agent: 'Claude Code' } }),
    page('c', 'Browser', {}),
  ]);

  it('names web pages by address and files by title, and marks the one an agent is using', () => {
    expect(pages).toEqual([
      { id: 'a', name: 'status.html', agent: undefined },
      { id: 'b', name: 'localhost:5173/checkout', agent: 'Claude Code' },
      { id: 'c', name: 'Browser', agent: undefined },
    ]);
  });

  it('goes back to the page last shown, then the agent’s, then the first', () => {
    expect(pageToShow(pages, 'c')?.id).toBe('c');
    expect(pageToShow(pages, 'closed')?.id).toBe('b');
    expect(pageToShow([pages[0], pages[2]], undefined)?.id).toBe('a');
    expect(pageToShow([], 'a')).toBeUndefined();
  });
});
