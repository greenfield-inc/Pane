import { expect, it, vi } from 'vitest';

import { decodeRemoteConnectionCode } from '@shared/remoteClient';
import type { ChatTabClient } from '@shared/types/chatTab';
import { encodePaneRemoteConnection } from '@shared/types/remoteDaemon';

import { chatDrafts } from '@/features/chatTab/chatDraftFiles';
import { useOpenSessions } from '@/features/panes/useOpenSessions';
import { useLastTabs } from '@/features/terminal/useLastTabs';

import { useHostsStore } from './hostsStore';

vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' } }));
vi.mock('./secureStore', () => ({ secureStore: { setItem: vi.fn(), deleteItem: vi.fn() } }));
vi.mock('@/daemon/savedStateFiles', () => {
  const files = { read: () => null, write: vi.fn(), remove: vi.fn(), list: () => [] };
  return { savedStateFiles: files, openSessionFiles: files, lastTabsFiles: files, openedOnPhoneFiles: files };
});
vi.mock('@/features/chatTab/chatDraftFiles', async () => {
  const { ChatDrafts } = await import('@/features/chatTab/chatDrafts');
  return { chatDrafts: new ChatDrafts({ read: () => null, write: () => true, remove: vi.fn() }) };
});

it('keeps open Sessions, tabs and a draft when a legacy computer pairs again to opt out', async () => {
  const code = encodePaneRemoteConnection({ v: 1, label: 'Office', baseUrl: 'https://office.test', token: 'sample-12345678', transport: 'http+sse' });
  const fresh = decodeRemoteConnectionCode(code);
  expect(fresh.id).toBe('Office:https://office.test');
  const id = 'Office:https://office.test:12345678';
  const { add } = useHostsStore.getState();
  await add({ ...fresh, id });
  useOpenSessions.getState().toggle(id, 'project');
  useLastTabs.getState().record(id, 'project', { left: 'chat', right: null, focus: 'left' });
  // SAFETY: Editing a draft without opening the chat makes no client calls.
  const client = {} as ChatTabClient;
  chatDrafts.viewer(id, 'chat', client).setDraft('Finish this later');
  chatDrafts.flush();

  await add({ ...fresh, isPersonal: false });
  const { profiles, activeId } = useHostsStore.getState();
  expect(profiles).toEqual([{ ...fresh, id, isPersonal: false }]);
  expect(activeId).toBe(id);
  expect(useOpenSessions.getState().open[id]).toEqual(['project']);
  expect(useLastTabs.getState().last[id].project.left).toBe('chat');
  expect(chatDrafts.viewer(id, 'chat', client).snapshot().draft).toBe('Finish this later');
});
