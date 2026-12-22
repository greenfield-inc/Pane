import { describe, expect, it } from 'vitest';

import type { SessionPanelLayout } from '@shared/types/panels';

import { besideOwnTab, expandSide, followOpen, focusedTab, homeColumn, openBeside, pickLeft, selectTab, sidePanelFocus, sidePanelView, splitColumns, splitFits, splitFromLayout, type SplitState } from './sessionSplit';

const shown = new Set(['chat', 'term', 'page', 'file']);

describe('besideOwnTab', () => {
  const tabs = [
    { id: 'page', view: 'browser' as const },
    { id: 'term', view: 'terminal' as const },
    { id: 'chat', view: 'chat' as const },
  ];

  it('keeps the Session\'s chat on the left while an approval shows on the right', () => {
    expect(besideOwnTab(tabs, 'chat')).toBe('chat');
  });

  it('falls back to the Pane\'s first chat or terminal', () => {
    expect(besideOwnTab(tabs)).toBe('term');
    expect(besideOwnTab(tabs, 'gone')).toBe('term');
  });

  it('is null when the Pane has only tabs that open on the right, so the approval shows alone', () => {
    expect(besideOwnTab([{ id: 'page', view: 'browser' }, { id: 'diff', view: 'diff' }], 'chat')).toBeNull();
    expect(besideOwnTab([])).toBeNull();
  });
});

/** The desktop's terminal on the left and a page on the right, as `panels:get-layout` returns it. */
function desktopSplit(focusedGroupId: string, direction: 'row' | 'column' = 'row'): SessionPanelLayout {
  return {
    version: 1,
    focusedGroupId,
    root: {
      type: 'split', id: 's', direction, sizes: [1, 1],
      children: [
        { type: 'group', id: 'g1', panelIds: ['chat', 'term'], activePanelId: 'term' },
        { type: 'group', id: 'g2', panelIds: ['page'], activePanelId: 'page' },
      ],
    },
  };
}

describe('splitFromLayout', () => {
  it('mirrors the desktop: the same left tab, right tab and focused side', () => {
    expect(splitFromLayout(desktopSplit('g2'), shown)).toEqual({ left: 'term', right: 'page', focus: 'right' });
    expect(splitFromLayout(desktopSplit('g1'), shown)).toEqual({ left: 'term', right: 'page', focus: 'left' });
  });

  it('picks the focused group inside a nested half, else its first group', () => {
    const layout: SessionPanelLayout = {
      version: 1,
      focusedGroupId: 'g3',
      root: {
        type: 'split', id: 's', direction: 'row', sizes: [1, 1],
        children: [
          { type: 'group', id: 'g1', panelIds: ['chat'], activePanelId: 'chat' },
          {
            type: 'split', id: 's2', direction: 'column', sizes: [1, 1],
            children: [
              { type: 'group', id: 'g2', panelIds: ['page'], activePanelId: 'page' },
              { type: 'group', id: 'g3', panelIds: ['file'], activePanelId: 'file' },
            ],
          },
        ],
      },
    };
    expect(splitFromLayout(layout, shown)).toEqual({ left: 'chat', right: 'file', focus: 'right' });
  });

  it('is no split for one group, a stacked split, or a tab the phone does not draw', () => {
    expect(splitFromLayout(null, shown)).toBeNull();
    expect(splitFromLayout({ version: 1, root: { type: 'group', id: 'g1', panelIds: ['chat'], activePanelId: 'chat' } }, shown)).toBeNull();
    expect(splitFromLayout(desktopSplit('g1', 'column'), shown)).toBeNull();
    expect(splitFromLayout(desktopSplit('g1'), new Set(['term']))).toBeNull();
  });
});

describe('splitFits', () => {
  // OnePlus Open unfolded: 916 dp. Beside Home's 330 dp column one tab fits; beside its 64 dp rail two do.
  it('fits two columns only from 640 dp of content', () => {
    expect(splitFits(586)).toBe(false);
    expect(splitFits(852)).toBe(true);
  });
});

