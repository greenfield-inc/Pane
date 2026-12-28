/**
 * Unit tests for the pure layout tree operations behind split tab groups.
 *
 * Everything here is pure data-in/data-out: no DOM, no React. Trees are built
 * with fixed ids so id stability through normalize can be asserted directly.
 */

import { describe, it, expect } from 'vitest';
import type {
  PanelGroupNode,
  PanelSplitNode,
  PanelLayoutNode,
  SessionPanelLayout,
  ToolPanel,
} from '../../../shared/types/panels';
import {
  applyPanelReplacements,
  placeCreatedPanel,
  primaryGroup,
  allGroups,
  allPanelIds,
  findGroup,
  findGroupContainingPanel,
  activatePanelInLayout,
  createSingleGroupLayout,
  addPanelToGroup,
  normalize,
  splitGroup,
  movePanel,
  removePanelFromLayout,
  restorePanelToLayout,
  reconcile,
  updateSizes,
  groupRects,
  findGroupInDirection,
  dropZoneFor,
  subsetInsertIndex,
  mergeAllGroups,
  placePanelInSplit,
  showPageBeside,
  showPanelInSplit,
  showWaitingPages,
  placeLeadingSideTab,
  keepChatAlone,
} from './panelLayout';

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function group(id: string, panelIds: string[], activePanelId?: string | null): PanelGroupNode {
  return { type: 'group', id, panelIds, activePanelId: activePanelId ?? panelIds[0] ?? null };
}

function split(
  id: string,
  direction: 'row' | 'column',
  children: PanelLayoutNode[],
  sizes?: number[],
): PanelSplitNode {
  return { type: 'split', id, direction, children, sizes: sizes ?? children.map(() => 1 / children.length) };
}

function layoutOf(root: PanelLayoutNode, extra?: Partial<SessionPanelLayout>): SessionPanelLayout {
  return { version: 1, root, focusedGroupId: primaryGroup(root).id, ...extra };
}

function requireGroup(node: PanelLayoutNode): PanelGroupNode {
  if (node.type !== 'group') throw new Error(`Expected group, received ${node.type}`);
  return node;
}

function requireSplit(node: PanelLayoutNode): PanelSplitNode {
  if (node.type !== 'split') throw new Error(`Expected split, received ${node.type}`);
  return node;
}

