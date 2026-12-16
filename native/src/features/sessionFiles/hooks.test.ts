import { environmentManager, QueryClient, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SessionFile } from '@shared/types/sessionFiles';

import { miniReact } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({
  client: undefined as unknown, observers: [] as { destroy(): void }[], events: new Map<string, ((event: { args: unknown[] }) => void)[]>(),
  invoke: vi.fn<() => Promise<unknown>>(), scheme: 'light',
}));
const queryClient = () => phone.client as QueryClient;

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
// The real query library, without its React bindings.
const useQuery = vi.hoisted(() => ({ run: undefined as unknown as (options: object) => unknown }));
vi.mock('@tanstack/react-query', async importOriginal => ({ ...await importOriginal<typeof import('@tanstack/react-query')>(), useQueryClient: () => phone.client, useQuery: (options: object) => useQuery.run(options) }));
vi.mock('@/daemon', () => ({
  invokeChannel: () => phone.invoke(),
  useDaemon: () => ({ client: {}, profile: { id: 'h' } }),
  useDaemonEvent: (channel: string, handler: (event: { args: unknown[] }) => void) => phone.events.set(channel, [...phone.events.get(channel) ?? [], handler]),
  useDaemonQueryKey: (channel: string, args: unknown[]) => ['h', channel, ...args],
  useReadOnlyHost: () => false,
  useScreenReads: () => ({}),
}));
vi.mock('@/daemon/machines', () => ({ useMachineQuery: (_machine: unknown, channel: string, args: unknown[], options: object) => useQuery.run({ ...options, queryKey: ['h', channel, ...args], queryFn: () => phone.invoke() }) }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: () => [] }));
vi.mock('@/theme', () => ({ useTheme: () => ({ scheme: phone.scheme }) }));
vi.mock('../allMachines/machineSnapshotRead', () => ({ channelUnavailable: (error: Error) => error.message.includes('No Pane daemon command registered') }));

const { useFilePreview, useReadFilesAgain, useReadPicturesAgain, useSessionFiles, useSessionFilesLive } = await import('./hooks');

// Without a window the library takes itself for a server, which repeats no read.
environmentManager.setIsServer(() => false);

const draw = <T>(hook: () => T): T => miniReact.render(miniReact.create(), hook);
/** Draws a hook that reads, and gives what it returns after each change. */
function watch<T>(hook: () => T) {
  const seen: T[] = [];
  const box = miniReact.create();
  let observer: QueryObserver | undefined;
  const render = () => {
    useQuery.run = options => {
      // SAFETY: the hooks under test pass whole query options.
      const whole = queryClient().defaultQueryOptions(options as QueryObserverOptions);
      if (!observer) {
        observer = new QueryObserver(queryClient(), whole);
        observer.subscribe(() => render());
        phone.observers.push(observer);
      }
      return observer.getCurrentResult();
    };
    seen.push(miniReact.render(box, hook));
  };
  render();
  return seen;
}
const emit = (channel: string, change: object = {}) => phone.events.get(channel)?.forEach(handler => handler({ args: [change] }));
const tick = (ms = 1) => vi.advanceTimersByTimeAsync(ms);
const slow = (answer: unknown, ms = 100) => () => new Promise(resolve => { setTimeout(() => resolve(answer), ms); });

beforeEach(() => {
  vi.useFakeTimers();
  phone.client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });
  phone.events.clear();
  phone.invoke.mockReset();
  queryClient().mount();
});
afterEach(() => {
  phone.observers.splice(0).forEach(observer => observer.destroy());
  queryClient().clear();
  queryClient().unmount();
  vi.useRealTimers();
});

it('shows no Files tab before the first answer, and then keeps it', async () => {
  phone.invoke.mockImplementation(slow({ files: [] }));
  const seen = watch(() => useSessionFiles('s1'));
  expect(seen.at(-1)?.hidden).toBe(true);
  await tick(200);
  expect(seen.at(-1)?.hidden).toBe(false);
});

it('hides Files on a computer too old for the list, and asks again only on a new connection', async () => {
  phone.invoke.mockRejectedValue(new Error('No Pane daemon command registered for "orchestration-sessions:files"'));
  const seen = watch(() => useSessionFiles('s1'));
  draw(() => useSessionFilesLive('s1', true));
  await tick(5_000);
  for (let change = 0; change < 3; change++) {
    emit('orchestration-sessions:changed', { kind: 'working' });
    await tick(60_000);
  }
  expect(seen.every(list => list.hidden)).toBe(true);
  expect(phone.invoke).toHaveBeenCalledTimes(1);
  // As DaemonProvider does once reconnected; the computer was updated meanwhile.
  phone.invoke.mockResolvedValue({ files: [] });
  await queryClient().refetchQueries({ queryKey: ['h'] });
  await tick();
  expect(seen.at(-1)?.hidden).toBe(false);
});