describe('moving tabs', () => {
  const split: SplitState = { left: 'chat', right: 'page', focus: 'left' };

  it('an agent open goes beside the left tab without taking focus', () => {
    expect(followOpen({ left: 'chat', right: null, focus: 'left' }, 'page', 'split', 'right')).toEqual(split);
    expect(followOpen(split, 'file', 'split', 'right')).toEqual({ left: 'chat', right: 'file', focus: 'left' });
  });

  it('folded, an agent open shows the tab, and the split comes back on unfold', () => {
    const folded = followOpen(split, 'file', 'split', undefined);
    expect(focusedTab(folded)).toBe('file');
    expect(folded.right).toBe('page');
  });

  it('the strip focuses a column that has the tab, else replaces the focused column', () => {
    expect(selectTab(split, 'page')).toEqual({ ...split, focus: 'right' });
    expect(selectTab({ ...split, focus: 'right' }, 'term')).toEqual({ left: 'chat', right: 'term', focus: 'right' });
    expect(selectTab(split, 'term')).toEqual({ left: 'term', right: 'page', focus: 'left' });
  });

  it('an alert naming a tab shows it over the desktop split: in its column, else on the focused side', () => {
    // The desktop focused the preview an agent in `term` opened; the alert names `term`.
    const desktop = splitFromLayout(desktopSplit('g2'), shown);
    if (!desktop) throw new Error('expected the desktop split');
    expect(focusedTab(selectTab(desktop, 'term'))).toBe('term');
    expect(selectTab(desktop, 'file')).toEqual({ left: 'term', right: 'file', focus: 'right' });
  });

  it('opening the left tab beside swaps the columns, and narrow shows the focused one', () => {
    const swapped = openBeside(split, 'chat');
    expect(swapped).toEqual({ left: 'page', right: 'chat', focus: 'right' });
    expect(focusedTab(swapped)).toBe('chat');
  });
});

describe('where a tab opens when Home is docked', () => {
  const alone: SplitState = { left: 'chat', right: null, focus: 'left' };
  const split: SplitState = { left: 'chat', right: 'page', focus: 'left' };

  it('agents and terminals belong on the left, every other tab on the right', () => {
    expect((['chat', 'terminal'] as const).map(homeColumn)).toEqual(['left', 'left']);
    expect((['browser', 'explorer', 'diff', 'editor', 'file-diff', 'logs', 'device', 'placeholder'] as const).map(homeColumn))
      .toEqual(['right', 'right', 'right', 'right', 'right', 'right', 'right', 'right']);
  });

  it('a page picked while the chat has focus opens on the right, and the chat stays', () => {
    expect(selectTab(alone, 'page', 'right')).toEqual({ left: 'chat', right: 'page', focus: 'right' });
    expect(selectTab(split, 'file', 'right')).toEqual({ left: 'chat', right: 'file', focus: 'right' });
  });

  it('a terminal picked while the page has focus opens on the left, and the page stays', () => {
    expect(selectTab({ ...split, focus: 'right' }, 'term', 'left')).toEqual({ left: 'term', right: 'page', focus: 'left' });
  });

  it('a tab the person moved keeps its column: picking it only focuses it', () => {
    // A chat opened beside, and a page shown alone.
    expect(selectTab({ left: 'term', right: 'chat', focus: 'left' }, 'chat', 'left')).toEqual({ left: 'term', right: 'chat', focus: 'right' });
    expect(selectTab({ left: 'page', right: null, focus: 'left' }, 'page', 'right')).toEqual({ left: 'page', right: null, focus: 'left' });
  });

  it('with no left tab (an approval showing its own card), any tab opens on the left', () => {
    // The approval screen draws no right column, so a Diff sent there would never show.
    const card: SplitState = { left: null, right: null, focus: 'left' };
    expect(selectTab(card, 'diff', 'right')).toEqual({ left: 'diff', right: null, focus: 'left' });
    expect(selectTab(card, 'chat', 'left')).toEqual({ left: 'chat', right: null, focus: 'left' });
    expect(followOpen(card, 'page', undefined, 'right')).toEqual({ left: 'page', right: null, focus: 'left' });
  });

  it('a tab the host brings forward goes to its column too, unless it asked to open beside', () => {
    expect(followOpen(split, 'term', 'tab', 'left')).toEqual({ left: 'term', right: 'page', focus: 'left' });
    expect(followOpen(alone, 'page', undefined, 'right')).toEqual({ left: 'chat', right: 'page', focus: 'right' });
    expect(followOpen(alone, 'term', 'split', 'left')).toEqual({ left: 'chat', right: 'term', focus: 'left' });
  });
});

