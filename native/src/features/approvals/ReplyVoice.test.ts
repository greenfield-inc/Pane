import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { miniReact as react } from '@/testing/miniReact';


interface Said { message: string; tone?: string; action?: { label: string; onPress: () => void } }
const phone = vi.hoisted((): { granted: boolean; heard: string; broken: boolean; item: unknown; said: string[]; toasts: Said[]; copied: string[]; appState: string; appListeners: ((state: string) => void)[]; level: number } => ({ granted: true, heard: 'hello', broken: false, item: undefined, said: [], toasts: [], copied: [], appState: 'active', appListeners: [], level: 0 }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({
  Keyboard: { dismiss: () => undefined },
  AppState: {
    get currentState() { return phone.appState; },
    addEventListener: (_: string, listener: (state: string) => void) => { phone.appListeners.push(listener); return { remove: () => { phone.appListeners = phone.appListeners.filter(other => other !== listener); } }; },
  },
}));
vi.mock('expo-audio', () => ({ requestRecordingPermissionsAsync: () => Promise.resolve({ granted: phone.granted }), setAudioModeAsync: () => Promise.resolve() }));
vi.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => Promise.resolve(void phone.copied.push(text)) }));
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
vi.mock('@/daemon/direct/checkedAddress', () => ({ machineSocketBase: async (_profile: object, base: string) => base }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: { whenConnected: () => Promise.resolve() }, profile: { id: 'host-1', baseUrl: 'http://host', token: 't' } }),
  invokeChannel: () => phone.broken ? Promise.reject(new Error('The host could not read the recording.')) : Promise.resolve({ text: phone.heard }),
}));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: { voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } } }) }));
vi.mock('@/ui/toast', async original => ({
  ...await original<typeof import('@/ui/toast')>(),
  showToast: (toast: Said) => { phone.said.push(toast.message); phone.toasts.push(toast); return phone.toasts.length; },
}));
vi.mock('../notify/hooks', async () => {
  const { itemOfCard } = await import('../notify/replyDrafts');
  // SAFETY: every test puts the approval it shows here.
  return {
    useItemOfCard: () => (card: string) => itemOfCard('host-1', card, [phone.item as NotifyItem]),
    useCardItem: (card: string | null) => (card === null ? undefined : itemOfCard('host-1', card, [phone.item as NotifyItem])),
  };
});
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { ReplyVoiceProvider, useAfterWords, useApprovalVoice, useCardVoice, useHeldVoice, useOpenReply, usePicksWithWords, useRecordingBar, useRecordingDock, useReplyOpening, useReplyRecording, useReplyVoice, useWordsAdded, useWordsFirst } = await import('./ReplyVoice');
const { draftOf, setBoxText, useApprovalReply } = await import('../notify/replyDrafts');

let count = 0;
let item: NotifyItem;
const reply = () => useApprovalReply(item);

/** The provider, a card, and the composer open on one of its boxes, each rendered again until nothing changes. */
function mount(box = 'reply', key = reply().card) {
  const [above, composer] = [react.create(), react.create()];
  let card = react.create();
  const sent = vi.fn();
  let sends: () => void = sent;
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
      props.value.voice.audio.onReady({ recorder: { uri: 'file:///a.m4a', prepareToRecordAsync: () => Promise.resolve(), record: () => undefined, stop: () => Promise.resolve(), getStatus: () => ({ metering: phone.level }) }, stream: { stop: () => undefined } });
    }
    return {
      card: react.render(card, () => useCardVoice(key, [box], sends)),
      box: open ? react.render(composer, () => { const voice = useReplyVoice(key, box, 1); useRecordingDock(key, box, () => voice.finish()); return voice; }) : null,
    };
  };
  sync();
  return {
    sent,
    get now() { return sync(); },
    /** The card's form gives way to another with its own Send, as the answer does to a close with a message. */
    swap: (next: () => void) => { react.unmount(card); card = react.create(); sends = next; sync(); },
    /** ✓ or × closes the composer, which ends its recording and keeps the words. */
    close: () => { sync().box?.finish(); open = false; react.unmount(composer); },
    /** The composer goes from the screen with its part (Files), its approval or its Session tab; the recording carries on. */
    hide: () => { open = false; react.unmount(composer); },
    /** The phone switches to another computer. */
    leave: () => react.unmount(above),
    until: (phase: string) => vi.waitFor(() => expect(sync().card.phase).toBe(phase)),
  };
}

