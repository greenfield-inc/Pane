import { describe, expect, it } from 'vitest';

import type { AgentDisplayStatus } from '@shared/types/agentStatus';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';

import type { RecentRow } from '@/features/allMachines/allMachinesList';

import { initials, RAIL_RECENT_LIMIT, railRecents } from './railRecent';

describe('initials', () => {
  it('takes the first letter of the first two words, whatever separates them', () => {
    expect(initials('fix-checkout-race')).toBe('FC');
    expect(initials('Spring sale launch')).toBe('SS');
    expect(initials('feature/auth_flow')).toBe('FA');
    expect(initials('v2.release')).toBe('VR');
  });

  it('skips joining words, unless the name has no others', () => {
    expect(initials('Chief of Staff')).toBe('CS');
    expect(initials('Spanner to Postgres migration')).toBe('SP');
    expect(initials('T-211 · Mobile app')).toBe('T2');
    expect(initials('Release · notes')).toBe('RN');
    expect(initials('to do')).toBe('DO');
    expect(initials('On the')).toBe('OT');
  });

  it('takes the first two characters of a single word', () => {
    expect(initials('pane')).toBe('PA');
    expect(initials('x')).toBe('X');
  });

  it('keeps a character outside the basic plane whole', () => {
    expect(initials('🚀 launch')).toBe('🚀L');
  });

  it('never leaves the badge empty', () => {
    expect(initials('')).toBe('?');
    expect(initials('--')).toBe('?');
  });
});

describe('railRecents', () => {
  const pane = (key: string, name: string, status: AgentDisplayStatus): RecentRow => ({
    type: 'pane', key, machineKey: 'm1', stale: false,
    pane: { id: key, name, repository: 'repo', pinned: false, status, activeAt: 1 },
  });
  const session = (key: string, name: string) => ({
    type: 'session', key, machineKey: 'm1', stale: false, paneCount: 2, activeAt: 1,
    session: { id: key, name } as OrchestrationSessionRecord,
  }) satisfies RecentRow;
  const none = { waitingIn: () => 0, isOpen: () => false };

  it('carries what was last opened, newest first, at most eight', () => {
    const rows = Array.from({ length: 12 }, (_, i) => pane(`p${i}`, `pane ${i}`, 'idle'));
    const rail = railRecents(rows, none);
    expect(rail).toHaveLength(RAIL_RECENT_LIMIT);
    expect(rail.map(item => item.key)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
  });

  it("shows a Pane's own status and never a waiting count on it", () => {
    const [item] = railRecents([pane('p', 'fix-checkout-race', 'working')], { waitingIn: () => 5, isOpen: () => true });
    expect(item).toMatchObject({ kind: 'pane', name: 'fix-checkout-race', status: 'working', waiting: 0, open: true });
  });

  it('reads a Session as blocked while something in it waits on you, idle otherwise', () => {
    const rows = [session('s1', 'Spring sale'), session('s2', 'Quiet one')];
    const rail = railRecents(rows, { waitingIn: row => (row.key === 's1' ? 2 : 0), isOpen: row => row.key === 's2' });
    expect(rail.map(({ kind, status, waiting, open }) => ({ kind, status, waiting, open }))).toEqual([
      { kind: 'session', status: 'blocked', waiting: 2, open: false },
      { kind: 'session', status: 'idle', waiting: 0, open: true },
    ]);
  });

  it('keeps the row, so a tap opens what was listed', () => {
    const row = pane('p', 'x', 'done');
    expect(railRecents([row], none)[0].row).toBe(row);
  });
});
