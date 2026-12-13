import { StackActions, StackRouter } from 'expo-router/build/react-navigation/routers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ canGoBack: vi.fn(() => true), back: vi.fn(), replace: vi.fn((_href: string) => {}), dismissTo: vi.fn((_href: string) => {}) }));
const hosts = vi.hoisted(() => ({ demo: false, profiles: [{ id: 'mac' }], activeId: 'mac' as string | null }));
vi.mock('expo-router', () => ({ router }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => hosts } }));

import { goBack, goHome } from './goBack';

describe('a screen’s back arrow', () => {
  beforeEach(() => vi.clearAllMocks());

  it('closes the screen, so Home under it fills the window again', () => {
    router.canGoBack.mockReturnValue(true);
    goBack();
    expect(router.back).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('goes to Home when a link opened the screen with nothing under it', () => {
    router.canGoBack.mockReturnValue(false);
    goBack();
    expect(router.replace).toHaveBeenCalledWith('/');
    expect(router.back).not.toHaveBeenCalled();
  });
});

describe('leaving a pairing link, on the app’s own stack router', () => {
  const stack = StackRouter({});

  /** The stack's screens after `leave`, from the ones open before it. Signed out, only connect and pair are routes. */
  const after = (leave: () => void, signedIn: boolean, ...names: string[]) => {
    const options = { routeNames: signedIn ? ['index', 'session', 'pair'] : ['connect', 'pair'], routeParamList: {}, routeGetIdList: {} };
    const nameOf = (href: string) => (href === '/' ? 'index' : href.slice(1));
    let state = stack.getRehydratedState({ routes: names.map(name => ({ name })), index: names.length - 1 }, options);
    const go = (action: Parameters<typeof stack.getStateForAction>[1]) => {
      const next = stack.getStateForAction(state, action, options);
      if (next) state = stack.getRehydratedState(next, options);
    };
    hosts.activeId = signedIn ? 'mac' : null;
    router.canGoBack.mockReturnValue(names.length > 1);
    router.back.mockImplementation(() => go(StackActions.pop()));
    router.replace.mockImplementation((href: string) => go(StackActions.replace(nameOf(href))));
    router.dismissTo.mockImplementation((href: string) => go(StackActions.popTo(nameOf(href))));
    leave();
    return state.routes.map(route => route.name);
  };

  it('leaves one Home after pairing while signed in', () => {
    expect(after(goHome, true, 'index', 'pair')).toEqual(['index']);
    expect(after(goHome, true, 'index', 'session', 'pair')).toEqual(['index']);
  });

  it('opens Home when the pairing link started the app', () => {
    expect(after(goHome, true, 'pair')).toEqual(['index']);
  });

  it('cancels back to what was open', () => {
    expect(after(goBack, true, 'index', 'session', 'pair')).toEqual(['index', 'session']);
    expect(after(goBack, false, 'connect', 'pair')).toEqual(['connect']);
  });

  it('cancels to a first screen when the pairing link started the app', () => {
    expect(after(goBack, true, 'pair')).toEqual(['index']);
    expect(after(goBack, false, 'pair')).toEqual(['connect']);
  });
});
