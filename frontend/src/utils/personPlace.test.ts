import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../types/session';

vi.stubGlobal('window', { dispatchEvent: vi.fn(), electronAPI: { invoke: vi.fn().mockResolvedValue({ success: true }), sessions: { markViewed: vi.fn().mockResolvedValue({ success: true }) } } });

async function setup() {
  vi.resetModules();
  const place = await import('./personPlace');
  const own = await import('./ownPaneCreations');
  const { useNavigationStore: navigation } = await import('../stores/navigationStore');
  const { useOrchestrationSessionStore: sessions } = await import('../stores/orchestrationSessionStore');
  const { useSessionStore: panes } = await import('../stores/sessionStore');
  // SAFETY: selection reads only a Pane's id.
  panes.setState({ sessions: ['shop', 'refunds'].map(id => ({ id, name: id }) as Session) });
  await panes.getState().setActiveSession('shop');
  return { ...place, ...own, navigation, sessions, panes };
}
type App = Awaited<ReturnType<typeof setup>>;

let app: App;
beforeEach(async () => { app = await setup(); });

describe('where the person is', () => {
  it.each<[string, (app: App) => void | Promise<void>]>([
    ['a Pane', ({ panes }) => panes.getState().setActiveSession('refunds')],
    ['Home', ({ panes }) => panes.getState().setActiveSession(null)],
    ['a view', ({ navigation }) => navigation.getState().navigateToPaneChat()],
    ['a repository', ({ navigation }) => navigation.getState().navigateToProject(2)],
    ['a Session', ({ sessions }) => sessions.setState(state => ({ personSelections: state.personSelections + 1 }))],
    ['another computer', ({ sessions }) => sessions.getState().invalidateHost()],
    ['New or a group\'s page', ({ notePageOpened }) => notePageOpened()],
  ])('changes when they open %s', async (_what, go) => {
    const from = app.personPlace();
    await go(app);
    expect(app.personPlace()).not.toBe(from);
  });

  it('stays when the app moves the selection by itself', async () => {
    const from = app.personPlace();
    app.sessions.setState({ selectedSessionId: 'another', selectionRevision: 4 });
    app.panes.getState().deleteSession({ id: 'shop' });
    expect(app.panes.getState().activeSessionId).toBeNull();
    expect(app.personPlace()).toBe(from);
  });

  it('stays in a repository while its own Pane loads', async () => {
    app.navigation.getState().navigateToProject(2);
    const from = app.personPlace();
    await app.panes.getState().setActiveSession('refunds');
    expect(app.personPlace()).toBe(from);
  });
});

describe('a Pane created here', () => {
  it('opens when it is ready if you stayed, and never when someone else made it', () => {
    const request = app.startOwnPaneCreation();
    expect(app.opensWhenCreated(request)).toBe(true);
    expect(app.opensWhenCreated('another-client')).toBe(false);
    expect(app.opensWhenCreated(undefined)).toBe(false);
  });

  it('stays closed once you went elsewhere', async () => {
    const request = app.startOwnPaneCreation();
    await app.panes.getState().setActiveSession('refunds');
    expect(app.opensWhenCreated(request)).toBe(false);
  });

  it('opens after an earlier one did, which is not you going elsewhere', async () => {
    const first = app.startOwnPaneCreation();
    const second = app.startOwnPaneCreation();
    const left = app.startOwnPaneCreation();
    await app.panes.getState().setActiveSession('refunds');
    const [third, fourth] = [app.startOwnPaneCreation(), app.startOwnPaneCreation()];
    // SAFETY: opening reads only a Pane's id.
    app.openOwnPane(() => app.panes.getState().addSession({ id: 'third', name: 'third' } as Session, true));
    expect(app.panes.getState().activeSessionId).toBe('third');
    expect([first, second, left].map(app.opensWhenCreated)).toEqual([false, false, false]);
    expect([third, fourth].map(app.opensWhenCreated)).toEqual([true, true]);
    await app.panes.getState().setActiveSession('shop');
    expect(app.opensWhenCreated(fourth)).toBe(false);
  });

  it('made on another machine, opens through the switch there and then follows you like any other', async () => {
    const request = app.startOwnPaneCreation({ elsewhere: true });
    app.sessions.getState().invalidateHost();
    app.navigation.getState().navigateToSessions();
    expect(app.opensWhenCreated(request)).toBe(true);
    // The window got there.
    app.watchOwnPaneCreation(request);
    expect(app.opensWhenCreated(request)).toBe(true);
    await app.panes.getState().setActiveSession('refunds');
    expect(app.opensWhenCreated(request)).toBe(false);
  });
});
