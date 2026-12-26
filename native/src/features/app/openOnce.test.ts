import { beforeEach, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ push: vi.fn(), dismissTo: vi.fn() }));
vi.mock('expo-router', () => ({ router }));

import { openOnce } from './openOnce';
import { rememberScreen } from './reopenScreen';

const session = (sessionId: string) => ({ name: 'session/[sessionId]', params: { sessionId, panelId: 'files' } });
const pane = { name: 'pane/[paneId]/index', params: { paneId: 'p1' } };
const approval = { name: 'approval/[notifyId]', params: { notifyId: 'n1' } };
/** These screens are open over Home, the last one on top. */
const opened = (...routes: { name: string; params: Record<string, string> }[]) => rememberScreen('mac', { routes: [{ name: '__root', state: { routes: [{ name: 'index' }, ...routes] } }] });
const toSession = { pathname: '/session/[sessionId]', params: { sessionId: 's1' } } as const;
const toPane = { pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } } as const;

beforeEach(() => { vi.clearAllMocks(); });

it('goes back to the Session or Pane an approval opened over, so its chat is never open twice', () => {
  opened(session('s1'), approval);
  openOnce(toSession);
  expect(router.dismissTo).toHaveBeenLastCalledWith(toSession);
  opened(pane, session('s2'), approval);
  openOnce(toPane);
  expect(router.dismissTo).toHaveBeenLastCalledWith(toPane);
  expect(router.push).not.toHaveBeenCalled();
});

it('opens it over the screens when it is not open, or when another Session is nearer', () => {
  opened(approval);
  openOnce(toSession);
  opened(session('s1'), session('s2'), approval);
  openOnce(toSession);
  expect(router.push.mock.calls).toEqual([[toSession], [toSession]]);
  expect(router.dismissTo).not.toHaveBeenCalled();
});
