import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { miniReact as react } from '@/testing/miniReact';

import { ownWordsBox } from './answerInPlace';

const phone = vi.hoisted((): { granted: boolean; heard: string; broken: boolean; item: unknown; said: string[]; appState: string; appListeners: ((state: string) => void)[] } => ({ granted: true, heard: 'hello', broken: false, item: undefined, said: [], appState: 'active', appListeners: [] }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({
  Keyboard: { dismiss: () => undefined },
  AppState: {
    get currentState() { return phone.appState; },
    addEventListener: (_: string, listener: (state: string) => void) => { phone.appListeners.push(listener); return { remove: () => { phone.appListeners = phone.appListeners.filter(other => other !== listener); } }; },
  },
}));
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
  invokeChannel: () => phone.broken ? Promise.reject(new Error('The host could not read the recording.')) : Promise.resolve({ text: phone.heard }),
}));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }) }));
vi.mock('@/ui/toast', () => ({ showToast: ({ message }: { message: string }) => void phone.said.push(message) }));
vi.mock('../notify/hooks', async () => {
  const { itemOfCard } = await import('../notify/replyDrafts');
  // SAFETY: every test puts the approval it shows here.
  return { useItemOfCard: () => (card: string) => itemOfCard('host-1', card, [phone.item as NotifyItem]) };
});
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { ReplyVoiceProvider, useAfterWords, useApprovalVoice, useCardVoice, useHeldVoice, useOpenReply, useReplyOpening, useReplyVoice, useWordsAdded } = await import('./ReplyVoice');
const { askCard, draftOf, setBoxText, startLanding, useApprovalReply } = await import('../notify/replyDrafts');

let count = 0;
let item: NotifyItem;
const reply = () => useApprovalReply(item);

