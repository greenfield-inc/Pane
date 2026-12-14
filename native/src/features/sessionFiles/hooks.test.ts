import { expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const invalidate = vi.hoisted(() => vi.fn());
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: invalidate }) }));
vi.mock('@/daemon', () => ({ useDaemonQueryKey: (...key: unknown[]) => key }));
vi.mock('@/daemon/machines', () => ({}));
vi.mock('@/auth/hostsStore', () => ({}));
vi.mock('@/theme', () => ({}));
vi.mock('../allMachines/machineSnapshotRead', () => ({}));

const { useReadFilesAgain } = await import('./hooks');

it('reads a slow list one at a time, once more after changes that came meanwhile', async () => {
  const finish: (() => void)[] = [];
  invalidate.mockImplementation(() => new Promise<void>(resolve => { finish.push(resolve); }));
  const read = miniReact.render(miniReact.create(), () => useReadFilesAgain('s1'));
  const done = read();
  void read();
  void read();
  expect(invalidate).toHaveBeenCalledTimes(1);
  finish[0]();
  await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
  finish[1]();
  await done;
  expect(invalidate).toHaveBeenCalledTimes(2);
  // The next change reads again.
  void read();
  expect(invalidate).toHaveBeenCalledTimes(3);
});