beforeEach(() => {
  item = { id: `q-${++count}`, ui: 'approve', title: 'Run the migration?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  Object.assign(phone, { granted: true, heard: 'hello', broken: false, item, said: [], toasts: [], copied: [], appState: 'active' });
  vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => Promise.resolve({}) }));
  vi.stubGlobal('FileReader', class {
    result = 'data:audio/x-m4a;base64,AAAA';
    onload: (() => void) | null = null;
    readAsDataURL() { queueMicrotask(() => this.onload?.()); }
  });
});

it('sends only the Send that was pressed: when another form takes its place before the words are in, nothing is sent', async () => {
  // Send answer, then Close with a message; or Close with message, then Cancel back to the answer.
  for (const order of ['answer, then a close', 'a close, then back to the answer']) {
    const card = mount();
    card.now.box?.toggle();
    await card.until('listening');
    expect(card.now.card.finishAndSend(), order).toBe(true);
    const other = vi.fn();
    card.swap(other);
    await card.until('idle');
    expect([card.sent.mock.calls.length, other.mock.calls.length], order).toEqual([0, 0]);
    // The words still land in the box they were dictated into.
    expect(draftOf(reply().card).text, order).toBe('hello');
    card.leave();
    item = { ...item, id: `q-${++count}` };
    phone.item = item;
  }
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
  card.hide();
  expect(card.sent).not.toHaveBeenCalled();
  await card.until('idle');
  expect(reply().read().answer).toEqual({ picks: [''], text: 'hello' });
  expect(card.sent).toHaveBeenCalledTimes(1);
});

it('keeps the pick while it records, and puts the words beside it (D-653)', async () => {
  reply().pick(0, 'Approve');
  const card = mount();
  card.now.box?.toggle();
  expect(reply().picks).toEqual(['Approve']);
  await card.until('listening');
  card.close();
  await card.until('idle');
  expect(reply().read().answer).toEqual({ picks: ['Approve'], text: 'hello' });
});

it('leaves the pick and what was typed when the microphone is refused, nothing is heard, the recording is thrown away or the computer is left', async () => {
  const ends: [string, (card: ReturnType<typeof mount>) => void | Promise<void>][] = [
    ['refused', () => undefined],
    ['nothing heard', async card => { phone.heard = ''; await card.until('listening'); card.now.box?.finish(); }],
    ['thrown away', async card => { await card.until('listening'); card.now.box?.cancel(); }],
  ];
  for (const [how, end] of ends) {
    phone.granted = how !== 'refused';
    setBoxText(reply().card, 'reply', 'older');
    reply().pick(0, 'Approve');
    const card = mount();
    card.now.box?.toggle();
    await end(card);
    await card.until('idle');
    expect(reply().read().answer, how).toEqual({ picks: ['Approve'], text: 'older' });
  }
  phone.granted = true;
  const card = mount();
  card.now.box?.toggle();
  await card.until('listening');
  card.leave();
  expect(reply().read().answer).toEqual({ picks: ['Approve'], text: 'older' });
});

/** Presses Send while it records; what went, and what the phone said. */
async function pressSend(meanwhile: () => void = () => undefined) {
  const card = mount();
  const sent: unknown[] = [];
  card.sent.mockImplementation(() => void sent.push(reply().read().answer));
  card.now.box?.toggle();
  await card.until('listening');
  expect(card.now.card.finishAndSend()).toBe(true);
  meanwhile();
  await card.until('idle');
  return { sent, said: phone.said };
}

