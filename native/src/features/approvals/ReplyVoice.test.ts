import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

const saved = vi.hoisted((): { words: unknown[][]; cleared: unknown[][] } => ({ words: [], cleared: [] }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({ Keyboard: { dismiss: () => undefined } }));
vi.mock('expo-audio', () => ({ requestRecordingPermissionsAsync: () => Promise.resolve({ granted: true }), setAudioModeAsync: () => Promise.resolve() }));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('@/features/voice/VoiceAudio', () => ({ VoiceAudio: 'VoiceAudio' }));
vi.mock('@/features/voice/dictationPreferences', async () => {
  const { createStore } = await import('zustand/vanilla');
  const read = <T>(initial: T) => {
    const store = createStore<T>(() => initial);
    return Object.assign(<R>(select: (state: T) => R) => select(store.getState()), { getState: store.getState, setState: store.setState });
  };
  return { useDictationPreferences: read({ mode: null, sendOnStop: false }), useDictationOwner: read<{ owner: string | null }>({ owner: null }) };
});
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: { whenConnected: () => Promise.resolve() }, profile: { baseUrl: 'http://host', token: 't' } }),
  invokeChannel: () => Promise.resolve({ text: 'hello' }),
}));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }) }));
vi.mock('../notify/replyDrafts', () => ({ addBoxWords: (...words: unknown[]) => void saved.words.push(words), clearPick: (...pick: unknown[]) => void saved.cleared.push(pick) }));

const { ReplyVoiceProvider, useCardVoice, useReplyVoice } = await import('./ReplyVoice');

/** The provider, a card, and the composer open on one of its boxes, each rendered again until nothing changes. */
function mount() {
  const [above, card, composer] = [react.create(), react.create(), react.create()];
  const sent = vi.fn();
  let open = true;
  let audioGiven = false;
  const sync = () => {
    let shared;
    do shared = react.render(above, () => ReplyVoiceProvider({ children: null })); while (above.dirty);
    // SAFETY: the provider draws its context with its value, around VoiceAudio once dictation was used.
    const { type, props } = shared as unknown as { type: { value: unknown }; props: { value: { voice: { audio: { onReady: (audio: unknown) => void } | null } } } };
    type.value = props.value;
    if (props.value.voice.audio && !audioGiven) {
      audioGiven = true;
      props.value.voice.audio.onReady({ recorder: { uri: 'file:///a.m4a', prepareToRecordAsync: () => Promise.resolve(), record: () => undefined, stop: () => Promise.resolve(), getStatus: () => ({ metering: 0 }) }, stream: { stop: () => undefined } });
    }
    return {
      card: react.render(card, () => useCardVoice('card', ['box'], sent)),
      box: open ? react.render(composer, () => useReplyVoice('card', 'box', 1)) : null,
    };
  };
  sync();
  return {
    sent,
    get now() { return sync(); },
    /** The composer unmounts, as it does when its answer is done with. */
    close: () => { open = false; react.unmount(composer); },
    until: (phase: string) => vi.waitFor(() => expect(sync().card.phase).toBe(phase)),
  };
}

beforeEach(() => {
  saved.words = [];
  saved.cleared = [];
  vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => Promise.resolve({}) }));
  vi.stubGlobal('FileReader', class {
    result = 'data:audio/x-m4a;base64,AAAA';
    onload: (() => void) | null = null;
    readAsDataURL() { queueMicrotask(() => this.onload?.()); }
  });
});

it('types a dictated answer once when the check or the X closes the composer, and sends nothing', async () => {
  const card = mount();
  card.now.box?.toggle();
  await card.until('listening');
  card.close();
  await card.until('idle');
  expect(saved.words).toEqual([['card', 'box', 'hello']]);
  expect(card.sent).not.toHaveBeenCalled();
});

it('sends a dictated answer once its words are in, when Send also closes the composer', async () => {
  const card = mount();
  card.now.box?.toggle();
  await card.until('listening');
  expect(card.now.card.finishAndSend()).toBe(true);
  card.close();
  expect(card.sent).not.toHaveBeenCalled();
  await card.until('idle');
  expect(saved.words).toEqual([['card', 'box', 'hello']]);
  expect(card.sent).toHaveBeenCalledTimes(1);
});

it('takes the pick off as the recording starts, and not again when its words land', async () => {
  const card = mount();
  card.now.box?.toggle();
  expect(saved.cleared).toEqual([['card', 1]]);
  await card.until('listening');
  card.close();
  await card.until('idle');
  expect(saved.words).toHaveLength(1);
  expect(saved.cleared).toHaveLength(1);
});
