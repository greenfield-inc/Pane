import { describe, expect, it } from 'vitest';

import type { ToolPanel } from '@shared/types/panels';

import { closeOthersPrompt, tabActions, tabTitleError } from './tabActions';

function panel(id: string, type: ToolPanel['type'] = 'terminal', permanent = false): ToolPanel {
  return { id, sessionId: 'pane-1', type, title: id, state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0, ...(permanent ? { permanent } : {}) } };
}

/** The strip as the phone draws it: agents and terminals, pages, then Explorer and Diff. */
const strip = [panel('claude'), panel('shell'), panel('codex', 'chat'), panel('page', 'browser'), panel('files', 'explorer'), panel('diff', 'diff', true)];
const ids = (tabs: readonly ToolPanel[]) => tabs.map(tab => tab.id);

describe('tabActions', () => {
  it('moves a tab past its neighbour in the same strip group, naming the tab it lands beside', () => {
    expect(tabActions(strip, strip[1], { moves: true }).move).toEqual({ left: { panelId: 'shell', anchorId: 'claude', side: 'before' }, right: { panelId: 'shell', anchorId: 'codex', side: 'after' } });
  });

  it('stops at the ends of the strip and at the edge of a group, where the strip sorts by kind', () => {
    expect(tabActions(strip, strip[0], { moves: true }).move).toEqual({ left: null, right: { panelId: 'claude', anchorId: 'shell', side: 'after' } });
    expect(tabActions(strip, strip[2], { moves: true }).move.right).toBeNull();
    expect(tabActions(strip, strip[3], { moves: true }).move).toEqual({ left: null, right: null });
    expect(tabActions(strip, strip[5], { moves: true }).move).toEqual({ left: { panelId: 'diff', anchorId: 'files', side: 'before' }, right: null });
  });

  it('keeps a Session’s agent chat first: it never moves and no tab moves ahead of it', () => {
    const session = [panel('agent', 'chat'), panel('shell'), panel('claude')];
    expect(tabActions(session, session[0], { moves: true, chatId: 'agent' }).move).toEqual({ left: null, right: null });
    expect(tabActions(session, session[1], { moves: true, chatId: 'agent' }).move.left).toBeNull();
  });

  it('says a computer on an older Pane can’t move tabs, and offers no move', () => {
    expect(tabActions(strip, strip[1], { moves: false })).toMatchObject({ move: { left: null, right: null }, movesNeedUpdate: true });
    expect(tabActions(strip, strip[3], { moves: false }).movesNeedUpdate).toBe(false);
    expect(tabActions(strip, strip[1], { moves: true }).movesNeedUpdate).toBe(false);
  });

  it('renames every tab but Diff, a permanent tab and a Session’s agent chat, as the computer does', () => {
    expect(strip.filter(tab => tabActions(strip, tab, { moves: true }).rename).map(tab => tab.id)).toEqual(['claude', 'shell', 'codex', 'page', 'files']);
    expect(tabActions([panel('pinned', 'terminal', true)], panel('pinned', 'terminal', true), { moves: true }).rename).toBe(false);
    expect(tabActions(strip, strip[2], { moves: true, chatId: 'codex' }).rename).toBe(false);
  });

  it('closes the other tabs that can close: not this one, a permanent tab or a Session’s agent chat', () => {
    expect(ids(tabActions(strip, strip[1], { moves: true }).others)).toEqual(['claude', 'codex', 'page', 'files']);
    expect(ids(tabActions(strip, strip[1], { moves: true, chatId: 'codex' }).others)).toEqual(['claude', 'page', 'files']);
    expect(tabActions([panel('only'), panel('diff', 'diff', true)], panel('only'), { moves: true }).others).toEqual([]);
  });
});

describe('closeOthersPrompt', () => {
  it('asks before closing, counting the tabs', () => {
    expect(closeOthersPrompt('shell', [panel('claude'), panel('page', 'browser')], {})).toEqual({
      title: 'Close 2 other tabs?',
      message: 'Every tab but “shell” closes.',
      confirm: 'Close 2 tabs',
    });
    expect(closeOthersPrompt('shell', [panel('claude')], {})).toMatchObject({ title: 'Close 1 other tab?', confirm: 'Close 1 tab' });
  });

  it('names each tab whose agent is still working or waiting on an answer', () => {
    const others = [panel('claude'), panel('codex', 'chat'), panel('page', 'browser')];
    expect(closeOthersPrompt('shell', others, { claude: 'working' }).message).toBe('The agent in “claude” is still working. Closing its tab stops it.');
    expect(closeOthersPrompt('shell', others, { claude: 'working', codex: 'blocked', page: 'idle' }).message).toBe('The agents in “claude” and “codex” are still working. Closing their tabs stops them.');
  });

  it('names three and counts the rest', () => {
    const others = ['a', 'b', 'c', 'd', 'e'].map(id => panel(id));
    const working = Object.fromEntries(others.map(tab => [tab.id, 'working' as const]));
    expect(closeOthersPrompt('shell', others, working).message).toBe('The agents in “a”, “b”, “c” and 2 more are still working. Closing their tabs stops them.');
  });
});

describe('tabTitleError', () => {
  it('takes a name with something in it', () => {
    expect(tabTitleError('  review  ')).toBeNull();
    expect(tabTitleError('   ')).toBe('Give the tab a name.');
  });
});
