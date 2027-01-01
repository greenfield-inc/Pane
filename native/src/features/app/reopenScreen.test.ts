import { beforeEach, describe, expect, it } from 'vitest';

import { closedAny, forgetScreen, nearestIs, openOverScreens, overlayOnTop, rememberScreen, screenCount, screenUnderSheet, takeScreensToReopen, topScreen } from './reopenScreen';

// The root state the navigation container reports: Expo Router's root route holds the stack.
const root = (...routes: { name: string; key?: string; params?: Record<string, string> }[]) => ({
  index: 0,
  routes: [{ name: '__root', state: { index: routes.length - 1, routes } }],
});
const home = { name: 'index' };
const pane = { name: 'pane/[paneId]/index', params: { paneId: 'p1', panelId: 'tab-2' } };
const paneExists = () => true;

describe('reopening the screens a restart closed', () => {
  beforeEach(forgetScreen);

  it('reopens the Pane and tab that was open, once, on the same computer', () => {
    rememberScreen('host-a', root(home, pane));

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([{ pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } }]);
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);
  });

  it('reopens every screen that was under the top one, bottom first', () => {
    rememberScreen('host-a', root(home, { name: 'session/[sessionId]', params: { sessionId: 's1' } }, pane, { name: 'settings' }, { name: 'settings/voice' }));

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([
      { pathname: '/session/[sessionId]', params: { sessionId: 's1' } },
      { pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } },
      { pathname: '/settings', params: {} },
      { pathname: '/settings/voice', params: {} },
    ]);
  });

  it('reopens an approval and a folder screen by their own paths', () => {
    rememberScreen('host-a', root(home, { name: 'approval/[notifyId]', params: { notifyId: 'n1', paneId: 'p1' } }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([{ pathname: '/approval/[notifyId]', params: { notifyId: 'n1', paneId: 'p1' } }]);

    rememberScreen('host-a', root(home, { name: 'panes/index' }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([{ pathname: '/panes', params: {} }]);
  });

  it('reopens the sheet that was open, over its screen', () => {
    rememberScreen('host-a', root(home, pane, { name: 'pane/[paneId]/permission', params: { paneId: 'p1', requestId: 'r1' } }));

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([
      { pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } },
      { pathname: '/pane/[paneId]/permission', params: { paneId: 'p1', requestId: 'r1' } },
    ]);
  });

  it('reopens a sheet over Home', () => {
    rememberScreen('host-a', root(home, { name: 'new' }));

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([{ pathname: '/new', params: {} }]);
  });

  it('leaves out the camera, a pairing prompt and the link router, which a restart must not replay', () => {
    rememberScreen('host-a', root(home, pane, { name: 'scan' }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([{ pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } }]);

    rememberScreen('host-a', root(home, { name: 'pair', params: { code: 'one-time' } }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);

    rememberScreen('host-a', root({ name: 'connect' }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);

    rememberScreen('host-a', root(home, { name: 'open', params: { paneId: 'p1' } }));
    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);
  });

  it('opens nothing over Home', () => {
    rememberScreen('host-a', root(home));

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);
  });

  it('opens nothing on another computer', () => {
    rememberScreen('host-a', root(home, pane));

    expect(takeScreensToReopen('host-b', paneExists)).toEqual([]);
  });

  it('stops at a Pane that is gone: the screens under it reopen, it and what was over it do not', () => {
    rememberScreen('host-a', root(home, { name: 'panes/[section]', params: { section: 'sessions' } }, pane, { name: 'pane/[paneId]/permission', params: { paneId: 'p1' } }));

    expect(takeScreensToReopen('host-a', paneId => paneId !== 'p1')).toEqual([{ pathname: '/panes/[section]', params: { section: 'sessions' } }]);
  });

  it('opens nothing after the person left the app', () => {
    rememberScreen('host-a', root(pane));
    forgetScreen();

    expect(takeScreensToReopen('host-a', paneExists)).toEqual([]);
  });
});

describe('counting the screens in the stack', () => {
  it('counts the root and every screen, but no sheet', () => {
    expect(screenCount(root(home))).toBe(1);
    expect(screenCount(root(home, pane))).toBe(2);
    expect(screenCount(root(home, pane, { name: 'pane/[paneId]/permission', params: { paneId: 'p1' } }))).toBe(2);
    expect(screenCount(root(home, pane, { name: 'settings' }))).toBe(3);
  });

  it('treats the Recent switcher as a sheet: the screen under it is still the open one', () => {
    expect(screenCount(root(home, pane, { name: 'recent' }))).toBe(2);
    expect(topScreen(root(home, pane, { name: 'recent' }))).toEqual({ pathname: '/pane/[paneId]', params: { paneId: 'p1', panelId: 'tab-2' } });
  });
});

describe('telling whether a screen closed', () => {
  const keyed = (key: string) => ({ name: 'pane/[paneId]/index', key });

  it('is true when Back closes the top screen or a sheet over it', () => {
    expect(closedAny(root({ ...home, key: 'h' }, keyed('a')), root({ ...home, key: 'h' }))).toBe(true);
    expect(closedAny(root({ ...home, key: 'h' }, keyed('a'), { name: 'pane/[paneId]/permission', key: 's' }), root({ ...home, key: 'h' }, keyed('a')))).toBe(true);
  });

  it('is true when Home replaces the open screen with another', () => {
    expect(closedAny(root({ ...home, key: 'h' }, keyed('a')), root({ ...home, key: 'h' }, keyed('b')))).toBe(true);
  });

  it('is false when a screen opens over the others', () => {
    expect(closedAny(root({ ...home, key: 'h' }, keyed('a')), root({ ...home, key: 'h' }, keyed('a'), keyed('b')))).toBe(false);
  });
});

describe('the screen a sheet is open over', () => {
  it('is the top screen under a sheet, which steps back behind it', () => {
    expect(screenUnderSheet(root({ ...home, key: 'h' }, { name: 'menu', key: 'n' }))).toBe('h');
    // New covers the screen: nothing shows behind it to step back.
    expect(screenUnderSheet(root({ ...home, key: 'h' }, { name: 'new', key: 'n' }))).toBeNull();
    expect(screenUnderSheet(root({ ...home, key: 'h' }, { ...pane, key: 'p' }, { name: 'pane/[paneId]/new-panel', key: 's' }))).toBe('p');
  });

  it('is none without a sheet on top, or under a full-screen modal', () => {
    expect(screenUnderSheet(root({ ...home, key: 'h' }, { ...pane, key: 'p' }))).toBeNull();
    expect(screenUnderSheet(root({ ...home, key: 'h' }, { name: 'scan', key: 's' }))).toBeNull();
    expect(screenUnderSheet(undefined)).toBeNull();
  });
});

describe('a sheet or modal on top of the stack', () => {
  it('is New Session or a menu over a screen, and nothing over a plain screen', () => {
    expect(overlayOnTop(root(home, pane, { name: 'new' }))).toBe(true);
    expect(overlayOnTop(root(home, pane, { name: 'menu' }))).toBe(true);
    expect(overlayOnTop(root(home, pane))).toBe(false);
    expect(overlayOnTop(undefined)).toBe(false);
  });
});

describe('an alert tapped while screens are open', () => {
  const link = { name: 'open' };
  const session = { name: 'session/[sessionId]', params: { sessionId: 's1' } };
  const alertFor = (sessionId: string) => ({ pathname: '/session/[sessionId]', params: { sessionId, panelId: 'chat' } });

  it('opens over them, so Back returns to them', () => {
    expect(openOverScreens(root(home, session, link), alertFor('s2'))).toBe('over');
    expect(openOverScreens(root(home, link), alertFor('s2'))).toBe('over');
  });

  it('goes back to the one it is about when that is open, so a chat never shows twice', () => {
    expect(openOverScreens(root(home, pane, session, link), alertFor('s1'))).toBe('there');
    expect(openOverScreens(root(home, session, pane, link), alertFor('s1'))).toBe('there');
    // Under another Session the router can't go back to it.
    expect(openOverScreens(root(home, session, { ...session, params: { sessionId: 's2' } }, link), alertFor('s1'))).toBeNull();
  });

  it('starts from Home with a sheet or an alert still opening over them, with many screens, and in an app a link has just started', () => {
    for (const sheet of ['new', 'share', 'snooze', 'open']) expect(openOverScreens(root(home, session, { name: sheet }, link), alertFor('s2')), sheet).toBeNull();
    expect(openOverScreens(root(home, pane, session, pane, session, link), alertFor('s2'))).toBeNull();
    expect(openOverScreens(root(link), alertFor('s2'))).toBeNull();
  });
});

describe('going to a Session from a screen over others', () => {
  const session = { name: 'session/[sessionId]', params: { sessionId: 's1' } };
  const to = (sessionId: string) => ({ pathname: '/session/[sessionId]', params: { sessionId, panelId: 'chat' } });

  it('tells whether the nearest one open is it, another, or none', () => {
    expect(nearestIs(root(home, session, { name: 'viewer' }), to('s1'))).toBe(true);
    expect(nearestIs(root(home, session, { name: 'viewer' }), to('s2'))).toBe(false);
    expect(nearestIs(root(home, { name: 'viewer' }), to('s1'))).toBeUndefined();
  });
});
