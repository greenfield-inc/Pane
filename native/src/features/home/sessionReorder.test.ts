import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import type { OrchestrationSessionListResult } from '@shared/types/orchestrationSession';

import { dropIndex, listOf, movedOrder, reorderSessions, slideBy } from './sessionReorder';

const row = (machineKey: string, id: string, isPinned = false) => ({ machineKey, session: { id, isPinned } });

describe('reordering Sessions by hand', () => {
  it('moves a row only within its own machine\'s Pinned or other Sessions', () => {
    const rows = [row('m', 'p1', true), row('m', 'p2', true), row('n', 'p3', true), row('m', 'a'), row('m', 'b'), row('n', 'c')];
    expect(listOf(rows, rows[1]).map(item => item.session.id)).toEqual(['p1', 'p2']);
    expect(listOf(rows, rows[4]).map(item => item.session.id)).toEqual(['a', 'b']);
  });

  it('lands a row by how many rows it moved past, never outside its list', () => {
    expect(dropIndex(1, 0, 80, 4)).toBe(1);
    expect(dropIndex(1, 39, 80, 4)).toBe(1);
    expect(dropIndex(1, 41, 80, 4)).toBe(2);
    expect(dropIndex(1, -100, 80, 4)).toBe(0);
    expect(dropIndex(1, 900, 80, 4)).toBe(3);
  });

  it('slides the rows between where it was and where it lands, one row the other way', () => {
    // Row 1 dragged down to 3: rows 2 and 3 move up into its place.
    expect([0, 1, 2, 3, 4].map(index => slideBy(index, 1, 3, 80))).toEqual([0, 0, -80, -80, 0]);
    // Row 3 dragged up to 1: rows 1 and 2 move down.
    expect([0, 1, 2, 3, 4].map(index => slideBy(index, 3, 1, 80))).toEqual([0, 80, 80, 0, 0]);
    expect([0, 1, 2].map(index => slideBy(index, -1, -1, 80))).toEqual([0, 0, 0]);
  });

  it('saves the list in its new order', () => {
    expect(movedOrder(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(movedOrder(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });
});

describe('reorderSessions', () => {
  const key = ['host', 'orchestration-sessions:list'];
  const cache = () => {
    const queryClient = new QueryClient();
    const sessions = ['pin', 'a', 'b', 'c'].map(id => ({ id, name: id }));
    queryClient.setQueryData(key, { sessions } as unknown as OrchestrationSessionListResult);
    return { queryClient, ids: () => queryClient.getQueryData<OrchestrationSessionListResult>(key)!.sessions.map(session => session.id) };
  };

  it('shows the new order at once and sends the desktop\'s command its list', async () => {
    const { queryClient, ids } = cache();
    const sent: string[][] = [];
    const { saved } = await reorderSessions({ queryClient, queryKey: key }, ['c', 'a', 'b'], async order => { sent.push(order); });
    // Rows outside the list (a Pinned one here) keep their places.
    expect(ids()).toEqual(['pin', 'c', 'a', 'b']);
    await saved;
    expect(sent).toEqual([['c', 'a', 'b']]);
  });

  it('puts the list back when the host refuses', async () => {
    const { queryClient, ids } = cache();
    const { saved } = await reorderSessions({ queryClient, queryKey: key }, ['c', 'a', 'b'], () => Promise.reject(new Error('disk full')));
    await expect(saved).rejects.toThrow('disk full');
    expect(ids()).toEqual(['pin', 'a', 'b', 'c']);
  });
});
