import { describe, expect, it } from 'vitest';
import {
  boardColumnFor, buildBoardCards, groupBoardCards,
  type BoardColumnInput, type BoardSession, type BoardSources,
} from './missionControlBoard';
import type { MissionControlTileModel } from '../../../shared/types/missionControl';

function input(overrides: Partial<BoardColumnInput> = {}): BoardColumnInput {
  return { agentState: 'idle', inAttentionInbox: false, waitingApprovals: 0, prState: undefined, ...overrides };
}

describe('boardColumnFor', () => {
  it('puts a blocked agent in Needs you', () => {
    expect(boardColumnFor(input({ agentState: 'blocked' }))).toEqual({ column: 'needs-you', dimmed: false });
  });

  it('puts a Pane in the attention inbox in Needs you', () => {
    expect(boardColumnFor(input({ inAttentionInbox: true })).column).toBe('needs-you');
  });

  it('puts a Pane with a waiting approval in Needs you', () => {
    expect(boardColumnFor(input({ waitingApprovals: 1 })).column).toBe('needs-you');
  });

  it('puts a working agent in Working', () => {
    expect(boardColumnFor(input({ agentState: 'working' }))).toEqual({ column: 'working', dimmed: false });
  });

  it('puts an open PR with idle agents in In review', () => {
    expect(boardColumnFor(input({ prState: 'OPEN' }))).toEqual({ column: 'in-review', dimmed: false });
  });

  it('puts a merged or closed PR in Done', () => {
    expect(boardColumnFor(input({ prState: 'MERGED' })).column).toBe('done');
    expect(boardColumnFor(input({ prState: 'CLOSED' })).column).toBe('done');
  });

  it('reads the PR state in any case', () => {
    expect(boardColumnFor(input({ prState: 'merged' })).column).toBe('done');
  });

  it('keeps an idle Pane with no PR in Working, dimmed', () => {
    expect(boardColumnFor(input())).toEqual({ column: 'working', dimmed: true });
    expect(boardColumnFor(input({ agentState: 'unknown' }))).toEqual({ column: 'working', dimmed: true });
  });

  describe('rule order', () => {
    it('blocked beats working', () => {
      // The rollup already makes a Pane with one blocked agent read blocked;
      // the inbox and approvals win over a working agent the same way.
      expect(boardColumnFor(input({ agentState: 'working', inAttentionInbox: true })).column).toBe('needs-you');
      expect(boardColumnFor(input({ agentState: 'working', waitingApprovals: 2 })).column).toBe('needs-you');
    });

    it('working beats an open PR', () => {
      expect(boardColumnFor(input({ agentState: 'working', prState: 'OPEN' })).column).toBe('working');
    });

    it('blocked beats a merged PR', () => {
      expect(boardColumnFor(input({ agentState: 'blocked', prState: 'MERGED' })).column).toBe('needs-you');
    });

    it('working beats a merged PR', () => {
      expect(boardColumnFor(input({ agentState: 'working', prState: 'MERGED' })).column).toBe('working');
    });

    it('merged means Done once nothing runs', () => {
      expect(boardColumnFor(input({ agentState: 'idle', prState: 'MERGED' }))).toEqual({ column: 'done', dimmed: false });
    });
  });
});

function session(id: string, overrides: Partial<BoardSession> = {}): BoardSession {
  return {
    id,
    name: id,
    worktreePath: `/repo/worktrees/${id}`,
    projectId: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function tile(panelId: string, sessionId: string, overrides: Partial<MissionControlTileModel> = {}): MissionControlTileModel {
  return {
    panelId,
    sessionId,
    sessionName: sessionId,
    projectId: 1,
    projectName: 'Alpha',
    worktreePath: null,
    worktreeName: null,
    panelTitle: 'Claude',
    agentType: 'claude',
    isPermanent: false,
    isLive: true,
    agentState: 'idle',
    snapshot: null,
    ...overrides,
  };
}

function sources(overrides: Partial<BoardSources> = {}): BoardSources {
  return {
    sessions: [],
    tiles: [],
    agentStatus: {},
    agentStatusSession: {},
    inboxMembers: new Set(),
    waitingApprovals: () => 0,
    projectNames: new Map([[1, 'Alpha']]),
    excludedSessionIds: new Set(),
    ...overrides,
  };
}

describe('buildBoardCards', () => {
  it('shows every visible Pane exactly once, with or without agents', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('a'), session('b'), session('a')],
      tiles: [tile('p1', 'a'), tile('p2', 'a', { agentState: 'working' })],
    }));
    expect(cards.map(card => card.sessionId)).toEqual(['a', 'b']);
    expect(cards[0]).toMatchObject({ agentCount: 2, agentState: 'working', column: 'working' });
    expect(cards[1]).toMatchObject({ agentCount: 0, previewTile: null, column: 'working', dimmed: true });
  });

  it('leaves out archived, hidden and excluded sessions', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('a', { archived: true }), session('b', { isHidden: true }), session('chat'), session('c')],
      excludedSessionIds: new Set(['chat']),
    }));
    expect(cards.map(card => card.sessionId)).toEqual(['c']);
  });

  it('rolls up status events the roster has not listed yet', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('a')],
      agentStatus: { fresh: 'blocked' },
      agentStatusSession: { fresh: 'a' },
    }));
    expect(cards[0]).toMatchObject({ agentState: 'blocked', column: 'needs-you' });
  });

  it('previews the most urgent agent in the Pane', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('a')],
      tiles: [tile('idle', 'a'), tile('blocked', 'a', { agentState: 'blocked' })],
    }));
    expect(cards[0].previewTile?.panelId).toBe('blocked');
  });

  it('moves a card when its PR opens, then merges', () => {
    const at = (prState: string) => buildBoardCards(sources({
      sessions: [session('a', { gitStatus: { prState, prNumber: 7 } })],
    }))[0];
    expect(at('OPEN')).toMatchObject({ column: 'in-review', prNumber: 7 });
    expect(at('MERGED').column).toBe('done');
  });

  it('reads inbox membership and waiting approvals per Pane', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('a'), session('b'), session('c')],
      inboxMembers: new Set(['a']),
      waitingApprovals: id => (id === 'b' ? 1 : 0),
    }));
    expect(cards.map(card => card.column)).toEqual(['needs-you', 'needs-you', 'working']);
    expect(cards[1].waitingApprovals).toBe(1);
  });

  it('names the worktree folder only when it differs from the Pane name', () => {
    const cards = buildBoardCards(sources({
      sessions: [session('same', { worktreePath: '/w/same' }), session('Fix login', { worktreePath: '/w/fix-login/' })],
    }));
    expect(cards.map(card => card.branchLabel)).toEqual([null, 'fix-login']);
    expect(cards[0].projectName).toBe('Alpha');
  });
});

describe('groupBoardCards', () => {
  it('sorts running cards first, then the most recent', () => {
    const cards = buildBoardCards(sources({
      sessions: [
        session('old', { lastActivity: '2026-01-01T00:00:00.000Z' }),
        session('new', { lastActivity: '2026-02-01T00:00:00.000Z' }),
        session('running', { lastActivity: '2025-01-01T00:00:00.000Z' }),
      ],
      tiles: [tile('p', 'running', { agentState: 'working' })],
    }));
    const columns = groupBoardCards(cards);
    expect(columns.working.map(card => card.sessionId)).toEqual(['running', 'new', 'old']);
    expect(columns['needs-you']).toEqual([]);
  });
});