function requireFoundGroup(node: PanelLayoutNode, id: string): PanelGroupNode {
  const found = findGroup(node, id);
  if (!found) throw new Error(`Expected group ${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// Tree queries
// ---------------------------------------------------------------------------

describe('tree queries', () => {
  const tree = split('s1', 'row', [
    group('g1', ['a', 'b']),
    split('s2', 'column', [group('g2', ['c']), group('g3', ['d'])]),
  ]);

  it('primaryGroup returns the leftmost/topmost leaf', () => {
    expect(primaryGroup(tree).id).toBe('g1');
  });

  it('allGroups walks depth-first in reading order', () => {
    expect(allGroups(tree).map(g => g.id)).toEqual(['g1', 'g2', 'g3']);
  });

  it('allPanelIds collects every panel in reading order', () => {
    expect(allPanelIds(tree)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('findGroup and findGroupContainingPanel locate nested groups', () => {
    expect(findGroup(tree, 'g3')?.panelIds).toEqual(['d']);
    expect(findGroup(tree, 'nope')).toBeNull();
    expect(findGroupContainingPanel(tree, 'c')?.id).toBe('g2');
    expect(findGroupContainingPanel(tree, 'nope')).toBeNull();
  });
});

describe('activatePanelInLayout', () => {
  it('activates the requested panel and focuses its split group', () => {
    const layout = layoutOf(split('s1', 'row', [
      group('g1', ['a', 'b'], 'a'),
      group('g2', ['c', 'd'], 'c'),
    ]), { focusedGroupId: 'g1' });

    const result = activatePanelInLayout(layout, 'd');

    expect(findGroup(result.root, 'g1')?.activePanelId).toBe('a');
    expect(findGroup(result.root, 'g2')?.activePanelId).toBe('d');
    expect(result.focusedGroupId).toBe('g2');
  });

  it('exits zoom when activating a panel in another group', () => {
    const layout = layoutOf(split('s1', 'row', [
      group('g1', ['a']),
      group('g2', ['b']),
    ]), { focusedGroupId: 'g1', zoomedGroupId: 'g1' });

    expect(activatePanelInLayout(layout, 'b').zoomedGroupId).toBeNull();
  });

  it('returns the same layout when the panel is not present', () => {
    const layout = layoutOf(group('g1', ['a']));

    expect(activatePanelInLayout(layout, 'missing')).toBe(layout);
  });
});

// ---------------------------------------------------------------------------
// createSingleGroupLayout / addPanelToGroup
// ---------------------------------------------------------------------------

describe('createSingleGroupLayout', () => {
  it('uses the requested active panel when present', () => {
    const layout = createSingleGroupLayout(['a', 'b'], 'b');
    expect(layout.root.type).toBe('group');
    expect(requireGroup(layout.root).activePanelId).toBe('b');
    expect(layout.focusedGroupId).toBe(layout.root.id);
  });

  it('falls back to the first panel when the active id is unknown', () => {
    const layout = createSingleGroupLayout(['a', 'b'], 'zzz');
    expect(requireGroup(layout.root).activePanelId).toBe('a');
  });

  it('handles an empty panel list', () => {
    const layout = createSingleGroupLayout([], null);
    expect(requireGroup(layout.root).panelIds).toEqual([]);
    expect(requireGroup(layout.root).activePanelId).toBeNull();
  });
});

describe('addPanelToGroup', () => {
  it('appends the panel and makes it active', () => {
    const root = group('g1', ['a'], 'a');
    const next = requireGroup(addPanelToGroup(root, 'g1', 'b'));
    expect(next.panelIds).toEqual(['a', 'b']);
    expect(next.activePanelId).toBe('b');
  });

  it('appends the panel without activating it when requested', () => {
    const root = group('g1', ['a'], 'a');
    const next = requireGroup(addPanelToGroup(root, 'g1', 'b', { activate: false }));
    expect(next.panelIds).toEqual(['a', 'b']);
    expect(next.activePanelId).toBe('a');
  });

  it('is idempotent: returns the same tree when the panel exists anywhere', () => {
    const root = split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]);
    expect(addPanelToGroup(root, 'g1', 'b')).toBe(root);
    expect(addPanelToGroup(root, 'g1', 'a')).toBe(root);
  });
});

// ---------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------

describe('normalize', () => {
  it('returns groups unchanged and preserves ids', () => {
    const g = group('g1', ['a']);
    expect(normalize(g)).toBe(g);
  });

  it('drops empty groups and unwraps single-child splits, keeping ids', () => {
    const tree = split('s1', 'row', [group('g1', []), group('g2', ['a'])]);
    const result = normalize(tree);
    expect(result.type).toBe('group');
    expect(result.id).toBe('g2');
  });

  it('flattens same-direction nested splits with proportional sizes', () => {
    const tree = split('s1', 'row', [
      group('g1', ['a']),
      split('s2', 'row', [group('g2', ['b']), group('g3', ['c'])], [0.5, 0.5]),
    ], [0.5, 0.5]);
    const result = requireSplit(normalize(tree));
    expect(result.children.map(c => c.id)).toEqual(['g1', 'g2', 'g3']);
    expect(result.sizes).toEqual([0.5, 0.25, 0.25]);
  });

  it('keeps differing-direction nesting intact', () => {
    const tree = split('s1', 'row', [
      group('g1', ['a']),
      split('s2', 'column', [group('g2', ['b']), group('g3', ['c'])]),
    ]);
    const result = requireSplit(normalize(tree));
    expect(result.children.map(c => c.id)).toEqual(['g1', 's2']);
  });

  it('renormalizes sizes to sum 1', () => {
    const tree = split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])], [2, 6]);
    const result = requireSplit(normalize(tree));
    expect(result.sizes).toEqual([0.25, 0.75]);
  });
});

// ---------------------------------------------------------------------------
// splitGroup
// ---------------------------------------------------------------------------

describe('splitGroup', () => {
  it('wraps a root group into a 50/50 split', () => {
    const root = group('g1', ['a', 'b'], 'a');
    const result = requireSplit(splitGroup(root, 'g1', 'a', 'row'));
    expect(result.type).toBe('split');
    expect(result.direction).toBe('row');
    expect(result.sizes).toEqual([0.5, 0.5]);
    const [leftNode, rightNode] = result.children;
    if (!leftNode || !rightNode) throw new Error('Expected both split children');
    const left = requireGroup(leftNode);
    const right = requireGroup(rightNode);
    expect(left.id).toBe('g1');
    expect(left.panelIds).toEqual(['b']);
    expect(left.activePanelId).toBe('b');
    expect(right.panelIds).toEqual(['a']);
    expect(right.activePanelId).toBe('a');
  });

  it('inserts an n-ary sibling in a same-direction split, halving the source size', () => {
    const root = split('s1', 'row', [group('g1', ['a', 'b']), group('g2', ['c'])], [0.6, 0.4]);
    const result = requireSplit(splitGroup(root, 'g1', 'a', 'row'));
    expect(result.id).toBe('s1');
    expect(result.children).toHaveLength(3);
    expect(result.children.map(c => c.id)).toEqual(['g1', result.children[1].id, 'g2']);
    expect(result.sizes.map(s => Math.round(s * 100) / 100)).toEqual([0.3, 0.3, 0.4]);
  });

  it('nests a new split when the direction differs', () => {
    const root = split('s1', 'row', [group('g1', ['a', 'b']), group('g2', ['c'])]);
    const result = requireSplit(splitGroup(root, 'g1', 'a', 'column'));
    expect(result.id).toBe('s1');
    const firstChild = result.children[0];
    if (!firstChild) throw new Error('Expected nested split');
    const nested = requireSplit(firstChild);
    expect(nested.type).toBe('split');
    expect(nested.direction).toBe('column');
    expect(allPanelIds(nested)).toEqual(['b', 'a']);
  });

  it('splitting out a sole panel collapses the emptied source group', () => {
    const root = group('g1', ['a'], 'a');
    const result = splitGroup(root, 'g1', 'a', 'row');
    expect(result.type).toBe('group');
    expect(allPanelIds(result)).toEqual(['a']);
  });
});

// ---------------------------------------------------------------------------
// movePanel
// ---------------------------------------------------------------------------

describe('movePanel center drops', () => {
  it('moves a panel into another group at the given index', () => {
    const root = split('s1', 'row', [group('g1', ['a', 'b'], 'a'), group('g2', ['c'], 'c')]);
    const result = requireSplit(movePanel(root, 'a', { groupId: 'g2', index: 0 }));
    const g1 = requireFoundGroup(result, 'g1');
    const g2 = requireFoundGroup(result, 'g2');
    expect(g1.panelIds).toEqual(['b']);
    expect(g1.activePanelId).toBe('b');
    expect(g2.panelIds).toEqual(['a', 'c']);
    expect(g2.activePanelId).toBe('a');
  });

  it('same-group rightward reorder lands at the drop indicator, not one past it', () => {
    const root = group('g1', ['a', 'b', 'c']);
    // Indicator before 'c' (index 2): expect [b, a, c]
    const result = requireGroup(movePanel(root, 'a', { groupId: 'g1', index: 2 }));
    expect(result.panelIds).toEqual(['b', 'a', 'c']);
  });

  it('same-group move to the end (index = length) appends', () => {
    const root = group('g1', ['a', 'b', 'c']);
    const result = requireGroup(movePanel(root, 'a', { groupId: 'g1', index: 3 }));
    expect(result.panelIds).toEqual(['b', 'c', 'a']);
  });

  it('same-group leftward reorder needs no index adjustment', () => {
    const root = group('g1', ['a', 'b', 'c']);
    const result = requireGroup(movePanel(root, 'c', { groupId: 'g1', index: 0 }));
    expect(result.panelIds).toEqual(['c', 'a', 'b']);
  });

  it('dropping a panel on its own position is a no-op order-wise', () => {
    const root = group('g1', ['a', 'b', 'c']);
    expect(requireGroup(movePanel(root, 'a', { groupId: 'g1', index: 0 })).panelIds)
      .toEqual(['a', 'b', 'c']);
    // Right half of its own tab resolves to index 1, adjusted back to 0
    expect(requireGroup(movePanel(root, 'a', { groupId: 'g1', index: 1 })).panelIds)
      .toEqual(['a', 'b', 'c']);
  });

  it('emptying the source group collapses it', () => {
    const root = split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]);
    const result = movePanel(root, 'a', { groupId: 'g2', index: 1 });
    expect(result.type).toBe('group');
    expect(result.id).toBe('g2');
    expect(requireGroup(result).panelIds).toEqual(['b', 'a']);
  });
});

describe('movePanel edge drops', () => {
  it('splits against the target group in the edge direction', () => {
    const root = split('s1', 'row', [group('g1', ['a', 'b'], 'a'), group('g2', ['c'])]);
    const result = requireSplit(movePanel(root, 'a', { groupId: 'g2', edge: 'bottom' }));
    expect(result.id).toBe('s1');
    const secondChild = result.children[1];
    if (!secondChild) throw new Error('Expected nested split');
    const nested = requireSplit(secondChild);
    expect(nested.type).toBe('split');
    expect(nested.direction).toBe('column');
    const firstNestedChild = nested.children[0];
    const secondNestedChild = nested.children[1];
    if (!firstNestedChild || !secondNestedChild) throw new Error('Expected both nested groups');
    expect(requireGroup(firstNestedChild).panelIds).toEqual(['c']);
    expect(requireGroup(secondNestedChild).panelIds).toEqual(['a']);
  });

  it('inserts an n-ary sibling when the edge matches the parent direction', () => {
    const root = split('s1', 'row', [group('g1', ['a', 'b']), group('g2', ['c'])], [0.5, 0.5]);
    const result = requireSplit(movePanel(root, 'a', { groupId: 'g2', edge: 'right' }));
    expect(result.id).toBe('s1');
    expect(result.children).toHaveLength(3);
    expect(allPanelIds(result)).toEqual(['b', 'c', 'a']);
    expect(result.sizes.map(s => Math.round(s * 100) / 100)).toEqual([0.5, 0.25, 0.25]);
  });

  it('never loses a panel when a sole tab is edge-dropped onto its own group', () => {
    const root = group('g1', ['a'], 'a');
    const result = movePanel(root, 'a', { groupId: 'g1', edge: 'right' });
    expect(allPanelIds(result)).toEqual(['a']);
  });
});

// ---------------------------------------------------------------------------
// restorePanelToLayout
// ---------------------------------------------------------------------------

describe('restorePanelToLayout', () => {
  const before = { ...createSingleGroupLayout(['chat', 'studio'], 'chat') };
  const split = { ...before, root: splitGroup(before.root, primaryGroup(before.root).id, 'studio', 'row', true) };
  const without = { ...split, root: removePanelFromLayout(split.root, 'studio')! };

  it('puts the tab back in its own split when nothing else moved', () => {
    const back = restorePanelToLayout(without, 'studio', split);
    expect(back.root).toEqual(split.root);
    expect(back.focusedGroupId).toBe(findGroupContainingPanel(split.root, 'studio')?.id);
  });

  it('keeps tabs opened since, and puts it at the right', () => {
    const now = { ...without, root: addPanelToGroup(without.root, primaryGroup(without.root).id, 'notes') };
    const back = restorePanelToLayout(now, 'studio', split);
    expect(primaryGroup(back.root).panelIds).toEqual(['chat', 'notes']);
    expect(findGroupContainingPanel(back.root, 'studio')?.panelIds).toEqual(['studio']);
  });
});

// ---------------------------------------------------------------------------
// removePanelFromLayout
// ---------------------------------------------------------------------------

describe('removePanelFromLayout', () => {
  it('removes a panel and reassigns the group active id', () => {
    const root = group('g1', ['a', 'b'], 'a');
    const removed = removePanelFromLayout(root, 'a');
    if (!removed) throw new Error('Expected surviving group');
    const result = requireGroup(removed);
    expect(result.panelIds).toEqual(['b']);
    expect(result.activePanelId).toBe('b');
  });

  it('collapses the split when a group empties, preserving the survivor id', () => {
    const root = split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]);
    const result = removePanelFromLayout(root, 'a');
    expect(result?.type).toBe('group');
    expect(result?.id).toBe('g2');
  });

  it('returns null when the whole tree collapses', () => {
    expect(removePanelFromLayout(group('g1', ['a']), 'a')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// reconcile
// ---------------------------------------------------------------------------

describe('placePanelInSplit', () => {
  it('splits a single group to the right with the new panel active', () => {
    const root = placePanelInSplit(group('g1', ['agent']), 'page');
    if (root.type !== 'split') throw new Error('Expected split');
    expect(root.direction).toBe('row');
    expect(requireGroup(root.children[0]).panelIds).toEqual(['agent']);
    expect(requireGroup(root.children[1])).toMatchObject({ panelIds: ['page'], activePanelId: 'page' });
  });

  it('adds later panels as tabs in the existing side group', () => {
    const root = placePanelInSplit(split('s1', 'row', [group('g1', ['agent']), group('g2', ['page'])]), 'plan');
    expect(findGroup(root, 'g1')?.panelIds).toEqual(['agent']);
    expect(findGroup(root, 'g2')).toMatchObject({ panelIds: ['page', 'plan'], activePanelId: 'plan' });
  });

  it('leaves a panel already in the layout where it is', () => {
    const root = group('g1', ['agent', 'page']);
    expect(placePanelInSplit(root, 'page')).toBe(root);
  });

  it('fills an empty layout without leaving an empty group', () => {
    expect(placePanelInSplit(group('g1', []), 'page')).toMatchObject({ type: 'group', panelIds: ['page'] });
  });
});

describe('placeLeadingSideTab', () => {
  it('opens a split to the right of a lone conversation, with the tab shown', () => {
    const root = requireSplit(placeLeadingSideTab(group('g1', ['agent']), 'overview'));
    expect(root.direction).toBe('row');
    expect(allGroups(root).map(g => [g.panelIds, g.activePanelId])).toEqual([[['agent'], 'agent'], [['overview'], 'overview']]);
  });

  it('goes first in the right split, keeping the tab already selected there', () => {
    const root = placeLeadingSideTab(split('s1', 'row', [group('g1', ['agent']), group('g2', ['plan', 'report'], 'report')]), 'overview');
    expect(findGroup(root, 'g1')?.panelIds).toEqual(['agent']);
    expect(findGroup(root, 'g2')).toMatchObject({ panelIds: ['overview', 'plan', 'report'], activePanelId: 'report' });
  });

  it('goes into the top group of a right split that is itself split', () => {
    const root = placeLeadingSideTab(split('s1', 'row', [group('g1', ['agent']), split('s2', 'column', [group('g2', ['plan']), group('g3', ['notes'])])]), 'overview');
    expect(findGroup(root, 'g2')?.panelIds).toEqual(['overview', 'plan']);
    expect(findGroup(root, 'g3')?.panelIds).toEqual(['notes']);
  });

  it('opens a right split beside the conversation when the layout is only split top and bottom', () => {
    const root = placeLeadingSideTab(split('s1', 'column', [group('g1', ['agent']), group('g2', ['plan'])]), 'overview');
    expect(findGroupContainingPanel(root, 'overview')?.panelIds).toEqual(['overview']);
    expect(findGroup(root, 'g2')?.panelIds).toEqual(['plan']);
  });

  it('opens a split right of the conversation when the person moved it to the right', () => {
    const root = placeLeadingSideTab(split('s1', 'row', [group('g1', ['plan']), group('g2', ['agent'])]), 'overview', 'agent');
    expect(allGroups(root).map(g => [g.panelIds, g.activePanelId])).toEqual([[['plan'], 'plan'], [['agent'], 'agent'], [['overview'], 'overview']]);
  });

  it('leaves the tab where the person put it', () => {
    const root = group('g1', ['agent', 'overview']);
    expect(placeLeadingSideTab(root, 'overview')).toBe(root);
  });
});

describe('showPanelInSplit', () => {
  it('moves a reopened page out of the conversation group into a new side group', () => {
    const root = showPanelInSplit(group('g1', ['agent', 'notes'], 'agent'), 'notes');
    expect(allGroups(root).map(g => [g.panelIds, g.activePanelId])).toEqual([[['agent'], 'agent'], [['notes'], 'notes']]);
    expect(requireSplit(root).direction).toBe('row');
  });

  it('moves it into the existing side group as the shown tab', () => {
    const root = showPanelInSplit(split('s1', 'row', [group('g1', ['agent', 'notes']), group('g2', ['plan'])]), 'notes');
    expect(allGroups(root).map(g => [g.id, g.panelIds, g.activePanelId])).toEqual([
      ['g1', ['agent'], 'agent'],
      ['g2', ['plan', 'notes'], 'notes'],
    ]);
  });

  it('leaves a page already in a side group where it is', () => {
    const root = split('s1', 'row', [group('g1', ['agent']), group('g2', ['plan', 'notes'], 'plan')]);
    expect(showPanelInSplit(root, 'notes')).toBe(root);
  });

  it('leaves the only tab of the conversation group in place rather than emptying it', () => {
    const root = split('s1', 'row', [group('g1', ['notes']), group('g2', ['plan'])]);
    expect(showPanelInSplit(root, 'notes')).toBe(root);
  });

  it('places a page missing from the layout beside the conversation', () => {
    const root = showPanelInSplit(group('g1', ['agent']), 'page');
    expect(allGroups(root).map(g => g.panelIds)).toEqual([['agent'], ['page']]);
  });
});

describe('an agent page on the right side', () => {
  const page = (id: string, shownAt?: string): Pick<ToolPanel, 'id' | 'metadata'> => ({ id, metadata: { createdAt: '', lastActiveAt: '', position: 0, shownAt } });

  it('opens right of a conversation the person moved to the right, never over it', () => {
    const root = split('s1', 'row', [group('g1', ['notes']), group('g2', ['chat'])]);
    const shown = showPageBeside({ ...layoutOf(root), focusedGroupId: 'g2' }, page('plan'), 'chat');
    expect(allGroups(shown.root).map(g => g.panelIds)).toEqual([['notes'], ['chat'], ['plan']]);
    expect(shown.focusedGroupId).toBe('g2');
  });

  it('opens a right side beside a stage stacked top to bottom', () => {
    const root = requireSplit(showPanelInSplit(split('s1', 'column', [group('g1', ['chat']), group('g2', ['logs'])]), 'plan', 'chat'));
    expect(root.direction).toBe('row');
    expect(allGroups(root.children[1]).map(g => g.panelIds)).toEqual([['plan']]);
  });

  it('shows over a maximized conversation', () => {
    const root = split('s1', 'row', [group('g1', ['chat']), group('g2', ['plan'])]);
    expect(showPageBeside({ ...layoutOf(root), zoomedGroupId: 'g1' }, page('plan'), 'chat').zoomedGroupId).toBeNull();
  });

  it('brings waiting pages forward once, the newest selected', () => {
    const layout = { ...layoutOf(split('s1', 'row', [group('g1', ['chat', 'a']), group('g2', ['b', 'c'], 'c')])), shownAt: '1' };
    const pages = [page('b', '3'), page('a', '2'), page('c', '1')];
    const shown = showWaitingPages(layout, pages, 'chat');
    expect(allGroups(shown.root).map(g => [g.panelIds, g.activePanelId])).toEqual([[['chat'], 'chat'], [['b', 'c', 'a'], 'b']]);
    expect(showWaitingPages(shown, pages, 'chat')).toBe(shown);
  });
});

describe('reconcile', () => {
  it('opens orphans marked for split beside the primary group', () => {
    const { layout: result, changed } = reconcile(layoutOf(group('g1', ['agent'])), ['agent', 'tab', 'page'], new Set(['page']));
    expect(changed).toBe(true);
    const groups = allGroups(result.root);
    expect(groups.map(g => g.panelIds)).toEqual([['agent', 'tab'], ['page']]);
  });

  it('adds a page opened elsewhere to the side group without replacing its tab', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['agent']), group('g2', ['v'], 'v')]));
    const { layout: result } = reconcile(layout, ['agent', 'v', 'page'], new Set(['page']));
    expect(allGroups(result.root).map(g => [g.panelIds, g.activePanelId])).toEqual([[['agent'], 'agent'], [['v', 'page'], 'v']]);
  });

  it('rebuilds an empty layout with agent-opened pages beside the conversation', () => {
    const { layout: result } = reconcile(createSingleGroupLayout([], null), ['plan', 'agent', 'report'], new Set(['plan', 'report']));
    expect(allGroups(result.root).map(g => g.panelIds)).toEqual([['agent'], ['plan', 'report']]);
  });

  it('uses the first page as the primary group when only split panels remain', () => {
    const { layout: result } = reconcile(createSingleGroupLayout([], null), ['plan', 'report'], new Set(['plan', 'report']));
    expect(allGroups(result.root).map(g => g.panelIds)).toEqual([['plan'], ['report']]);
  });

  it('places never-placed agent pages in a remembered layout without moving placed tabs or focus', () => {
    // The person dragged 'old' (an agent page) into the conversation group and focused the side group.
    const remembered = layoutOf(split('s1', 'row', [group('g1', ['agent', 'old'], 'agent'), group('g2', ['v'], 'v')]), { focusedGroupId: 'g2' });
    const { layout: result } = reconcile(remembered, ['agent', 'old', 'v', 'page'], new Set(['old', 'page']));
    expect(allGroups(result.root).map(g => [g.id, g.panelIds, g.activePanelId])).toEqual([
      ['g1', ['agent', 'old'], 'agent'],
      ['g2', ['v', 'page'], 'v'],
    ]);
    expect(result.focusedGroupId).toBe('g2');
  });

  it('reports no change for a layout matching the live panels', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]));
    const { layout: result, changed } = reconcile(layout, ['a', 'b']);
    expect(changed).toBe(false);
    expect(allPanelIds(result.root)).toEqual(['a', 'b']);
  });

  it('prunes dead panel ids and collapses emptied groups', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['a']), group('g2', ['dead'])]));
    const { layout: result, changed } = reconcile(layout, ['a']);
    expect(changed).toBe(true);
    expect(result.root.type).toBe('group');
    expect(allPanelIds(result.root)).toEqual(['a']);
  });

  it('drops duplicate panel ids, keeping the first in reading order', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['a', 'b']), group('g2', ['a', 'c'])]));
    const { layout: result, changed } = reconcile(layout, ['a', 'b', 'c']);
    expect(changed).toBe(true);
    expect(findGroup(result.root, 'g1')?.panelIds).toEqual(['a', 'b']);
    expect(findGroup(result.root, 'g2')?.panelIds).toEqual(['c']);
  });

  it('adopts orphan live panels into the primary group', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]));
    const { layout: result, changed } = reconcile(layout, ['a', 'b', 'new1', 'new2']);
    expect(changed).toBe(true);
    expect(findGroup(result.root, 'g1')?.panelIds).toEqual(['a', 'new1', 'new2']);
  });

  it('repairs a dead focusedGroupId and clears a dead zoomedGroupId', () => {
    const layout = layoutOf(split('s1', 'row', [group('g1', ['a']), group('g2', ['b'])]), {
      focusedGroupId: 'gone',
      zoomedGroupId: 'gone',
    });
    const { layout: result, changed } = reconcile(layout, ['a', 'b']);
    expect(changed).toBe(true);
    expect(result.focusedGroupId).toBe('g1');
    expect(result.zoomedGroupId).toBeNull();
  });

  it('rebuilds a fully-collapsed tree from the live panel list', () => {
    const layout = layoutOf(group('g1', ['dead1', 'dead2']));
    const { layout: result, changed } = reconcile(layout, ['a', 'b']);
    expect(changed).toBe(true);
    expect(result.root.type).toBe('group');
    expect(allPanelIds(result.root)).toEqual(['a', 'b']);
  });

  it('fixes a group activePanelId that no longer exists', () => {
    const layout = layoutOf(group('g1', ['a', 'b'], 'b'));
    const { layout: result, changed } = reconcile({
      ...layout,
      root: { ...requireGroup(layout.root), activePanelId: 'dead' },
    }, ['a', 'b']);
    expect(changed).toBe(true);
    expect(requireGroup(result.root).activePanelId).toBe('a');
  });
});

// ---------------------------------------------------------------------------
// updateSizes
// ---------------------------------------------------------------------------

describe('updateSizes', () => {
  it('updates only the target split node', () => {
    const root = split('s1', 'row', [
      group('g1', ['a']),
      split('s2', 'column', [group('g2', ['b']), group('g3', ['c'])], [0.5, 0.5]),
    ], [0.5, 0.5]);
    const result = requireSplit(updateSizes(root, 's2', [0.7, 0.3]));
    expect(result.sizes).toEqual([0.5, 0.5]);
    const nested = result.children[1];
    if (!nested) throw new Error('Expected nested split');
    expect(requireSplit(nested).sizes).toEqual([0.7, 0.3]);
  });
});

// ---------------------------------------------------------------------------
// Geometry: groupRects / findGroupInDirection
// ---------------------------------------------------------------------------

describe('directional focus geometry', () => {
  // 2x2 grid: row of two columns
  // g1 g2
  // g3 g4
  const grid = split('s1', 'row', [
    split('s2', 'column', [group('g1', ['a']), group('g3', ['c'])]),
    split('s3', 'column', [group('g2', ['b']), group('g4', ['d'])]),
  ]);

  it('assigns unit-space rects by split proportions', () => {
    const rects = groupRects(grid);
    expect(rects.get('g1')).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(rects.get('g4')).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  });

  it('finds neighbors in each direction', () => {
    expect(findGroupInDirection(grid, 'g1', 'right')).toBe('g2');
    expect(findGroupInDirection(grid, 'g1', 'down')).toBe('g3');
    expect(findGroupInDirection(grid, 'g4', 'up')).toBe('g2');
    expect(findGroupInDirection(grid, 'g4', 'left')).toBe('g3');
  });

  it('returns null at the edges', () => {
    expect(findGroupInDirection(grid, 'g1', 'left')).toBeNull();
    expect(findGroupInDirection(grid, 'g1', 'up')).toBeNull();
    expect(findGroupInDirection(grid, 'g4', 'right')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// mergeAllGroups
// ---------------------------------------------------------------------------

describe('mergeAllGroups', () => {
  it('returns a single group unchanged', () => {
    const g = group('g1', ['a', 'b'], 'b');
    expect(mergeAllGroups(g)).toBe(g);
  });

  it('collapses a nested tree into the primary group, preserving id, order, and active', () => {
    const tree = split('s1', 'row', [
      group('g1', ['a', 'b'], 'b'),
      split('s2', 'column', [group('g2', ['c']), group('g3', ['d'])]),
    ]);
    const merged = mergeAllGroups(tree);
    expect(merged.id).toBe('g1');
    expect(merged.panelIds).toEqual(['a', 'b', 'c', 'd']);
    expect(merged.activePanelId).toBe('b');
  });

  it('dedupes panel ids, keeping the first occurrence', () => {
    const tree = split('s1', 'row', [group('g1', ['a', 'b']), group('g2', ['a', 'c'])]);
    const merged = mergeAllGroups(tree);
    expect(merged.panelIds).toEqual(['a', 'b', 'c']);
  });
});

// ---------------------------------------------------------------------------
// subsetInsertIndex
// ---------------------------------------------------------------------------

describe('subsetInsertIndex', () => {
  // Full group order: permanent tabs (d, e) interleaved with working tabs
  const full = ['d', 't1', 'e', 't2', 't3'];

  it('maps a subset index to the position of that panel in the full order', () => {
    const working = ['t1', 't2', 't3'];
    expect(subsetInsertIndex(full, working, 0)).toBe(1); // before t1
    expect(subsetInsertIndex(full, working, 1)).toBe(3); // before t2
    expect(subsetInsertIndex(full, working, 2)).toBe(4); // before t3
  });

  it('maps an end-of-subset drop to just after the last subset panel', () => {
    const working = ['t1', 't2', 't3'];
    expect(subsetInsertIndex(full, working, 3)).toBe(5);
    expect(subsetInsertIndex(['d', 't1', 'e'], ['t1'], 1)).toBe(2);
  });

  it('appends to the full list when the subset is empty', () => {
    expect(subsetInsertIndex(full, [], 0)).toBe(5);
  });

  it('falls back to the end for unknown subset ids', () => {
    expect(subsetInsertIndex(full, ['zzz'], 0)).toBe(5);
    expect(subsetInsertIndex(full, ['zzz'], 1)).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// dropZoneFor
// ---------------------------------------------------------------------------

describe('dropZoneFor', () => {
  const rect: DOMRect = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 100,
    bottom: 100,
    width: 100,
    height: 100,
    toJSON: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
    }),
  };

  it('returns center inside the inner band', () => {
    expect(dropZoneFor(50, 50, rect)).toBe('center');
  });

  it('returns the nearest edge inside the 25% bands', () => {
    expect(dropZoneFor(10, 50, rect)).toBe('left');
    expect(dropZoneFor(90, 50, rect)).toBe('right');
    expect(dropZoneFor(50, 10, rect)).toBe('top');
    expect(dropZoneFor(50, 90, rect)).toBe('bottom');
  });

  it('picks the closest edge in a corner', () => {
    expect(dropZoneFor(5, 20, rect)).toBe('left');
    expect(dropZoneFor(20, 5, rect)).toBe('top');
  });
});

describe('placing a chat tab that replaces a terminal tab (D-191)', () => {
  const panel = (id: string, metadata: Partial<ToolPanel['metadata']> = {}): Pick<ToolPanel, 'id' | 'metadata'> => ({ id, metadata: { createdAt: '', lastActiveAt: '', position: 0, ...metadata } });

  it('goes right after the tab it replaces, so closing that tab leaves it in the exact slot', () => {
    const { root } = createSingleGroupLayout(['term', 'file-a', 'file-b'], 'term');
    const placed = placeCreatedPanel(root, primaryGroup(root).id, panel('chat', { replacesPanelId: 'term' }));
    expect(primaryGroup(placed).panelIds).toEqual(['term', 'chat', 'file-a', 'file-b']);
    expect(primaryGroup(placed).activePanelId).toBe('term');
    expect(primaryGroup(removePanelFromLayout(placed, 'term')!).panelIds).toEqual(['chat', 'file-a', 'file-b']);
  });

  it('stays in the replaced tab\'s group, not the focused one', () => {
    const { root: left } = createSingleGroupLayout(['term', 'file-a'], 'term');
    const split = splitGroup(left, primaryGroup(left).id, 'file-a', 'row');
    const other = allGroups(split).find(group => group.panelIds.includes('file-a'))!;
    const placed = placeCreatedPanel(split, other.id, panel('chat', { replacesPanelId: 'term' }));
    expect(findGroupContainingPanel(placed, 'chat')?.panelIds).toEqual(['term', 'chat']);
  });

  it('still appends every other new tab, and a replacement whose tab is not in this layout', () => {
    const { root } = createSingleGroupLayout(['a'], 'a');
    const group = primaryGroup(root).id;
    expect(primaryGroup(placeCreatedPanel(root, group, panel('b'))).panelIds).toEqual(['a', 'b']);
    expect(primaryGroup(placeCreatedPanel(root, group, panel('c', { replacesPanelId: 'gone' }))).panelIds).toEqual(['a', 'c']);
    expect(primaryGroup(placeCreatedPanel(root, group, panel('b'))).activePanelId).toBe('a');
  });
});

describe('a saved layout that still names the tab a chat replaced (D-191)', () => {
  const panel = (id: string, replacesPanelId?: string): Pick<ToolPanel, 'id' | 'metadata'> => ({ id, metadata: { createdAt: '', lastActiveAt: '', position: 0, replacesPanelId } });

  it('gives the chat that tab\'s slot and selection', () => {
    const { root } = createSingleGroupLayout(['term', 'docs'], 'term');
    const next = applyPanelReplacements(root, [panel('chat', 'term'), panel('docs')]);
    expect(primaryGroup(next).panelIds).toEqual(['chat', 'docs']);
    expect(primaryGroup(next).activePanelId).toBe('chat');
  });

  it('moves a chat already appended at the end into that slot', () => {
    const { root } = createSingleGroupLayout(['term', 'docs', 'chat'], 'docs');
    const next = applyPanelReplacements(root, [panel('chat', 'term'), panel('docs')]);
    expect(primaryGroup(next).panelIds).toEqual(['chat', 'docs']);
    expect(primaryGroup(next).activePanelId).toBe('docs');
  });

  it('leaves the layout alone while the replaced tab is still open, or once it has left the layout', () => {
    const { root } = createSingleGroupLayout(['term', 'chat', 'docs'], 'term');
    expect(applyPanelReplacements(root, [panel('term'), panel('chat', 'term'), panel('docs')])).toBe(root);
    const { root: later } = createSingleGroupLayout(['docs', 'chat'], 'docs');
    expect(applyPanelReplacements(later, [panel('chat', 'term'), panel('docs')])).toBe(later);
  });
});

describe("a Session's conversation alone on the left", () => {
  const group = (id: string, panelIds: string[], activePanelId = panelIds[0]): PanelLayoutNode => ({ type: 'group', id, panelIds, activePanelId });
  const row = (sizes: number[], ...children: PanelLayoutNode[]): PanelLayoutNode => ({ type: 'split', id: 'root', direction: 'row', sizes, children });
  const saved = (root: PanelLayoutNode, focusedGroupId: string): SessionPanelLayout => ({ version: 1, root, focusedGroupId });
  /** The columns' tabs, the front one starred, and the tab in front where the keys go. */
  const drawn = (layout: SessionPanelLayout) => ({
    columns: (layout.root.type === 'split' && layout.root.direction === 'row' ? layout.root.children : [layout.root])
      .map(column => allGroups(column).map(each => each.panelIds.map(id => (id === each.activePanelId ? `${id}*` : id)).join(' ')).join(' / ')),
    keys: findGroup(layout.root, layout.focusedGroupId ?? '')?.activePanelId,
  });
  const alone = (layout: SessionPanelLayout) => {
    const next = keepChatAlone(layout, 'chat');
    // Tidied once, there is nothing left to do, so two computers never rewrite each other's layout.
    expect(keepChatAlone(next, 'chat')).toBe(next);
    return drawn(next);
  };

  it('leaves a layout that is already so as it is', () => {
    const layouts = [saved(group('g1', ['chat']), 'g1'), saved(row([0.6, 0.4], group('g1', ['chat']), group('g2', ['a', 'b'])), 'g2')];
    for (const layout of layouts) expect(keepChatAlone(layout, 'chat')).toBe(layout);
  });

  it('moves the tabs beside the chat into a new right side, keeping the chat in its group', () => {
    const layout = saved(group('g1', ['a', 'chat', 'b'], 'chat'), 'g1');
    expect(alone(layout)).toEqual({ columns: ['chat*', 'a* b'], keys: 'chat' });
    expect(findGroupContainingPanel(keepChatAlone(layout, 'chat').root, 'chat')?.id).toBe('g1');
  });

  it('keeps the tab in front there in front, with the keys', () => {
    expect(alone(saved(group('g1', ['chat', 'a', 'b'], 'b'), 'g1'))).toEqual({ columns: ['chat*', 'a b*'], keys: 'b' });
    expect(alone(saved(row([0.6, 0.4], group('g1', ['chat', 'a'], 'a'), group('g2', ['b'])), 'g1'))).toEqual({ columns: ['chat*', 'b a*'], keys: 'a' });
  });

  it('adds them to a right side there is, at its width, without changing its front tab', () => {
    const next = keepChatAlone(saved(row([0.7, 0.3], group('g1', ['chat', 'a'], 'a'), group('g2', ['b'])), 'g2'), 'chat');
    expect(drawn(next)).toEqual({ columns: ['chat*', 'b* a'], keys: 'b' });
    expect(next.root.type === 'split' && next.root.sizes).toEqual([0.7, 0.3]);
  });

  it('brings back a chat once dragged right, under a tab, or into the middle', () => {
    expect(alone(saved(row([0.5, 0.5], group('g1', ['a']), group('g2', ['chat', 'b'])), 'g2'))).toEqual({ columns: ['chat*', 'b* a'], keys: 'chat' });
    expect(alone(saved(row([0.5, 0.5], group('g1', ['a']), group('g2', ['chat'])), 'g1'))).toEqual({ columns: ['chat*', 'a*'], keys: 'a' });
    const column: PanelLayoutNode = { type: 'split', id: 'c', direction: 'column', sizes: [0.5, 0.5], children: [group('g1', ['a']), group('g2', ['chat'])] };
    expect(alone(saved(column, 'g2'))).toEqual({ columns: ['chat*', 'a*'], keys: 'chat' });
    expect(alone(saved(row([0.5, 0.5], column, { ...column, id: 'c2', children: [group('g3', ['b']), group('g4', ['c'])] }), 'g2')).columns).toEqual(['chat*', 'b* / c* a']);
  });

  it('puts the chat of a Session whose agent changed on the left of what was there', () => {
    expect(alone(saved(row([0.5, 0.5], group('g1', ['old-agent']), group('g2', ['a'])), 'g2'))).toEqual({ columns: ['chat*', 'old-agent*', 'a*'], keys: 'a' });
  });
});
