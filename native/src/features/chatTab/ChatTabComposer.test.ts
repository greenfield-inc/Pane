import { createElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { draw, textOf } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({
  steps: [] as string[],
  attachments: [] as { id: string; type: string; name: string; content: object[] }[],
  /** The attachment whose chip is being drawn. */
  drawing: undefined as object | undefined,
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Keyboard: { dismiss: () => phone.steps.push('keyboard down') }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'RNText', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@assistant-ui/react-native', () => ({
  AttachmentPrimitive: { Root: 'Attachment' },
  useAui: () => {
    const { drawing } = phone;
    return { attachment: { remove: async () => { phone.attachments = phone.attachments.filter(attachment => attachment !== drawing); } } };
  },
  ComposerPrimitive: {
    Root: 'Composer', Input: 'Input', AddAttachment: 'AddAttachment',
    Attachments: ({ children }: { children: () => ReactNode }) => phone.attachments.flatMap(attachment => { phone.drawing = attachment; return draw(children()); }),
  },
  // A box with words in it.
  useAuiState: (read: (state: unknown) => unknown) => read({ composer: { isEmpty: false, text: 'Ship it', attachments: phone.attachments }, attachment: phone.drawing }),
}));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: 'RowTouch' }));
vi.mock('@/theme', () => ({ scaleType: <T>(style: T) => style, useTheme: () => ({ uiScale: 1, chat: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('../composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('../composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('../voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('../voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('../voice/dictationRules', () => ({ showsChatMic: () => true }));

const { ChatTabComposer } = await import('./ChatTabComposer');
const { chatFileAttachment, chatImageAttachment } = await import('./chatThread');

const removed = vi.fn();
const show = (change = {}) => {
  const props = {
    box: { current: null }, agent: 'Claude', disabled: false, pending: false, working: false, canStop: false, canAttach: false, riskyMode: null, canConfigure: false,
    marks: [], onDraft: () => undefined, onCaret: () => undefined, onAttach: () => undefined, onRemoveAttachment: removed, onSettings: () => undefined, onStop: () => undefined,
    onSubmit: () => phone.steps.push('sent'), voice: { phase: 'idle', preview: '' }, onSetupVoice: () => undefined, onVoiceOptions: () => undefined, ...change,
  };
  // SAFETY: the test gives the props the composer reads; the rest are left out.
  return draw(createElement(ChatTabComposer, props as never));
};
beforeEach(() => { phone.attachments = []; phone.drawing = undefined; });

it('sends and puts the keyboard away in the same tap', () => {
  const send = show().find(element => element.props.testID === 'chat-send');
  (send?.props.onPress as () => void)();
  expect(phone.steps).toEqual(['sent', 'keyboard down']);
});

it('shows a file by its name and size beside the image thumbnails, and takes out the one whose X is pressed', () => {
  const labels = () => show().flatMap(element => element.props.accessibilityLabel ?? []);
  phone.attachments = [
    { ...chatFileAttachment({ name: 'spec.pdf', mimeType: 'application/pdf', size: 2048, path: '/files/spec.pdf' }), id: 'pdf', type: 'file' },
    { ...chatImageAttachment({ key: 'png', uri: 'file:///shot.png', mimeType: 'image/png', data: 'AAAA' }), id: 'png', type: 'image' },
  ];
  // The first picture is image 1, whatever files stand before it.
  expect(labels()).toEqual(expect.arrayContaining(['Attached file spec.pdf', 'Remove spec.pdf', 'Attached image 1', 'Remove image 1']));
  const chip = show().find(element => element.props.testID === 'file-chip');
  expect(textOf(chip)).toBe('spec.pdf2 KB');

  (show().find(element => element.props.testID === 'file-chip-remove')?.props.onPress as () => void)();
  expect(removed).toHaveBeenCalledExactlyOnceWith('pdf');
  expect(phone.attachments.map(({ id }) => id)).toEqual(['png']);
  expect(labels()).not.toContain('Attached file spec.pdf');
});

it('says what + takes, and hides it where nothing can be attached', () => {
  const plus = (change: object) => show(change).find(element => element.props.testID === 'chat-attach')?.props.accessibilityLabel;
  expect(plus({ canAttach: true, takesFiles: true })).toBe('Attach photos or files');
  expect(plus({ canAttach: true })).toBe('Attach image');
  expect(plus({ canAttach: false })).toBeUndefined();
});
