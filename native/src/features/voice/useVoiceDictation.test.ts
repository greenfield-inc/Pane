import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

const world = vi.hoisted(() => ({
  permission: true,
  transcribe: (): Promise<{ text: string }> => Promise.resolve({ text: 'hello there' }),
  calls: [] as [string, unknown[]][],
}));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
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
vi.mock('@/daemon/direct/checkedAddress', () => ({ machineSocketBase: async (_profile: object, base: string) => base }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: { whenConnected: () => Promise.resolve() }, profile: { baseUrl: 'http://host', token: 't' } }),
  invokeChannel: (_client: unknown, channel: string, args: unknown[]) => { world.calls.push([channel, args]); return world.transcribe(); },
}));
vi.mock('../hosts/hostSettings', () => ({
  useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }),
}));

/** The host's voice socket: it opens at once, and `hear` sends it a Deepgram result. */
const { FakeSocket } = vi.hoisted(() => ({ FakeSocket: class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = '';
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send() { return undefined; }
  close() { this.readyState = 3; }
  hear(transcript: string, isFinal: boolean) {
    this.onmessage?.({ data: JSON.stringify({ type: 'Results', is_final: isFinal, channel: { alternatives: [{ transcript }] } }) });
  }
} }));
// The hook keeps the WebSocket it finds when it loads.
vi.stubGlobal('WebSocket', FakeSocket);

const { useVoiceDictation } = await import('./useVoiceDictation');
const { useDictationOwner, useDictationPreferences } = await import('./dictationPreferences');
const { MIC_PERMISSION_MESSAGE } = await import('./dictationRules');

/** One box with a mic: the hook, the text it was given, and a recorder that always has a clip. */
function mountBox(options: Parameters<typeof useVoiceDictation>[1] = {}) {
  const target = react.create();
  const texts: { text: string; send: boolean }[] = [];
  const hook = () => useVoiceDictation((text, send) => { texts.push({ text, send }); }, options);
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
    async start(mode?: 'streaming' | 'recorded') {
      const result = sync().start(mode);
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
  world.calls = [];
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

it('reads a recording once when it is ended twice in one tap, and keeps a Send asked for by either', async () => {
  for (const ends of [[false, false], [true, false], [false, true]]) {
    const box = mountBox();
    box.now.toggle();
    await box.until('listening');
    // Both calls see the same render, as a button that ends the recording and closes its box does.
    const tap = box.now;
    for (const send of ends) tap.finish(send);
    await box.until('idle');
    expect(box.texts).toEqual([{ text: 'hello there', send: ends.includes(true) }]);
    box.unmount();
  }
});

it('does not send a later recording because an earlier one was sent', async () => {
  const box = mountBox();
  for (const send of [true, false]) {
    box.now.toggle();
    await box.until('listening');
    box.now.finish(send);
    await box.until('idle');
  }
  expect(box.texts.map(text => text.send)).toEqual([true, false]);
  box.unmount();
});

it('keeps every word shown when a live recording is thrown away, so Undo can read them back', async () => {
  const discarded: (() => Promise<string>)[] = [];
  const box = mountBox({ onDiscarded: again => void discarded.push(again) });
  expect(await box.start('streaming')).toBeNull();
  await box.until('listening');
  // Only interim words so far: Deepgram has finalized none of them.
  FakeSocket.last?.hear('ship it once the migration', false);
  expect(box.now.preview).toBe('ship it once the migration');
  box.now.cancel();
  await box.until('idle');
  expect(box.texts).toEqual([]);
  expect(discarded).toHaveLength(1);
  world.transcribe = () => Promise.resolve({ text: 'Ship it once the migration.' });
  expect(await discarded[0]?.()).toBe('Ship it once the migration.');
  expect(world.calls.at(-1)?.[0]).toBe('voice:finalize-streaming');
  expect(world.calls.at(-1)?.[1]).toEqual([expect.objectContaining({ rawText: 'ship it once the migration' })]);
});
