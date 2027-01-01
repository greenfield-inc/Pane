import { expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => new Map<string, string>());
vi.mock('@/auth/secureStore', () => ({
  secureStore: { getItem: async (key: string) => saved.get(key) ?? null, setItem: async (key: string, value: string) => { saved.set(key, value); } },
}));

/** The preferences as the app reads them when it starts. */
const relaunch = async () => {
  vi.resetModules();
  const { useMachinePrefs } = await import('./machinePrefs');
  await new Promise(resolve => { setTimeout(resolve, 0); });
  return useMachinePrefs;
};

it('remembers Session or Pane in New, across relaunches', async () => {
  const first = await relaunch();
  expect(first.getState().newKind).toBe('session');
  first.getState().setNewKind('pane');
  expect(first.getState().newKind).toBe('pane');
  expect((await relaunch()).getState().newKind).toBe('pane');
});
