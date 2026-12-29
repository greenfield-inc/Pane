import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, miniReact, textOf } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ undoing: false, live: true, copying: [] as string[], target: null as unknown, opened: [] as unknown[], sent: [] as unknown[], said: [] as string[], wanted: null as unknown, offers: [] as unknown[], answers: {} as Record<string, unknown>, links: null as unknown }));

vi.mock('./CommentFiles', () => ({ CommentFiles: () => null }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: (message: string) => void phone.said.push(message) }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }));
vi.mock('@/daemon', () => ({ useReadOnlyHost: () => false, useInvokeQuery: (channel: string) => ({ data: phone.answers[channel] }), useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', withAlpha: (color: string) => color, useTheme: () => ({ radius: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/ui/toast', () => ({ showToast: () => undefined }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/notify/AgentPromptActions', () => ({ AgentPromptActions: 'AgentPromptActions' }));
vi.mock('@/features/notify/QuestionForm', () => ({ ReplyStatusLines: 'ReplyStatusLines' }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: 'UploadReceipts' }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});
vi.mock('./commentsGoing', () => ({ useCommentGoing: () => undefined }));
vi.mock('./OptionPicture', () => ({ OptionPicture: 'OptionPicture' }));
// The words as the library gets them; how it draws them is LinkMenu.test.ts's.
vi.mock('react-native-marked', () => ({ useMarkdown: (text: string) => [createElement('Markdown', { key: 'words' }, text)] }));
vi.mock('@/features/links/LinkMenu', () => ({ useLinkRenderer: (_code: unknown, options: unknown) => { phone.links = options; } }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Path: 'Path' }));
vi.mock('@/features/home/HomeNotes', () => ({ useClock: () => Date.now() }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/newSession/ProfileAvatar', () => ({ LOGO_PATHS: {}, ProfileAvatar: 'ProfileAvatar' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('./Answering', () => ({ useAnsweringState: () => ({ live: phone.live, target: phone.target, setTarget: () => undefined, wanted: phone.wanted, bringIntoView: (itemId: string, at: number) => { phone.wanted = { itemId, at }; } }) }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: [], copying: phone.copying }) }));
vi.mock('./ReplyVoice', () => ({ useFooterBar: () => undefined, usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, ''), useWordsFirst: () => (_card: string, then: (words: string) => void) => then(''), useCardVoice: () => ({ phase: 'idle', finishAndSend: () => false }) }));
vi.mock('./CloseWithMessage', () => ({ CloseWithMessage: () => null, TrashButton: () => null, useClosing: () => false, showTrashMenu: () => undefined }));
vi.mock('./SessionApprovalsPill', () => ({ openSessionApproval: (...opened: unknown[]) => void phone.opened.push(opened) }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: (_item: NotifyItem, reply: { read: () => { answer: unknown } }) => ({ sending: phone.undoing, busy: phone.undoing, undoing: phone.undoing, send: () => void phone.sent.push(reply.read().answer), sendPicks: (picks: string[]) => void phone.sent.push({ picks }), undo: () => undefined }) }));

const { AnswerCard } = await import('./AnswerCard');
const { LongWords } = await import('./ApprovalConversation');
const { SessionWaitingLine } = await import('./SessionWaitingLine');
const { TapGuard } = await import('./tapGuard');
const { setBoxText } = await import('@/features/notify/replyDrafts');

let count = 0;
let item: NotifyItem;
const card = (inChat = false) => draw(createElement(AnswerCard, { item, sessionId: 's1', inChat }));
const find = (testID: string, inChat = false) => card(inChat).find(element => element.props.testID === testID);
const press = (testID: string, inChat = false) => {
  const button = find(testID, inChat);
  if (!button || button.props.disabled) throw new Error(`${testID} can't be pressed`);
  // SAFETY: a button's onPress takes nothing here.
  (button.props.onPress as () => void)();
};
const words = (testID: string) => { const found = find(testID); return found && textOf(found); };

beforeEach(() => {
  Object.assign(phone, { live: true, copying: [], target: null, opened: [], sent: [], said: [], wanted: null });
  item = {
    id: `q-${++count}`, ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, context: 'QA passed on both Macs.',
    questions: [
      { title: 'Merge?', why: 'CI is green.', choices: [{ label: 'Merge', detail: 'Also deletes the old table', recommended: true }, { label: 'Wait' }] },
      { title: 'Announce it?', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
    ],
  };
});

it('shows an answered card with no Undo of its own: the toast has it (D-653)', () => {
  item = { ...item, state: 'sent', answerSummary: 'Merge' };
  expect(find(`answered-card-${item.id}`)).toBeDefined();
  expect(find(`answered-undo-${item.id}`)).toBeUndefined();
});

it('opens the full approval from the chat, where nothing is picked or typed', () => {
  expect(card(true).some(element => String(element.props.testID).startsWith('answer-option-'))).toBe(false);
  press(`answer-open-${item.id}`, true);
  expect(phone.opened).toEqual([['s1', { id: item.id, list: 'waiting' }]]);
  press(`answer-recommended-${item.id}`, true);
  expect(phone.sent).toEqual([{ picks: ['Merge', 'Yes'] }]);
});

it('shows on the Approvals tab what the asker explained, and nothing where they did not', () => {
  expect(words(`answer-context-${item.id}`)).toBe('QA passed on both Macs.');
  expect(words('answer-why-0')).toBe('CI is green.');
  expect(find('answer-why-1')).toBeUndefined();
  expect(words('answer-option-0-0')).toContain('Also deletes the old table');
});

it('shows all of the command an approval would run, however long', () => {
  const detail = `${'DELETE FROM sessions;\n'.repeat(40)}COMMIT;`;
  item = { ...item, ui: 'approve', questions: undefined, detail, detailLabel: 'Show the SQL' };
  expect(words(`answer-command-${item.id}`)).toBe(detail);
  expect(find(`answer-command-${item.id}`)?.props.numberOfLines).toBeUndefined();
});

it('says which question is left above its options while none is answered', () => {
  press(`answer-send-${item.id}`);
  expect(phone.said).toEqual(['Still to answer: Merge?']);
  const shown = card().map(element => element.props.testID);
  expect(words('answer-left-0')).toBe('Still to answer');
  expect(shown.indexOf('answer-left-0')).toBeLessThan(shown.indexOf('answer-option-0-0'));
  expect(phone.sent).toEqual([]);
});

it('sends some of the answers once one question is answered, then all of them', () => {
  press('answer-option-0-0');
  expect(find(`answer-send-${item.id}`)?.props.accessibilityLabel).toBe('Send, Sends 1 of 2 answers');
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Merge', ''] }]);
});

it('cannot send while a file is on its way', () => {
  press('answer-option-0-0');
  press('answer-option-1-1');
  phone.copying = ['layout.png'];
  expect(find(`answer-send-${item.id}`)?.props).toMatchObject({ disabled: true, accessibilityLabel: 'Send, Waiting for layout.png' });
});

it('offers no Send while the computer is away', () => {
  phone.live = false;
  expect(find(`answer-send-${item.id}`)).toBeUndefined();
  expect(words('answer-offline')).toBe('You can answer when Mac mini is back online.');
  expect(find(`answer-recommended-${item.id}`, true)?.props.disabled).toBe(true);
});

it('ignores a tap on an option or Send while the card has only just moved under the finger', () => {
  // SAFETY: miniReact's contexts hold their value.
  const guard = TapGuard as unknown as { value: () => number | null };
  const always = guard.value;
  const tap = (testID: string) => {
    const button = find(testID);
    // SAFETY: a button's handlers take nothing here.
    const { onPressIn, onPress } = button?.props as { onPressIn: () => void; onPress: () => void };
    onPressIn();
    onPress();
  };
  item = { ...item, ui: 'approve', questions: undefined };
  guard.value = () => null;
  try {
    tap('answer-option-0-0');
    press('answer-option-0-0');
    tap(`answer-send-${item.id}`);
    expect(phone.sent).toEqual([]);
  } finally {
    guard.value = always;
  }
  tap(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Approve'] }]);
});

it('keeps an open question’s reply when the question is reworded, and sends it (D-653)', () => {
  const asked = { id: item.id, source: item.source, createdAt: 1, state: 'waiting', ui: 'ask' } as const;
  item = { ...asked, title: 'Run it on staging?' };
  setBoxText(`approval/host-1/${item.id}`, 'reply', 'Yes, go ahead');
  item = { ...asked, title: 'Run it on production?', version: 2 };
  expect(find('answer-changed')).toBeUndefined();
  expect(words(`answer-reply-${item.id}`)).toBe('“Yes, go ahead”');
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: [], text: 'Yes, go ahead' }]);
});

it('has one reply row for the whole card, which goes with any picks (D-653)', () => {
  expect(card().filter(element => String(element.props.testID).startsWith('answer-own'))).toEqual([]);
  expect(words(`answer-reply-${item.id}`)).toBe('Reply, or ask about it');
  press('answer-option-0-0');
  setBoxText(`approval/host-1/${item.id}`, 'reply', 'Announce it Monday');
  expect(words(`answer-reply-${item.id}`)).toBe('“Announce it Monday”');
  press(`answer-send-${item.id}`);
  expect(phone.sent).toEqual([{ picks: ['Merge', ''], text: 'Announce it Monday' }]);
  item = { ...item, optionsOnly: true };
  expect(find(`answer-reply-${item.id}`)).toBeUndefined();
});

it('shows an update under the options: the person’s own words, the answer and what changed', () => {
  const { questions } = item;
  item = {
    ...item, version: 2, versions: [{ version: 1, title: item.title, context: item.context, questions: [{ ...questions![0], choices: [{ label: 'Merge' }] }, questions![1]], at: 1 }],
    revision: { asked: 'Can it wait?', replied: 'can this wait??', whatChanged: ['It can wait'], by: 'lead', at: 2 },
  };
  expect(words('approval-said')).toBe('can this wait??');
  expect(words('approval-answered')).toBe('It can wait');
  expect(find('approval-put-as')).toBeUndefined();
  expect(words('approval-see-changes')).toBe('Changed 2 options · See what changed');
  expect(find('approval-diff')).toBeUndefined();
  // An older Pane keeps only the asker's wording: it is never shown as the person's.
  item = { ...item, revision: { ...item.revision!, replied: undefined } };
  expect(find('approval-said')).toBeUndefined();
  expect(words('approval-put-as')).toBe('On your question, as the agent put it: Can it wait?');
});

it('shows an option’s picture beside it, asked for by its approval', () => {
  item = { ...item, questions: [{ title: 'Which look?', choices: [{ label: 'Bar', image: '/made-up/bar.png' }, { label: 'Column' }] }] };
  expect(card().filter(element => element.type === 'OptionPicture').map(element => element.props)).toMatchObject([{ path: '/made-up/bar.png', approval: item.id }]);
});

it('draws an agent’s words as Markdown, a paragraph a line, and the person’s as typed', () => {
  item = { ...item, talk: [{ id: 'a', text: 'One\n**two**', at: 1 }, { id: 'b', text: 'One\n**two**', at: 2, by: 'lead' }] };
  expect(words('approval-said')).toBe('One\n**two**');
  expect(words('approval-answered')).toBe('One\n\n**two**');
});

it('names an agent with a profile by it, with its computer’s picture, and an orchestrator that answers for it by its own', () => {
  const svg = '<svg><path d="M0 0"/></svg>';
  phone.answers = { 'chat-tab:profiles': { profiles: [{ ref: 'garden/lead', title: 'Head gardener' }] }, 'profiles:photos': { profiles: { 'garden/lead': `data:image/svg+xml;base64,${btoa(svg)}` } } };
  item = { ...item, takesComments: true, source: { ...item.source, profile: 'garden/lead' }, talkStatus: { kind: 'working' }, talk: [
    { id: 'a', text: 'Done', at: 1, by: 'lead' }, { id: 'b', text: 'Asked it', at: 2, by: 'the Garden orchestrator' }, { id: 'c', text: 'And now?', at: 3, state: 'delivered' },
  ] };
  const faces = card().filter(element => element.type === 'ProfileAvatar').map(element => element.props);
  expect(faces).toEqual([0, 1].map(() => ({ profileRef: 'garden/lead', title: 'Head gardener', picture: svg, size: 28 })));
  const said = card().filter(element => element.type === 'Text').map(element => textOf(element));
  expect(said).toContain('Garden lead  now');
  expect(said).toContain('The Garden orchestrator  now');
  expect(words('approval-talk-status')).toBe('Garden lead is working on it');
});

it('shows the talk on one line, with older comments folded and where the last one stands', () => {
  const said = Array.from({ length: 8 }, (_, at) => ({ id: `t${at}`, text: `Comment ${at}`, at, ...(at % 2 ? { by: 'lead' } : { state: 'delivered' as const, ended: 'answered' as const }) }));
  item = { ...item, takesComments: true, talk: [...said, { id: 'last', text: 'And on a small phone?', at: 9, state: 'delivered' }], talkStatus: { kind: 'working' } };
  const texts = (testID: string) => card().filter(element => element.props.testID === testID).map(element => textOf(element));
  expect(texts('approval-conversation-earlier')).toEqual(['Show 3 earlier comments']);
  expect(texts('approval-said')).toEqual(['Comment 4', 'Comment 6', 'And on a small phone?']);
  expect(texts('approval-answered')).toEqual(['Comment 3', 'Comment 5', 'Comment 7']);
  expect(phone.links).toEqual({ linked: true });
  expect(words('approval-talk-status')).toBe('Claude is working on it');
  expect(card().some(element => element.type === 'ProfileAvatar')).toBe(false);
  expect(card().some(element => element.type === 'WorkingRing')).toBe(true);
  expect(find(`answer-send-${item.id}`)?.props.accessibilityLabel).toMatch(/^Submit/);
});

it('folds the person’s long comments and an older long reply to six lines, and never the newest reply', () => {
  const long = Array.from({ length: 9 }, (_, at) => `- Line ${at + 1}`).join('\n');
  item = { ...item, talk: [{ id: 'a', text: long, at: 1, by: 'lead' }, { id: 'b', text: long, at: 2 }, { id: 'c', text: long, at: 3, by: 'lead' }, { id: 'd', text: long.split('\n').slice(1).join('\n'), at: 4 }] };
  const shown = (testID: string) => card().filter(element => element.props.testID === testID);
  expect(shown('approval-said').map(element => element.props.numberOfLines)).toEqual([6, undefined]);
  expect(shown('approval-answered').map(element => element.props.numberOfLines)).toEqual([6, undefined]);
  // All of the words are there, for a screen reader too; an older reply shows without its Markdown marks.
  expect(shown('approval-said').map(element => textOf(element))[0]).toBe(long);
  expect(textOf(shown('approval-answered')[0])).toBe(long.replaceAll('- ', '• '));
  expect(shown('approval-long-words').map(element => [textOf(element), element.props.accessibilityState])).toEqual([['Show all', { expanded: false }], ['Show all', { expanded: false }]]);
});

it('folds by the lines as drawn, and opens and folds again', () => {
  const box = miniReact.create();
  const shown = () => {
    let lines: number | undefined;
    const drawn = draw(miniReact.render(box, () => LongWords({ text: 'One long paragraph', children: count => { lines = count; return null; } })));
    const button = drawn.find(element => element.props.testID === 'approval-long-words');
    // SAFETY: the unseen text counts its lines, and the button's onPress takes nothing.
    return { lines, button, count: (total: number) => (drawn.find(element => element.props.onTextLayout)!.props.onTextLayout as (event: object) => void)({ nativeEvent: { lines: Array(total).fill({}) } }), press: () => (button!.props.onPress as () => void)() };
  };
  expect(shown()).toMatchObject({ lines: undefined, button: undefined });
  shown().count(8);
  expect(shown()).toMatchObject({ lines: undefined, button: undefined });
  shown().count(9);
  expect(shown().lines).toBe(6);
  shown().press();
  expect(shown().lines).toBeUndefined();
  expect(textOf(shown().button)).toBe('Show less');
  shown().press();
  expect(shown().lines).toBe(6);
});

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
const commented = (id: string, title: string, minutes: number, kind: 'working' | 'stopped' = 'working'): NotifyItem =>
  ({ ...item, id, title, takesComments: true, talk: [{ id: `${id}-t`, text: 'Why?', at: minutesAgo(minutes), state: 'delivered' }], talkStatus: { kind } });

it('shrinks to one row in the chat while its agent has a comment, and gets its buttons back when the agent stops', () => {
  item = commented('held', 'Ship it?', 1);
  expect(words(`answer-open-${item.id}`)).toBeUndefined();
  const heldRow = () => textOf(find('answer-held-held', true));
  expect(heldRow()).toBe('Ship it?Waiting on Claude · now');
  item = commented('held', 'Ship it?', 26);
  expect(heldRow()).toBe('Ship it?No answer yet, now');
  item = commented('held', 'Ship it?', 26, 'stopped');
  expect(find('answer-held-held', true)).toBeUndefined();
  expect(find('answer-open-held', true)).toBeDefined();
  expect(textOf(find('answer-back-held', true))).toBe('Claude stopped');
});

it('folds the approvals an agent has into one line over the message box, which opens the longest wait', () => {
  const opened: string[] = [];
  const line = (...approvals: NotifyItem[]) => draw(createElement(SessionWaitingLine, { approvals, onOpen: id => void opened.push(id) })).find(element => element.props.testID === 'session-waiting-line');
  expect(line(item)).toBeUndefined();
  const [four, nine] = [commented('b', 'Q-20: Which page?', 4), commented('a', 'Q-19: Ask for a phone number?', 9)];
  expect(textOf(line(item, four))).toBe('Waiting on Claude · Q-20 · nowOpen');
  const both = line(four, nine);
  expect(textOf(both)).toBe('Waiting on Claude · Q-19, Q-20 · nowOpen');
  // SAFETY: the line's onPress takes nothing here.
  (both?.props.onPress as () => void)();
  expect(opened).toEqual(['a']);
  expect(textOf(line(four, commented('c', 'Q-9: Zoom?', 26)))).toBe('No answer yet · Q-9 · now · 1 moreOpen');
  expect(textOf(line(commented('b', 'Q-20: Which page?', 4, 'stopped'), nine))).toBe('Claude stopped · Q-20Open');
});
