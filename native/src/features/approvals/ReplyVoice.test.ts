import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { miniReact as react } from '@/testing/miniReact';

import { ownWordsBox } from './answerInPlace';

const phone = vi.hoisted((): { granted: boolean; heard: string; item: unknown } => ({ granted: true, heard: 'hello', item: undefined }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({ Keyboard: { dismiss: () => undefined } }));
vi.mock('expo-audio', () => ({ requestRecordingPermissionsAsync: () => Promise.resolve({ granted: phone.granted }), setAudioModeAsync: () => Promise.resolve() }));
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
  useDaemon: () => ({ client: { whenConnected: () => Promise.resolve() }, profile: { id: 'host-1', baseUrl: 'http://host', token: 't' } }),
  invokeChannel: () => Promise.resolve({ text: phone.heard }),
}));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }) }));
vi.mock('../notify/hooks', () => ({ useItemOfCard: () => () => phone.item }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { ReplyVoiceProvider, useCardVoice, useReplyVoice } = await import('./ReplyVoice');
const { setBoxText, useApprovalReply } = await import('../notify/replyDrafts');

let count = 0;
let item: NotifyItem;
const reply = () => useApprovalReply(item);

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
      card: react.render(card, () => useCardVoice(reply().card, [ownWordsBox(item, 0)], sent)),
      box: open ? react.render(composer, () => useReplyVoice(reply().card, ownWordsBox(item, 0), 0)) : null,
    };
  };
  sync();
  return {
    sent,
    get now() { return sync(); },
    /** The composer unmounts, as it does when its answer is done with. */
    close: () => { open = false; react.unmount(composer); },
    /** The phone switches to another computer. */
    leave: () => react.unmount(above),
    until: (phase: string) => vi.waitFor(() => expect(sync().card.phase).toBe(phase)),
  };
}

beforeEach(() => {
  item = { id: `q-${++count}`, ui: 'approve', title: 'Run the migration?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  Object.assign(phone, { granted: true, heard: 'hello', item });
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
  expect(reply().read().answer).toEqual({ picks: [''], text: 'hello' });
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
  expect(reply().read().answer).toEqual({ picks: [''], text: 'hello' });
  expect(card.sent).toHaveBeenCalledTimes(1);
});

it('takes the pick off while it records, and puts the words in its place', async () => {
  reply().pick(0, 'Approve');
  const card = mount();
  card.now.box?.toggle();
  expect(reply().picks.some(Boolean)).toBe(false);
  await card.until('listening');
  card.close();
  await card.until('idle');
  expect(reply().read().answer).toEqual({ picks: [''], text: 'hello' });
});

it('puts the pick back when the microphone is refused, nothing is heard, the recording is thrown away or the computer is left', async () => {
  const ends: [string, (card: ReturnType<typeof mount>) => void | Promise<void>][] = [
    ['refused', () => undefined],
    ['nothing heard', async card => { phone.heard = ''; await card.until('listening'); card.now.box?.finish(); }],
    ['thrown away', async card => { await card.until('listening'); card.now.box?.cancel(); }],
  ];
  for (const [how, end] of ends) {
    phone.granted = how !== 'refused';
    setBoxText(reply().card, ownWordsBox(item, 0), 'older', 0);
    reply().pick(0, 'Approve');
    const card = mount();
    card.now.box?.toggle();
    expect(reply().picks.some(Boolean), how).toBe(false);
    await end(card);
    await card.until('idle');
    expect(reply().read().answer, how).toEqual({ picks: ['Approve'] });
  }
  phone.granted = true;
  const card = mount();
  card.now.box?.toggle();
  await card.until('listening');
  card.leave();
  expect(reply().read().answer).toEqual({ picks: ['Approve'] });
});

it('has the pick back before a Send pressed while recording goes, when nothing was heard', async () => {
  phone.heard = '';
  setBoxText(reply().card, ownWordsBox(item, 0), 'older', 0);
  reply().pick(0, 'Approve');
  const card = mount();
  const sent: unknown[] = [];
  card.sent.mockImplementation(() => void sent.push(reply().read().answer));
  card.now.box?.toggle();
  await card.until('listening');
  expect(card.now.card.finishAndSend()).toBe(true);
  await card.until('idle');
  expect(sent).toEqual([{ picks: ['Approve'] }]);
});
