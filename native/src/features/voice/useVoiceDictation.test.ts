import { beforeEach, expect, it, vi } from 'vitest';

/**
 * Runs the real hook without a renderer: `react` is replaced by just enough of its hooks to hold one
 * box's state, run its effects after each render and render again when state changes.
 */
const react = vi.hoisted(() => {
  interface Box {
    id: string;
    slots: unknown[];
    at: number;
    dirty: boolean;
    effects: { run: () => void | (() => void); deps: readonly unknown[] | undefined; slot: number }[];
  }
  let current: Box | null = null;
  let boxes = 0;
  const box = (): Box => {
    if (!current) throw new Error('a hook ran outside a render');
    return current;
  };
  const slot = <T>(create: () => T): { value: T; index: number; owner: Box } => {
    const owner = box();
    const index = owner.at++;
    if (index >= owner.slots.length) owner.slots.push(create());
    // SAFETY: a slot always holds what the same hook call put there.
    return { value: owner.slots[index] as T, index, owner };
  };
  const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined) =>
    !before || !after || before.length !== after.length || before.some((value, index) => !Object.is(value, after[index]));
  return {
    create: (): Box => ({ id: `box-${++boxes}`, slots: [], at: 0, dirty: true, effects: [] }),
    render<T>(target: Box, hook: () => T): T {
      current = target;
      target.at = 0;
      target.dirty = false;
      target.effects = [];
      try {
        const result = hook();
        const pending = target.effects;
        for (const effect of pending) {
          // SAFETY: an effect's slot holds its own record.
          const kept = target.slots[effect.slot] as { deps: readonly unknown[] | undefined; cleanup?: void | (() => void); ran: boolean };
          if (kept.ran && !changed(kept.deps, effect.deps)) continue;
          kept.cleanup?.();
          kept.deps = effect.deps;
          kept.ran = true;
          kept.cleanup = effect.run();
        }
        return result;
      } finally {
        current = null;
      }
    },
    unmount(target: Box) {
      for (const kept of target.slots) {
        if (kept && typeof kept === 'object' && 'cleanup' in kept && typeof kept.cleanup === 'function') kept.cleanup();
      }
    },
    hooks: {
      useState<T>(initial: T | (() => T)) {
        // SAFETY: the initial value is a function only in its lazy form.
        const { value, index, owner } = slot<T>(() => (typeof initial === 'function' ? (initial as () => T)() : initial));
        const set = (next: T | ((before: T) => T)) => {
          // SAFETY: the same slot, read back as its own type.
          const before = owner.slots[index] as T;
          // SAFETY: an updater is a function of the value before.
          const after = typeof next === 'function' ? (next as (before: T) => T)(before) : next;
          if (Object.is(before, after)) return;
          owner.slots[index] = after;
          owner.dirty = true;
        };
        return [value, set] as const;
      },
      useRef: <T>(initial: T) => slot(() => ({ current: initial })).value,
      useId: () => slot(() => box().id).value,
      useEffect(run: () => void | (() => void), deps?: readonly unknown[]) {
        const { index, owner } = slot(() => ({ deps: undefined, ran: false }));
        owner.effects.push({ run, deps, slot: index });
      },
      useEffectEvent<A extends unknown[], R>(handler: (...args: A) => R) {
        const kept = slot(() => ({ handler })).value;
        kept.handler = handler;
        return (...args: A) => kept.handler(...args);
      },
    },
  };
});

const world = vi.hoisted(() => ({
  permission: true,
  transcribe: (): Promise<{ text: string }> => Promise.resolve({ text: 'hello there' }),
}));

vi.mock('react', () => react.hooks);
vi.mock('expo-audio', () => ({
  requestRecordingPermissionsAsync: () => Promise.resolve({ granted: world.permission }),
  setAudioModeAsync: () => Promise.resolve(),
}));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: { Warning: 'warning' } }));
// The two stores, without zustand's React binding: a box reads them afresh on every render.
vi.mock('./dictationPreferences', async () => {
  const { createStore } = await import('zustand/vanilla');
  const readEachRender = <T>(initial: T) => {
    const store = createStore<T>(() => initial);
    return Object.assign(<R>(selector: (state: T) => R) => selector(store.getState()), { getState: store.getState, setState: store.setState });
  };
  return {
    useDictationPreferences: readEachRender<{ mode: 'streaming' | 'recorded' | null; sendOnStop: boolean }>({ mode: null, sendOnStop: false }),
    useDictationOwner: readEachRender<{ owner: string | null }>({ owner: null }),
  };
});
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: { whenConnected: () => Promise.resolve() }, profile: { baseUrl: 'http://host', token: 't' } }),
  invokeChannel: () => world.transcribe(),
}));
vi.mock('../hosts/hostSettings', () => ({
  useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }),
}));

const { useVoiceDictation } = await import('./useVoiceDictation');
const { useDictationOwner, useDictationPreferences } = await import('./dictationPreferences');
const { MIC_PERMISSION_MESSAGE } = await import('./dictationRules');