it('reads a slow list one at a time whoever asks, once more after changes that came meanwhile', async () => {
  let running = 0;
  let most = 0;
  phone.invoke.mockImplementation(async () => {
    most = Math.max(most, ++running);
    await slow(undefined)();
    running--;
    return { files: [] };
  });
  watch(() => useSessionFiles('s1'));
  await tick(200);
  const [screen, tab] = [draw(() => useReadFilesAgain('s1')), draw(() => useReadFilesAgain('s1'))];
  let done = 0;
  void screen().then(() => { done++; });
  void tab().then(() => { done++; });
  void tab();
  await tick(150);
  // The spinner of a pull waits for the read after the change too.
  expect(done).toBe(0);
  await tick(150);
  expect(done).toBe(2);
  expect(phone.invoke).toHaveBeenCalledTimes(3);
  expect(most).toBe(1);
  // The next change reads again.
  void screen();
  await tick(150);
  expect(phone.invoke).toHaveBeenCalledTimes(4);
});

it('reads again on changes that can bring files, in any Session, and on no others', async () => {
  phone.invoke.mockResolvedValue({ files: [] });
  watch(() => useSessionFiles('s1'));
  draw(() => useSessionFilesLive('s1', true));
  await tick();
  phone.invoke.mockClear();
  for (const kind of ['viewed', 'selected', 'reordered']) emit('orchestration-sessions:changed', { sessionId: 's1', kind });
  await tick();
  expect(phone.invoke).not.toHaveBeenCalled();
  emit('orchestration-sessions:changed', { sessionId: 'other', kind: 'report' });
  await tick();
  expect(phone.invoke).toHaveBeenCalledTimes(1);
  emit('notify:shared-changed');
  await tick();
  expect(phone.invoke).toHaveBeenCalledTimes(2);
});

it('asks every 30 seconds for a list that never came, while the Session is on screen and until it comes', async () => {
  phone.invoke.mockRejectedValue(new Error('It took too long'));
  const seen = watch(() => useSessionFiles('s1'));
  const screen = miniReact.create();
  const show = (onScreen: boolean) => miniReact.render(screen, () => useSessionFilesLive('s1', onScreen));
  show(true);
  await tick(10_000);
  const before = phone.invoke.mock.calls.length;
  await tick(25_000);
  expect(phone.invoke.mock.calls.length).toBeGreaterThan(before);
  // Another screen over it.
  show(false);
  await tick(10_000);
  phone.invoke.mockClear();
  await tick(120_000);
  expect(phone.invoke).not.toHaveBeenCalled();
  show(true);
  phone.invoke.mockResolvedValue({ files: [] });
  await tick(31_000);
  expect(seen.at(-1)?.hidden).toBe(false);
  expect(phone.invoke).toHaveBeenCalledTimes(1);
  await tick(120_000);
  expect(phone.invoke).toHaveBeenCalledTimes(1);
  miniReact.unmount(screen);
});

it('lets a list that is still being read finish, however slow it is', async () => {
  phone.invoke.mockImplementation(slow({ files: [] }, 70_000));
  const seen = watch(() => useSessionFiles('s1'));
  const screen = miniReact.create();
  miniReact.render(screen, () => useSessionFilesLive('s1', true));
  await tick(71_000);
  expect(seen.at(-1)?.hidden).toBe(false);
  expect(phone.invoke).toHaveBeenCalledTimes(1);
  miniReact.unmount(screen);
});

const page: SessionFile = { label: 'Plan', kind: 'page', path: '/w/plan.html', machine: 'studio' };

it('asks for a busy picture six times at most, answered or not', async () => {
  phone.invoke.mockResolvedValue({ kind: 'none', busy: true });
  watch(() => useFilePreview(page));
  await tick(600_000);
  expect(phone.invoke).toHaveBeenCalledTimes(6);
  queryClient().clear();
  phone.observers.splice(0).forEach(observer => observer.destroy());
  phone.invoke.mockReset().mockResolvedValueOnce({ kind: 'none', busy: true }).mockRejectedValue(new Error('unreachable'));
  watch(() => useFilePreview(page));
  await tick(600_000);
  expect(phone.invoke).toHaveBeenCalledTimes(6);
});

it('asks for a page’s picture again on a pull, and for the one the theme needs', async () => {
  phone.invoke.mockResolvedValue({ kind: 'image', dataUrl: 'data:1' });
  const seen = watch(() => useFilePreview(page));
  await tick();
  expect(seen.at(-1)).toBe('data:1');
  phone.invoke.mockResolvedValue({ kind: 'image', dataUrl: 'data:2' });
  draw(() => useReadPicturesAgain())();
  await tick();
  expect(seen.at(-1)).toBe('data:2');
  phone.scheme = 'dark';
  watch(() => useFilePreview(page));
  expect(queryClient().getQueryCache().getAll().map(query => query.queryKey.at(-1))).toEqual([{ dark: false }, { dark: true }]);
});
