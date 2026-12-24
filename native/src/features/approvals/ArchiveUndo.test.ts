import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { miniReact } from '@/testing/miniReact';

import type { HeldArchive } from './archiveHold';

const mac = { id: 'mac', label: 'studio-mac' };
const phone = vi.hoisted(() => ({
  live: vi.fn(async (_command: unknown) => undefined),
  direct: vi.fn(async (..._sent: unknown[]): Promise<unknown> => undefined),
  toastFailure: vi.fn(),
  invalidate: vi.fn(async (_filter: unknown) => undefined),
  appState: undefined as undefined | ((next: string) => void),
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: (_name: string, heard: (next: string) => void) => { phone.appState = heard; return { remove: () => { phone.appState = undefined; } }; } },
  StyleSheet: { create: <T>(styles: T) => styles }, View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: phone.invalidate }) }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: mac }) }));
vi.mock('@/daemon/machines', () => ({ sendToMachine: phone.direct }));
vi.mock('@/features/allMachines/useOtherMachines', () => ({ OTHER_MACHINE_SNAPSHOT: 'other-snapshot' }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyCommand: () => ({ mutateAsync: phone.live }) }));
vi.mock('@/ui', () => ({ ToastCard: 'ToastCard', toastFailure: phone.toastFailure }));

const { ArchiveHoldProvider } = await import('./ArchiveUndo');
const deploy: HeldArchive = { key: 'mac:question:q1', id: 'q1', title: 'Deploy to staging?' };

/** The machine's frame, with `deploy` just swiped away. */
function swipe() {
  const frame = miniReact.create();
  const drawn = miniReact.render(frame, () => ArchiveHoldProvider({ children: null })) as ReactElement<{ value: { archive: (entry: HeldArchive) => void } }>;
  drawn.props.value.archive(deploy);
  return frame;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('closes a swiped approval over the open connection after five seconds, or when the app leaves the foreground', () => {
  swipe();
  vi.advanceTimersByTime(5_000);
  expect(phone.live).toHaveBeenCalledExactlyOnceWith([{ type: 'close', id: 'q1' }]);
  swipe();
  phone.appState?.('inactive');
  expect(phone.live).toHaveBeenCalledTimes(2);
  expect(phone.direct).not.toHaveBeenCalled();
});

it('closes it straight on its machine when the phone goes to another one first', async () => {
  miniReact.unmount(swipe());
  await vi.runAllTimersAsync();
  expect(phone.live).not.toHaveBeenCalled();
  expect(phone.direct).toHaveBeenCalledExactlyOnceWith(mac, 'notify:remote-command', [{ type: 'close', id: 'q1' }], expect.any(String));
  expect(phone.invalidate).toHaveBeenCalledWith({ queryKey: ['mac', 'other-snapshot'] });
  expect(phone.toastFailure).not.toHaveBeenCalled();
});

it('says when that did not work, or may not have', async () => {
  phone.direct.mockRejectedValueOnce(new Error('Not sent: can\'t reach studio-mac.'));
  miniReact.unmount(swipe());
  await vi.runAllTimersAsync();
  expect(phone.toastFailure).toHaveBeenCalledWith('Not archived: Deploy to staging?', expect.objectContaining({ message: 'Not sent: can\'t reach studio-mac.' }));

  phone.direct.mockRejectedValueOnce(new RemoteUnconfirmedResultError('It may still be waiting.'));
  miniReact.unmount(swipe());
  await vi.runAllTimersAsync();
  expect(phone.toastFailure).toHaveBeenLastCalledWith('It may still be waiting.');
});