describe('the side panel full screen', () => {
  it('is offered only where two columns would show', () => {
    expect(sidePanelView({ fits: true, beside: true, expanded: false })).toEqual({ split: true, offered: true, expanded: false });
    // A folded phone or a narrow window, and a screen with one tab: nothing new shows.
    expect(sidePanelView({ fits: false, beside: true, expanded: false }).offered).toBe(false);
    expect(sidePanelView({ fits: true, beside: false, expanded: false }).offered).toBe(false);
  });

  it('expanded, one column shows and the button stays to shrink it', () => {
    expect(sidePanelView({ fits: true, beside: true, expanded: true })).toEqual({ split: false, offered: true, expanded: true });
  });

  it('a kept choice changes nothing where no split fits, so Back is not taken there', () => {
    expect(sidePanelView({ fits: false, beside: true, expanded: true })).toEqual({ split: false, offered: false, expanded: false });
    expect(sidePanelView({ fits: true, beside: false, expanded: true })).toEqual({ split: false, offered: false, expanded: false });
  });

  it('expanding shows the right tab, whichever side had focus', () => {
    expect(expandSide({ left: 'chat', right: 'page', focus: 'left' })).toEqual({ left: 'chat', right: 'page', focus: 'right' });
    expect(focusedTab(expandSide({ left: 'chat', right: 'page', focus: 'left' }))).toBe('page');
    // An approval beside the chat has no right tab of the Pane's: nothing to move.
    const own: SplitState = { left: 'chat', right: null, focus: 'left' };
    expect(expandSide(own)).toBe(own);
  });

  it('expanded, a Pane opened on a desktop split focused left still shows the side panel', () => {
    const mirrored = splitFromLayout(desktopSplit('g1'), shown);
    expect(mirrored?.focus).toBe('left');
    expect(focusedTab(sidePanelFocus(mirrored!, true, null))).toBe('page');
    // In split view the desktop's focus is mirrored as it is.
    expect(sidePanelFocus(mirrored!, false, null)).toBe(mirrored);
  });

  it('expanded, a tab an agent opens beside the left one shows instead of landing in a hidden column', () => {
    const opened = followOpen({ left: 'chat', right: 'page', focus: 'left' }, 'file', 'split', 'right');
    expect(opened).toEqual({ left: 'chat', right: 'file', focus: 'left' });
    expect(focusedTab(sidePanelFocus(opened, true, null))).toBe('file');
    expect(focusedTab(sidePanelFocus(opened, false, null))).toBe('chat');
  });

  it('expanded with no right tab, there is no side panel to show and nothing moves', () => {
    const alone: SplitState = { left: 'chat', right: null, focus: 'left' };
    expect(sidePanelFocus(alone, true, null)).toBe(alone);
  });

  it('a split applied before the screen knew it was expanded is corrected once it does', () => {
    // A cached layout lands on the first frame, when the width is unknown and nothing reads as expanded.
    const first = sidePanelFocus(splitFromLayout(desktopSplit('g1'), shown)!, false, null);
    expect(focusedTab(first)).toBe('term');
    // The width arrives (or the phone unfolds): the same split, asked again, shows the side panel.
    const settled = sidePanelFocus(first, true, null);
    expect(focusedTab(settled)).toBe('page');
    // Asked again it is unchanged, so the screen writes nothing more.
    expect(sidePanelFocus(settled, true, null)).toBe(settled);
  });

  it('expanded, the chat the person picked stays in view when the desktop\'s split changes', () => {
    const picked = selectTab({ left: 'chat', right: 'page', focus: 'right' }, 'chat', 'left');
    expect(sidePanelFocus(picked, true, 'left')).toBe(picked);
    // The desktop moves focus to its right group: the phone keeps the left tab.
    const changed = splitFromLayout(desktopSplit('g2'), shown)!;
    expect(changed.focus).toBe('right');
    expect(sidePanelFocus(changed, true, 'left').focus).toBe('left');
    // A pick on the right, or none, shows the side panel.
    expect(sidePanelFocus(changed, true, 'right').focus).toBe('right');
    expect(sidePanelFocus({ ...changed, focus: 'left' }, true, 'right').focus).toBe('right');
  });

  it('stays expanded through a tab picked in the strip: the picked tab shows alone', () => {
    const expanded = expandSide({ left: 'chat', right: 'page', focus: 'left' });
    const file = selectTab(expanded, 'file', 'right');
    expect(file).toEqual({ left: 'chat', right: 'file', focus: 'right' });
    expect(focusedTab(file)).toBe('file');
    // The chat picked while expanded shows alone too; shrinking brings both back.
    expect(focusedTab(selectTab(file, 'chat', 'left'))).toBe('chat');
  });
});

describe('the Duo split', () => {
  const split: SplitState = { left: 'chat', right: 'term', focus: 'right' };

  it('a row or the rail picking the tab on the right swaps it to the left', () => {
    expect(pickLeft(split, 'term')).toEqual({ left: 'term', right: 'chat', focus: 'left' });
  });

  it('a row picking another tab replaces the left one and keeps the right', () => {
    expect(pickLeft(split, 'page')).toEqual({ left: 'page', right: 'term', focus: 'left' });
    expect(pickLeft(split, 'chat')).toEqual({ left: 'chat', right: 'term', focus: 'left' });
  });

  it('keeps a column out of sight mounted, so a recording into its box carries on', () => {
    // An approval over the right side: the left shows alone.
    expect(splitColumns({ right: true, twoColumns: false, shownSide: 'left' })).toEqual({ left: 'shown', right: 'hidden' });
    // The right side filling the window.
    expect(splitColumns({ right: true, twoColumns: false, shownSide: 'right' })).toEqual({ left: 'hidden', right: 'shown' });
    expect(splitColumns({ right: true, twoColumns: true, shownSide: 'left' })).toEqual({ left: 'shown', right: 'shown' });
  });

  it('draws no right column without a tab beside', () => {
    expect(splitColumns({ right: false, twoColumns: false, shownSide: 'left' })).toEqual({ left: 'shown', right: null });
  });
});
