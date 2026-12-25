import { expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ still: false }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), useRef: (current: unknown) => ({ current }) }));
vi.mock('react-native', () => ({ TextInput: { State: {} } }));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => phone.still }));

const { useFocusedBoxInView } = await import('./useFocusedBoxInView');

it.each([[false, true], [true, false]])('with Reduce Motion %s, animates the scroll to the end: %s', (still, animated) => {
  phone.still = still;
  const view = useFocusedBoxInView(true);
  const scrollToEnd = vi.fn();
  // SAFETY: only its scroll is used.
  Object.assign(view.ref, { current: { scrollToEnd } });
  view.onContentSizeChange();
  expect(scrollToEnd).toHaveBeenCalledWith({ animated });
});