it('sends nothing when Send was pressed on a recording that heard nothing', async () => {
  phone.heard = '';
  for (const older of ['', 'older']) {
    setBoxText(reply().card, 'reply', older);
    reply().pick(0, 'Approve');
    expect(await pressSend()).toEqual({ sent: [], said: ['Nothing was heard, so nothing was sent.'] });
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
  // A pick taken off after Send was pressed: that Send never saw it.
  const { sent, said } = await pressSend(() => reply().pick(1, ''));
  expect(reply().picks.filter(Boolean)).toEqual([]);
  expect(sent).toEqual([]);
  expect(said).toEqual(['Your answer changed, so it wasn’t sent. Check it and press Send again.']);
});

it.each([
  ['reworded by a relay, which keeps its version', { title: 'Drop the production database?' }],
  ['updated to a new version', { version: 2 }],
])('sends nothing when the approval was %s after Send was pressed, and keeps the words', async (_how, change) => {
  phone.item = item = { ...item, title: 'Run the migration?', version: 1 };
  reply().pick(0, 'Approve');
  const { sent, said } = await pressSend(() => { phone.item = item = { ...item, ...change }; });
  expect(sent).toEqual([]);
  expect(said).toEqual(['This approval changed, so nothing was sent. Check it and press Send again.']);
  expect(reply().text).toContain('hello');
});

/** What the floating button shows and does, drawn above the screens. */
function floating() {
  const button = react.create();
  return { get now() { return react.render(button, () => useReplyRecording()); }, gone: () => react.unmount(button) };
}

it('keeps recording when the reply box, then its approval, leave the screen, and the floating button stops it with the words in, unsent', async () => {
  const card = mount('reply');
  const button = floating();
  const page = react.create();
  const showPage = () => react.render(page, () => useHeldVoice(reply().card));
  showPage();
  card.now.box?.toggle();
  await card.until('listening');
  // In its box, the round button sits in the box's corner, and a tap there is the box's Use.
  expect(button.now?.docked).toBe(true);
  // Files: the box goes, the recording carries on, and the button floats.
  card.hide();
  expect(card.now.card.phase).toBe('listening');
  expect(button.now).toMatchObject({ docked: false, raised: false, title: 'Run the migration?', itemId: item.id, phase: 'listening' });
  // Next, Back, another screen.
  react.unmount(page);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(card.now.card.phase).toBe('listening');
  button.now?.stop();
  await card.until('idle');
  expect(button.now).toBeNull();
  expect(draftOf(reply().card).text).toBe('hello');
  expect(card.sent).not.toHaveBeenCalled();
  expect(phone.said).toEqual(['Added to your reply on “Run the migration?”. Not sent.']);
  button.gone();
  card.leave();
});

it('goes back from the floating button to the question the recording started on, in place when its approval is on screen', async () => {
  const card = mount('reply');
  const button = floating();
  const page = react.create();
  let opened: [string, number | undefined] | null = null;
  const showPage = () => react.render(page, () => { useHeldVoice(reply().card); useReplyOpening(reply().card, (box, at) => { opened = [box, at]; }); });
  showPage();
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  // On the approval's Files: back opens its reply box on question 2 (`at` 1) where it began.
  expect(button.now?.back()).toBe(true);
  card.now;
  showPage();
  expect(opened).toEqual(['reply', 1]);
  // On another screen: the caller opens the approval.
  react.unmount(page);
  card.now;
  expect(button.now?.back()).toBe(false);
  button.now?.discard();
  await card.until('idle');
  expect(draftOf(reply().card).text).toBe('');
  button.gone();
  card.leave();
});

it('keeps recording when another approval opens its answer box to type, and raises the button above that box', async () => {
  const card = mount('reply');
  const button = floating();
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  const other = react.create();
  react.render(other, () => useRecordingDock('approval/host-1/q-other', 'reply', () => undefined));
  card.now;
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(card.now.card.phase).toBe('listening');
  expect(button.now).toMatchObject({ docked: false, raised: true });
  react.unmount(other);
  button.now?.discard();
  await card.until('idle');
  button.gone();
  card.leave();
});

it('goes back from a file opened over the approval by leaving the file for the approval, on the starting question', async () => {
  const card = mount('reply');
  const button = floating();
  const page = react.create();
  let opened: [string, number | undefined] | null = null;
  // The approval stays mounted under the file, out of view: it holds nothing.
  const showPage = () => react.render(page, () => { useReplyOpening(reply().card, (box, at) => { opened = [box, at]; }); });
  showPage();
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  const file = react.create();
  const left = vi.fn();
  react.render(file, () => useRecordingBar(reply().card, true, left));
  card.now;
  expect(button.now).toMatchObject({ docked: false, raised: true });
  expect(button.now?.back()).toBe(true);
  expect(left).toHaveBeenCalledOnce();
  card.now;
  showPage();
  expect(opened).toEqual(['reply', 1]);
  expect(card.now.card.phase).toBe('listening');
  react.unmount(file);
  button.now?.discard();
  await card.until('idle');
  button.gone();
  card.leave();
});

it('keeps recording through 30 seconds of silence while the approval is read', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const card = mount('reply');
    card.now.box?.toggle();
    await card.until('listening');
    phone.level = -160;
    vi.setSystemTime(Date.now() + 45_000);
    // Past a few of the recording's quarter-second checks.
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(card.now.card.phase).toBe('listening');
    card.close();
    await card.until('idle');
    expect(draftOf(reply().card).text).toBe('hello');
    card.leave();
  } finally {
    vi.useRealTimers();
    phone.level = 0;
  }
});

