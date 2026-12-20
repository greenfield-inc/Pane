import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { ChatTabViewer } from '@shared/chatTabViewer';
import type { OrchestrationSessionOpenResult } from '@shared/types/orchestrationSession';
import type { ChatTabClient, ChatTabView } from '@shared/types/chatTab';

import { forgetChatsAhead, paintChatAhead } from '../chatTab/chatsAhead';
import { panelListArgs, readSessionAhead, sessionViewArgs } from './sessionAhead';

type Peek = OrchestrationSessionOpenResult<{ id: string; name: string }>;

const chatOf = (panelId: string, count = 2): ChatTabView => ({
  panelId, agent: 'claude', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], questions: [], queue: [], messageCount: count,
  permissions: [{ id: 'asked-earlier' }] as unknown as ChatTabView['permissions'],
  transcript: { panelId, generation: 1, revision: 0, start: 0, messages: Array.from({ length: count }, (_, index) => ({ id: `${panelId}-${index}`, role: 'assistant', parts: [{ type: 'text', text: `${panelId} says ${index}` }] })) },
});

// SAFETY: only the fields the read-ahead looks at.
const answer = (sessionId: string, panelId: string, chat = chatOf(panelId)) => ({
  view: { session: { id: sessionId }, internalSession: { id: `${sessionId}-pane`, name: '' }, panel: { id: panelId } }, panels: [{ id: panelId }], layout: null, chat,
}) as unknown as Peek;

// SAFETY: priming reads nothing from the client.
const viewer = (panelId: string) => new ChatTabViewer({} as ChatTabClient, panelId);
const painted = (hostId: string, panelId: string) => {
  const opening = viewer(panelId);
  paintChatAhead(hostId, opening);
  return opening.snapshot();
};
const read = (hostId: string, sessionId: string, result: Peek, queryClient = new QueryClient()) =>
  readSessionAhead(queryClient, hostId, sessionId, async () => result).then(() => queryClient);

describe('a Session read ahead', () => {
  it('paints its own chat, on its own computer only', async () => {
    // Two computers can give a tab the same id (a copied Session).
    await read('host-a', 's1', answer('s1', 'tab'));
    expect(painted('host-b', 'tab').transcript).toBeUndefined();
    expect(painted('host-a', 'other-tab').transcript).toBeUndefined();
    expect(painted('host-a', 'tab').transcript?.messages[0].id).toBe('tab-0');
  });

  it('keeps nothing from an answer about another Session or another tab', async () => {
    const queryClient = await read('host-a', 's2', answer('s3', 'tab-3'));
    expect(painted('host-a', 'tab-3').transcript).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    await read('host-a', 's4', answer('s4', 'tab-4', chatOf('tab-5')));
    expect(painted('host-a', 'tab-4').transcript).toBeUndefined();
    expect(painted('host-a', 'tab-5').transcript).toBeUndefined();
  });

  it('shows no approval from before: only the read that opening makes says what still waits', async () => {
    await read('host-a', 's6', answer('s6', 'tab-6'));
    expect(painted('host-a', 'tab-6').view?.permissions).toEqual([]);
  });

  it('never replaces messages the chat holds, and is used once', async () => {
    const opened = viewer('tab-7');
    opened.prime({ ...chatOf('tab-7'), transcript: { panelId: 'tab-7', generation: 2, revision: 9, start: 0, messages: [{ id: 'newer', role: 'user', parts: [] }] } }, performance.now());
    await read('host-a', 's7', answer('s7', 'tab-7'));
    paintChatAhead('host-a', opened);
    expect(opened.snapshot().transcript?.messages[0].id).toBe('newer');
    expect(painted('host-a', 'tab-7').transcript).toBeUndefined();
  });

  it('holds the newest 30 messages of 5 chats, and none of a removed computer', async () => {
    for (let index = 0; index < 6; index += 1) await read('host-c', `c${index}`, answer(`c${index}`, `c-tab-${index}`, chatOf(`c-tab-${index}`, 200)));
    expect(painted('host-c', 'c-tab-0').transcript).toBeUndefined();
    expect(painted('host-c', 'c-tab-1').transcript?.messages.map(message => message.id).slice(-1)).toEqual(['c-tab-1-199']);
    expect(painted('host-c', 'c-tab-2').transcript?.messages).toHaveLength(30);
    forgetChatsAhead('host-c');
    expect(painted('host-c', 'c-tab-5').transcript).toBeUndefined();
  });

  it('fills in details and tabs the phone lacks, and leaves the ones it has', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['host-a', 'orchestration-sessions:get', ...sessionViewArgs('s8')], 'read by the screen');
    await read('host-a', 's8', answer('s8', 'tab-8'), queryClient);
    expect(queryClient.getQueryData(['host-a', 'orchestration-sessions:get', ...sessionViewArgs('s8')])).toBe('read by the screen');
    expect(queryClient.getQueryData(['host-a', 'panels:list', ...panelListArgs('s8-pane')])).toEqual([{ id: 'tab-8' }]);
  });

  it('asks in one call that starts no agent', async () => {
    const peek = vi.fn(async () => answer('s9', 'tab-9'));
    await readSessionAhead(new QueryClient(), 'host-a', 's9', peek);
    expect(peek.mock.calls).toEqual([['orchestration-sessions:peek', [{ sessionId: 's9' }, { chatTabs: true, chatAgents: true }]]]);
  });
});
