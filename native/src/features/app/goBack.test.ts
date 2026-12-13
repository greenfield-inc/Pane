import { StackActions, StackRouter } from 'expo-router/build/react-navigation/routers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ canGoBack: vi.fn(() => true), back: vi.fn(), replace: vi.fn(), dismissTo: vi.fn() }));
vi.mock('expo-router', () => ({ router }));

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

describe('leaving for Home, on the app’s own stack router', () => {
  const stack = StackRouter({});
  const options = { routeNames: ['index', 'session', 'pair'], routeParamList: {}, routeGetIdList: {} };

  /** The stack's screens after `goHome`, from the ones open before it. */
  const homeFrom = (...names: string[]) => {
    let state = stack.getRehydratedState({ routes: names.map(name => ({ name })), index: names.length - 1 }, options);
    const go = (action: ReturnType<typeof StackActions.replace | typeof StackActions.popTo>) => {
      const next = stack.getStateForAction(state, action, options);
      if (next) state = stack.getRehydratedState(next, options);
    };
    router.replace.mockImplementation(() => go(StackActions.replace('index')));
    router.dismissTo.mockImplementation(() => go(StackActions.popTo('index')));
    goHome();
    return state.routes.map(route => route.name);
  };

  it('leaves one Home after pairing from a link while signed in', () => {
    expect(homeFrom('index', 'pair')).toEqual(['index']);
    expect(homeFrom('index', 'session', 'pair')).toEqual(['index']);
  });

  it('opens Home when the pairing link started the app', () => {
    expect(homeFrom('pair')).toEqual(['index']);
  });
});