/** One box with a mic: the hook, the text it was given, and a recorder that always has a clip. */
function mountBox() {
  const target = react.create();
  const texts: { text: string; send: boolean }[] = [];
  const hook = () => useVoiceDictation((text, send) => { texts.push({ text, send }); });
  let latest = react.render(target, hook);
  const recorder = {
    uri: 'file:///clip.m4a',
    prepareToRecordAsync: () => Promise.resolve(),
    record: () => undefined,
    stop: () => Promise.resolve(),
    getStatus: () => ({ metering: 0 }),
  };
  const audio = { recorder, stream: { start: () => Promise.resolve(), stop: () => undefined }, countdownCue: undefined };
  let audioGiven = false;
  const sync = () => {
    // Always once more, so a change in the shared stores is seen; then until its own state settles.
    do latest = react.render(target, hook); while (target.dirty);
    // The screen mounts the audio objects once the hook asks for them.
    if (latest.audio && !audioGiven) {
      audioGiven = true;
      // SAFETY: the hook only calls the recorder and stream methods given here.
      latest.audio.onReady(audio as unknown as Parameters<typeof latest.audio.onReady>[0]);
    }
    return latest;
  };
  return {
    texts,
    get now() { return sync(); },
    async until(phase: string) {
      await vi.waitFor(() => expect(sync().phase).toBe(phase));
    },
    /** Starts a recording and keeps rendering while it opens; resolves to why it could not start, or null. */
    async start() {
      const result = sync().start();
      const rendering = setInterval(sync, 5);
      try {
        return await result;
      } finally {
        clearInterval(rendering);
      }
    },
    unmount: () => react.unmount(target),
  };
}

beforeEach(() => {
  world.permission = true;
  world.transcribe = () => Promise.resolve({ text: 'hello there' });
  useDictationOwner.setState({ owner: null });
  useDictationPreferences.setState({ sendOnStop: false });
  vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => Promise.resolve({}) }));
  vi.stubGlobal('FileReader', class {
    result = 'data:audio/x-m4a;base64,AAAA';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() { queueMicrotask(() => this.onload?.()); }
  });
});

it('gives a clean recording to its box, unsent while "Send when I stop" is off', async () => {
  const box = mountBox();
  box.now.toggle();
  await box.until('listening');
  box.now.toggle();
  await box.until('idle');
  expect(box.texts).toEqual([{ text: 'hello there', send: false }]);
  expect(useDictationOwner.getState().owner).toBeNull();
  box.unmount();
});

it('asks to send only when "Send when I stop" is on and the recording ended cleanly', async () => {
  useDictationPreferences.setState({ sendOnStop: true });
  const box = mountBox();
  box.now.toggle();
  await box.until('listening');
  box.now.toggle();
  await box.until('idle');
  expect(box.texts).toEqual([{ text: 'hello there', send: true }]);
  box.unmount();
});

it('gives no text and frees the microphone when the host cannot transcribe the clip', async () => {
  useDictationPreferences.setState({ sendOnStop: true });
  world.transcribe = () => Promise.reject(new Error('fal refused the key'));
  // The hook logs the host's failure; that line is expected here.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const box = mountBox();
  box.now.toggle();
  await box.until('listening');
  box.now.toggle();
  await box.until('idle');
  warn.mockRestore();
  expect(box.texts).toEqual([]);
  expect(box.now.error).toBe('Could not reach the host to transcribe the recording.');
  expect(useDictationOwner.getState().owner).toBeNull();
  box.unmount();
});

it('refuses a second box while the first one listens, and lets it record once the first has stopped', async () => {
  const first = mountBox();
  const second = mountBox();
  first.now.toggle();
  await first.until('listening');
  expect(second.now.recordingElsewhere).toBe(true);
  expect(await second.start()).toBe('Dictation is already recording in another box.');
  expect(second.now.phase).toBe('idle');

  first.now.toggle();
  await first.until('idle');
  expect(second.now.recordingElsewhere).toBe(false);
  expect(await second.start()).toBeNull();
  await second.until('listening');
  first.unmount();
  second.unmount();
});

it('frees the microphone for other boxes when permission is refused', async () => {
  world.permission = false;
  const box = mountBox();
  const other = mountBox();
  expect(await box.start()).toBe(MIC_PERMISSION_MESSAGE);
  expect(box.now.phase).toBe('idle');
  expect(box.now.error).toBe(MIC_PERMISSION_MESSAGE);
  expect(useDictationOwner.getState().owner).toBeNull();
  expect(other.now.recordingElsewhere).toBe(false);
  box.unmount();
  other.unmount();
});

it('frees the microphone when the screen that was recording goes away', async () => {
  const box = mountBox();
  const other = mountBox();
  box.now.toggle();
  await box.until('listening');
  expect(other.now.recordingElsewhere).toBe(true);
  box.unmount();
  expect(useDictationOwner.getState().owner).toBeNull();
  expect(await other.start()).toBeNull();
  other.unmount();
});