/** The provider, a card, and the composer open on one of its boxes, each rendered again until nothing changes. */
function mount(box = ownWordsBox(item, 0), replaces: number | undefined = box === 'reply' ? undefined : 0, key = reply().card) {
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
      card: react.render(card, () => useCardVoice(key, [box], sent)),
      box: open ? react.render(composer, () => useReplyVoice(key, box, replaces)) : null,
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
  Object.assign(phone, { granted: true, heard: 'hello', broken: false, item, said: [], appState: 'active' });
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

/** Presses Send while it records; what went, and what the phone said. */
async function pressSend(meanwhile: () => void = () => undefined, box?: string, key?: string) {
  const card = mount(box, undefined, key);
  const sent: unknown[] = [];
  card.sent.mockImplementation(() => void sent.push(reply().read().answer));
  card.now.box?.toggle();
  await card.until('listening');
  expect(card.now.card.finishAndSend()).toBe(true);
  meanwhile();
  await card.until('idle');
  return { sent, said: phone.said };
}

it('puts the pick back but sends nothing when Send was pressed on a recording that heard nothing', async () => {
  phone.heard = '';
  for (const older of ['', 'older']) {
    setBoxText(reply().card, ownWordsBox(item, 0), older, 0);
    reply().pick(0, 'Approve');
    const { sent, said } = await pressSend();
    expect(sent).toEqual([]);
    expect(said).toEqual(['Nothing was heard, so nothing was sent.']);
    expect(reply().read().answer).toEqual({ picks: ['Approve'] });
    phone.said = [];
  }
});

it('sends nothing from the full approval either, where the pick stays on while a note is recorded', async () => {
  phone.heard = '';
  for (const older of ['', 'older']) {
    setBoxText(reply().card, 'reply', older);
    reply().pick(0, 'Approve');
    expect(await pressSend(undefined, 'reply')).toEqual({ sent: [], said: ['Nothing was heard, so nothing was sent.'] });
    expect(reply().read().answer).toEqual({ picks: ['Approve'], ...(older ? { text: older } : {}) });
    phone.said = [];
  }
});

it('sends nothing when the microphone is refused or the recording is thrown away after Send was pressed', async () => {
  reply().pick(0, 'Approve');
  for (const how of ['refused', 'thrown away']) {
    phone.granted = how !== 'refused';
    const card = mount();
    card.now.box?.toggle();
    if (how === 'thrown away') await card.until('listening');
    expect(card.now.card.finishAndSend(), how).toBe(true);
    if (how === 'thrown away') card.now.box?.cancel();
    await card.until('idle');
    expect(card.sent, how).not.toHaveBeenCalled();
    expect(reply().read().answer, how).toEqual({ picks: ['Approve'] });
  }
});

it('sends only what stood when Send was pressed, and the words it waited for', async () => {
  const deploy: NotifyItem = { ...item, ui: 'options', questions: [{ title: 'Run it?', choices: [{ label: 'Yes' }] }, { title: 'Tell the team?', choices: [{ label: 'Tell' }] }] };
  phone.item = item = deploy;
  reply().pick(1, 'Tell');
  // A file for question 2 is refused after Send was pressed: its pick goes back, and that Send never saw it.
  const file = startLanding({ card: reply().card, box: ownWordsBox(item, 1), replaces: 1 }, () => item);
  const { sent, said } = await pressSend(() => file.end());
  expect(reply().picks[1]).toBe('Tell');
  expect(sent).toEqual([]);
  expect(said).toEqual(['Your answer changed, so it wasn’t sent. Check it and press Send again.']);
});

it.each([
  ['reworded by a relay, which keeps its version', { title: 'Drop the production database?' }],
  ['updated to a new version', { version: 2 }],
])('sends nothing when the approval was %s after Send was pressed, and keeps the words', async (_how, change) => {
  for (const box of ['reply', undefined]) {
    phone.item = item = { ...item, id: `q-${++count}`, title: 'Run the migration?', version: 1 };
    phone.said = [];
    reply().pick(0, 'Approve');
    const { sent, said } = await pressSend(() => { phone.item = item = { ...item, ...change }; }, box);
    expect(sent).toEqual([]);
    expect(said).toEqual(['This approval changed, so nothing was sent. Check it and press Send again.']);
    expect(JSON.stringify(reply().draft)).toContain('hello');
  }
});

it('sends no dictated question about an approval that was reworded after Send was pressed', async () => {
  const ask = askCard(reply().card);
  expect((await pressSend(undefined, 'reply', ask)).sent).toHaveLength(1);
  const { sent, said } = await pressSend(() => { phone.item = item = { ...item, title: 'Drop the production database?' }; }, 'reply', ask);
  expect(sent).toEqual([]);
  expect(said).toEqual(['This approval changed, so nothing was sent. Check it and press Send again.']);
  expect(draftOf(ask).text).toContain('hello');
});

it('sends nothing when a pick goes back as the words land', async () => {
  reply().pick(0, 'Approve');
  const place = { card: reply().card, box: ownWordsBox(item, 0), replaces: 0 };
  const refused = startLanding(place, () => item);
  refused.end();
  const { sent } = await pressSend(() => refused.again());
  refused.end();
  for (const answer of sent) expect(answer).toEqual({ picks: [''], text: 'hello' });
});

it('keeps recording the reply while its approval stays open, and puts the words in once the approval is left', async () => {
  const card = mount('reply');
  const page = react.create();
  const showPage = () => react.render(page, () => useHeldVoice(reply().card));
  showPage();
  card.now.box?.toggle();
  // The approval draws again as the recording starts.
  showPage();
  await card.until('listening');
  showPage();
  // The reply box goes with its part (Files, or a file opened over the approval).
  card.close();
  expect(card.now.card.phase).toBe('listening');
  // Previous, Next or Back.
  react.unmount(page);
  await card.until('idle');
  expect(draftOf(reply().card).text).toBe('hello');
  expect(phone.said).toEqual(['Added to your reply on “Run the migration?”. Not sent.']);
});

it.each([['kept', 'hello'], ['thrown away', '']] as const)('stops a recording from another control on the same reply (%s), and says when its words are in', async (how, heard) => {
  {
    const card = mount('reply');
    const page = react.create();
    react.render(page, () => useHeldVoice(reply().card));
    card.now.box?.toggle();
    await card.until('listening');
    card.close();
    const bar = react.create();
    const control = () => react.render(bar, () => ({ voice: useReplyVoice(reply().card, 'reply'), added: useWordsAdded(reply().card) }));
    expect(control().voice.phase, how).toBe('listening');
    expect(control().added, how).toBeNull();
    if (how === 'kept') control().voice.finish();
    else control().voice.cancel();
    await card.until('idle');
    expect(draftOf(reply().card).text, how).toBe(heard);
    expect(control().added !== null, how).toBe(how === 'kept');
    expect(phone.said, how).toEqual([]);
    react.unmount(bar);
    react.unmount(page);
    card.leave();
  }
});

it('ends a recording when the phone goes to the background, and keeps its words', async () => {
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  phone.appState = 'background';
  for (const listener of phone.appListeners) listener('background');
  await card.until('idle');
  expect(draftOf(reply().card).text).toBe('hello');
  card.leave();
});

it('switches to another computer only once the words are in this approval', async () => {
  const card = mount('reply');
  const page = react.create();
  react.render(page, () => useHeldVoice(reply().card));
  card.now.box?.toggle();
  await card.until('listening');
  card.close();
  const switched = vi.fn();
  const arrows = react.create();
  react.render(arrows, () => useAfterWords())(switched);
  expect(switched).not.toHaveBeenCalled();
  await card.until('idle');
  expect(switched).toHaveBeenCalledOnce();
  expect(draftOf(reply().card).text).toBe('hello');
  expect(phone.said).toEqual(['Added to your reply on “Run the migration?”. Not sent.']);
  react.unmount(arrows);
  react.unmount(page);
  card.leave();
});

it('opens the box the words went into, and the bar still says why a recording there failed', async () => {
  const box = ownWordsBox(item, 0);
  expect(box).not.toBe('reply');
  {
    const card = mount(box);
    const page = react.create();
    react.render(page, () => useHeldVoice(reply().card));
    let opened: string | null = null;
    const bar = react.create();
    const draw = () => react.render(bar, () => {
      useReplyOpening(reply().card, shown => { opened = shown; });
      return { voice: useApprovalVoice(reply().card), open: useOpenReply(reply().card) };
    });
    draw();
    card.now.box?.toggle();
    await card.until('listening');
    card.close();
    draw().voice.finish();
    await card.until('idle');
    expect(reply().read().answer).toEqual({ picks: [''], text: 'hello' });
    draw().open();
    card.now;
    draw();
    expect(opened).toBe(box);
    phone.broken = true;
    card.now;
    const again = react.create();
    react.render(again, () => useReplyVoice(reply().card, box, 0)).toggle();
    await card.until('listening');
    draw().voice.finish();
    await card.until('idle');
    expect(draw().voice.error).toBe('Could not reach the host to transcribe the recording.');
    react.unmount(again);
    react.unmount(bar);
    react.unmount(page);
    card.leave();
  }
});

it('ends the recording when the screen holds another approval, and puts the words in the first', async () => {
  const card = mount('reply');
  const first = reply().card;
  const screen = react.create();
  let shown = first;
  const showScreen = () => react.render(screen, () => useHeldVoice(shown));
  showScreen();
  card.now.box?.toggle();
  await card.until('listening');
  card.close();
  showScreen();
  expect(card.now.card.phase).toBe('listening');
  // Next: the deck shows another approval, while the first stays mounted beside it.
  shown = 'approval/host-1/q-other';
  showScreen();
  await card.until('idle');
  expect(draftOf(first).text).toBe('hello');
  expect(phone.said).toEqual(['Added to your reply on “Run the migration?”. Not sent.']);
  react.unmount(screen);
  card.leave();
});

it('starts a recording only for the approval on screen, not one parked beside it', async () => {
  const card = mount('reply');
  const screen = react.create();
  let shown = 'approval/host-1/q-other';
  const showScreen = () => react.render(screen, () => useHeldVoice(shown));
  showScreen();
  const bar = react.create();
  const parked = () => react.render(bar, () => useApprovalVoice(reply().card));
  // Next has moved the deck on; this approval's mic is still mounted, out of sight.
  await parked().start();
  parked().toggle();
  expect(card.now.card.phase).toBe('idle');
  // Back on screen, the same mic records.
  shown = reply().card;
  showScreen();
  parked().toggle();
  await card.until('listening');
  parked().cancel();
  await card.until('idle');
  react.unmount(bar);
  react.unmount(screen);
  card.leave();
});