it.each([['kept', 'hello'], ['thrown away', '']] as const)('stops a recording from another control on the same reply (%s), and says when its words are in', async (how, heard) => {
  {
    const card = mount('reply');
    const page = react.create();
    react.render(page, () => useHeldVoice(reply().card));
    card.now.box?.toggle();
    await card.until('listening');
    card.hide();
    const bar = react.create();
    const control = () => react.render(bar, () => ({ voice: useReplyVoice(reply().card, 'reply'), added: useWordsAdded(reply().card) }));
    expect(control().voice.phase, how).toBe('listening');
    expect(control().added, how).toBeNull();
    if (how === 'kept') control().voice.finish();
    else control().voice.cancel();
    await card.until('idle');
    expect(draftOf(reply().card).text, how).toBe(heard);
    expect(control().added !== null, how).toBe(how === 'kept');
    // Only a recording thrown away says so, with Undo.
    expect(phone.said, how).toEqual(how === 'kept' ? [] : ['Recording discarded.']);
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
  card.hide();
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

it('opens the reply box the words went into, and the bar still says why a recording there failed', async () => {
  const box = 'reply';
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
    card.hide();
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
    react.render(again, () => useReplyVoice(reply().card, box)).toggle();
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
  card.now;
  parked().toggle();
  await card.until('listening');
  parked().cancel();
  await card.until('idle');
  react.unmount(bar);
  react.unmount(screen);
  card.leave();
});

/** The toast that says `message`, to press its button. */
const toastSaying = (message: string) => phone.toasts.find(toast => toast.message === message);

it('ends a recording whose approval is answered elsewhere, and keeps its words to copy instead of in an answer that can’t go', async () => {
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  // Answered on the computer, by Autopilot or on another phone.
  phone.item = item = { ...item, state: 'answered' };
  await card.until('idle');
  expect(draftOf(reply().card).text).toBe('');
  const kept = '“Run the migration?” was already answered, so your words weren’t sent: “hello”';
  expect(phone.said).toEqual([kept]);
  toastSaying(kept)?.action?.onPress();
  expect(phone.copied).toEqual(['hello']);
  card.leave();
});

it('sends a one-tap answer on the recording’s approval with its words, once they are in', async () => {
  const card = mount('reply');
  setBoxText(reply().card, 'reply', 'Typed first.');
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  const sent: [string[], string][] = [];
  const row = react.create();
  const tap = (key: string) => react.render(row, () => usePicksWithWords(key, (picks, text) => void sent.push([picks, text])));
  // Another approval's Approve goes at once with what was typed there, and the recording carries on.
  setBoxText('approval/host-1/q-other', 'reply', 'Is CI green?');
  tap('approval/host-1/q-other')(['Approve']);
  expect(sent).toEqual([[['Approve'], 'Is CI green?']]);
  expect(card.now.card.phase).toBe('listening');
  // This one's waits for the words, then sends them with its pick.
  tap(reply().card)(['Approve']);
  expect(sent).toHaveLength(1);
  await card.until('idle');
  expect(sent[1]).toEqual([['Approve'], 'Typed first. hello']);
  react.unmount(row);
  card.leave();
});

it('closes with the words of a recording into the approval as the reason', async () => {
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  const reasons: string[] = [];
  const trash = react.create();
  react.render(trash, () => useWordsFirst())(reply().card, words => void reasons.push(words));
  expect(reasons).toEqual([]);
  await card.until('idle');
  expect(reasons).toEqual(['hello']);
  react.unmount(trash);
  card.leave();
});

it('says a transcription failed away from its box, where the person is, and Retry reads the kept clip again', async () => {
  phone.broken = true;
  const card = mount('reply');
  const button = floating();
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  button.now?.stop();
  await card.until('idle');
  const failed = 'Couldn’t read your reply to “Run the migration?”. Could not reach the host to transcribe the recording.';
  expect(phone.toasts).toEqual([expect.objectContaining({ message: failed, tone: 'danger', action: expect.objectContaining({ label: 'Retry' }) })]);
  phone.broken = false;
  toastSaying(failed)?.action?.onPress();
  await vi.waitFor(() => expect(draftOf(reply().card).text).toBe('hello'));
  expect(phone.said.at(-1)).toBe('Added to your reply on “Run the migration?”. Not sent.');
  button.gone();
  card.leave();
});

it('leaves a failure in view of its box to the box, with no toast', async () => {
  phone.broken = true;
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  card.now.box?.finish();
  await card.until('idle');
  expect(card.now.box?.error).toBe('Could not reach the host to transcribe the recording.');
  expect(phone.toasts).toEqual([]);
  card.leave();
});

it('offers Undo for a discarded recording, which puts its words back in the reply', async () => {
  const card = mount('reply');
  setBoxText(reply().card, 'reply', 'older');
  card.now.box?.toggle();
  await card.until('listening');
  card.now.box?.cancel();
  await card.until('idle');
  expect(draftOf(reply().card).text).toBe('older');
  toastSaying('Recording discarded.')?.action?.onPress();
  await vi.waitFor(() => expect(draftOf(reply().card).text).toBe('older hello'));
  card.leave();
});

it('holds an answer that waited for words that could not be read, and sends it only once Retry reads them', async () => {
  phone.broken = true;
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  const sent: [string, string][] = [];
  const row = react.create();
  react.render(row, () => useWordsFirst())(reply().card, (words, box) => void sent.push([words, box]));
  await card.until('idle');
  expect(sent).toEqual([]);
  const failed = 'Couldn’t read your reply to “Run the migration?”. Could not reach the host to transcribe the recording. Nothing was sent: Retry reads it again, then sends.';
  expect(phone.toasts).toEqual([expect.objectContaining({ message: failed, tone: 'danger', keep: true, action: expect.objectContaining({ label: 'Retry' }) })]);
  phone.broken = false;
  toastSaying(failed)?.action?.onPress();
  await vi.waitFor(() => expect(sent).toEqual([['hello', 'reply']]));
  expect(draftOf(reply().card).text).toBe('hello');
  react.unmount(row);
  card.leave();
});

it('drops a close that waited for the words once it is withdrawn, as Cancel does', async () => {
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  const closed: string[] = [];
  const form = react.create();
  const withdraw = react.render(form, () => useWordsFirst())(reply().card, words => void closed.push(words));
  withdraw();
  await card.until('idle');
  expect(closed).toEqual([]);
  // The words still land in the reply they were dictated into.
  expect(draftOf(reply().card).text).toBe('hello');
  react.unmount(form);
  card.leave();
});

it('never sends a close taken back after its words failed, even once Retry reads them', async () => {
  phone.broken = true;
  const card = mount('reply');
  card.now.box?.toggle();
  await card.until('listening');
  card.hide();
  const closed: string[] = [];
  const form = react.create();
  const withdraw = react.render(form, () => useWordsFirst())(reply().card, words => void closed.push(words));
  await card.until('idle');
  // Cancel after the failure, while its toast still offers Retry.
  withdraw();
  phone.broken = false;
  phone.toasts.find(toast => toast.action?.label === 'Retry')?.action?.onPress();
  // Retry still brings the words back into the reply; the close stays taken back.
  await vi.waitFor(() => expect(draftOf(reply().card).text).toBe('hello'));
  expect(closed).toEqual([]);
  react.unmount(form);
  card.leave();
});
