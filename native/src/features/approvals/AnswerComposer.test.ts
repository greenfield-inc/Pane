import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw } from '@/testing/miniReact';

const draft = vi.hoisted(() => ({ text: '' }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks, useEffectEvent: <T>(run: T) => run }));
vi.mock('react-native', () => ({ Keyboard: { addListener: () => ({ remove: () => undefined }) }, Pressable: 'Pressable', TextInput: 'TextInput', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('react-native-reanimated', () => ({ default: { View: 'Animated.View' }, FadeIn: { duration: () => ({}) }, FadeOutDown: { duration: () => ({}) } }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1' } }) }));
vi.mock('@/features/composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/demo/explainDemoLimit', () => ({ explainDemoLimit: () => undefined }));
vi.mock('@/features/duo/duoLayout', () => ({ DUO_MOTION: { duration: 0 } }));
vi.mock('@/features/duo/duoStore', () => ({ useDuo: () => 'off' }));
vi.mock('@/features/notify/replyDrafts', () => ({ setBoxText: () => undefined, useApprovalReply: () => ({ card: 'c', draft: { text: draft.text } }) }));
vi.mock('@/features/upload/AttachSheet', () => ({ AttachSheet: 'AttachSheet' }));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: 'UploadReceipts' }));
vi.mock('@/features/voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('@/features/voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('@/features/voice/DictationSheets', () => ({ DictationSheets: 'DictationSheets', VoiceSavedNotice: 'VoiceSavedNotice', useDictationSheets: () => ({}) }));
vi.mock('@/features/voice/VoiceMessage', () => ({ VoiceMessage: 'VoiceMessage' }));
vi.mock('@/theme', () => ({ scaleType: <T>(style: T) => style, useTheme: () => ({ uiScale: 1, chat: {}, colors: {} }), withAlpha: () => 'tint' }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('./FloatingRecording', () => ({ COMPOSER_MOTION_MS: 0, KNOB_TARGET: 44 }));
vi.mock('./ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: [], copying: [] }) }));
const sent = vi.hoisted(() => ({ comments: 0, closed: 0 }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: () => ({ comment: () => { sent.comments += 1; } }) }));
vi.mock('./ReplyVoice', () => ({ useRecordingAnchor: () => () => undefined, useRecordingDock: () => undefined, useReplyVoice: () => ({ phase: 'idle' }) }));

const { AnswerComposer } = await import('./AnswerComposer');

const item: NotifyItem = { id: 'q1', ui: 'options', title: 'A builder is stuck', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Stop it' }] };
const inputStyle = (text: string) => {
  draft.text = text;
  const input = draw(createElement(AnswerComposer, { item, target: { itemId: 'q1', at: 0, box: 'reply' }, onDone: () => undefined }))
    .find(element => element.props.testID === 'answer-input');
  // SAFETY: the input's style is a list of plain style objects.
  return Object.assign({}, ...(input?.props.style as object[])) as { minHeight?: number; height?: number };
};

// One 22-point line and its 2-point padding above and below: the chat box's height, so a short answer
// sits right above its buttons with no empty line under it.
it('is one line tall while the answer fits on one line, and grows as it wraps', () => {
  expect(inputStyle('Can you just fix it?')).toMatchObject({ minHeight: 26 });
  expect(inputStyle('Can you just fix it?').height).toBeUndefined();
});

it('is one line tall again once its words are cleared', () => {
  expect(inputStyle('')).toMatchObject({ minHeight: 26, height: 26 });
});

it('sends a comment from the box and closes it, where the computer takes comments', () => {
  draft.text = 'Why not the grid?';
  const box = (shown: NotifyItem) => draw(createElement(AnswerComposer, { item: shown, target: { itemId: 'q1', at: 0, box: 'reply' }, onDone: () => { sent.closed += 1; } }));
  const button = (shown: NotifyItem, testID: string) => box(shown).find(element => element.props.testID === testID);
  expect(button(item, 'answer-comment')).toBeUndefined();
  expect(button(item, 'answer-use')).toBeDefined();
  const talks: NotifyItem = { ...item, takesComments: true };
  expect(button(talks, 'answer-use')).toBeUndefined();
  // SAFETY: a button's onPress takes nothing here.
  (button(talks, 'answer-comment')?.props.onPress as () => void)();
  expect(sent).toEqual({ comments: 1, closed: 1 });
});
