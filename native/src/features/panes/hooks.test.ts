import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PanelAgentStatusEvent } from '@shared/types/agentStatus';

import { miniReact } from '@/testing/miniReact';

import type { AgentStatusSnapshot } from './agentStatus';

const SINCE = 1_000;
const phone = vi.hoisted(() => ({
  client: undefined as unknown,
  read: undefined as unknown as () => Promise<unknown>,
  onStatus: undefined as unknown as (event: { args: unknown[] }) => void,
  invoke: vi.fn<() => Promise<unknown>>(),
}));
const queryClient = () => phone.client as QueryClient;

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => phone.client,
  useQuery: (options: { queryFn: () => Promise<unknown> }) => { phone.read = options.queryFn; return {}; },
}));
vi.mock('@/daemon', () => ({
  invokeChannel: () => phone.invoke(),
  useDaemon: () => ({ client: {}, profile: { id: 'h' }, listsSince: SINCE }),
  useDaemonEvent: (_channel: string, handler: (event: { args: unknown[] }) => void) => { phone.onStatus = handler; },
  useDaemonQueryKey: (channel: string) => ['h', channel],
  useScreenReads: () => ({}),
}));

const { useAgentStatuses, useMarkPaneSeen } = await import('./hooks');

const STATUSES = ['h', 'runpane:workspace:state'];
const held: AgentStatusSnapshot = { agentStatus: { p: 'working' }, agentStatusSession: { p: 'a' }, agentType: {}, unseen: { b: true }, finishedWhileBusy: {} };
const asks: PanelAgentStatusEvent = { panelId: 'p', sessionId: 'a', state: 'blocked', reason: 'agent-prompt' };
const state = () => queryClient().getQueryState<AgentStatusSnapshot>(STATUSES);
let markSeen: (paneId: string) => void;

beforeEach(() => {
  phone.client = new QueryClient();
  miniReact.render(miniReact.create(), useAgentStatuses);
  markSeen = miniReact.render(miniReact.create(), useMarkPaneSeen);
});

describe.each([
  { what: 'one agent’s news', change: () => phone.onStatus({ args: [asks] }), after: { ...held, agentStatus: { p: 'blocked' } } },
  { what: 'opening a Pane', change: () => markSeen('b'), after: { ...held, unseen: {} } },
])('the status list after $what', ({ change, after }) => {
  it('counts as read just now when it was up to date', () => {
    queryClient().setQueryData(STATUSES, held, { updatedAt: SINCE + 1 });
    change();
    expect(state()).toMatchObject({ data: after, status: 'success' });
    expect(state()?.dataUpdatedAt).toBeGreaterThan(SINCE + 1);
  });

  it('still says that its last read failed', () => {
    queryClient().setQueryData(STATUSES, held, { updatedAt: SINCE + 1 });
    queryClient().getQueryCache().find({ queryKey: STATUSES })?.setState({ status: 'error', error: new Error('timed out') });
    const before = state();
    change();
    expect(state()).toEqual({ ...before, data: after });
  });

  it('is still to be read again when it was marked so, or is from before a drop', () => {
    queryClient().setQueryData(STATUSES, held, { updatedAt: SINCE - 1 });
    void queryClient().invalidateQueries({ queryKey: STATUSES, refetchType: 'none' });
    change();
    expect(state()).toMatchObject({ data: after, isInvalidated: true, dataUpdatedAt: SINCE - 1 });

    queryClient().setQueryData(STATUSES, held, { updatedAt: SINCE - 1 });
    change();
    expect(state()).toMatchObject({ data: after, isInvalidated: false, dataUpdatedAt: SINCE - 1 });
  });
});

it('keeps the news that arrives during a read that replaced another', async () => {
  const workspace = {
    ok: true, epoch: 'e1', generation: 3,
    entries: [{ gen: 3, at: '', kind: 'pane.created', source: 'session', paneId: 'a', paneName: 'a', baseline: true, panels: [{ panelId: 'p', agentType: 'claude', agentState: 'working', title: 'Claude' }] }],
  };
  const answers: ((workspace: unknown) => void)[] = [];
  phone.invoke.mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
  const replaced = phone.read();
  const read = phone.read();
  answers[0]?.(workspace);
  await replaced;
  phone.onStatus({ args: [asks] });
  answers[1]?.(workspace);
  expect(await read).toMatchObject({ agentStatus: { p: 'blocked' } });
});
