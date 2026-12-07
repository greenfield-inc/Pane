import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, string>();

vi.mock('expo-secure-store', () => ({
  getItem: (key: string) => stored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { stored.set(key, value); },
}));

beforeEach(() => {
  stored.clear();
  vi.resetModules();
});

describe('onboarding', () => {
  it('walks the pages in order and ends after the last', async () => {
    const { nextPage, ONBOARDING_PAGES } = await import('./onboardingFlow');
    expect(ONBOARDING_PAGES.map(page => page.art)).toEqual(['agents', 'approvals', 'connect']);
    expect(nextPage(0)).toBe(1);
    expect(nextPage(1)).toBe(2);
    expect(nextPage(2)).toBeNull();
  });

  it('reads the page from a scroll offset, clamped', async () => {
    const { pageAtOffset } = await import('./onboardingFlow');
    expect(pageAtOffset(0, 390)).toBe(0);
    expect(pageAtOffset(390 * 1.6, 390)).toBe(2);
    expect(pageAtOffset(-50, 390)).toBe(0);
    expect(pageAtOffset(390 * 9, 390)).toBe(2);
    expect(pageAtOffset(200, 0)).toBe(0);
  });

  it('shows once per phone', async () => {
    const first = await import('./onboardingFlow');
    expect(first.useOnboarding.getState().seen).toBe(false);
    first.useOnboarding.getState().markSeen();
    expect(first.useOnboarding.getState().seen).toBe(true);
    await vi.waitFor(() => expect(stored.get('onboarding.seen')).toBe('true'));

    vi.resetModules();
    const relaunched = await import('./onboardingFlow');
    expect(relaunched.useOnboarding.getState().seen).toBe(true);
  });
});
