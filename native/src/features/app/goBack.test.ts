import { beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ canGoBack: vi.fn(() => true), back: vi.fn(), replace: vi.fn() }));
vi.mock('expo-router', () => ({ router }));

import { goBack } from './goBack';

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
