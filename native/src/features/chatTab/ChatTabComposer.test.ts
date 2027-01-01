import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ steps: [] as string[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Keyboard: { dismiss: () => phone.steps.push('keyboard down') }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'RNText', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@assistant-ui/react-native', () => ({
  AttachmentPrimitive: {}, useAui: () => ({}),
  ComposerPrimitive: { Root: 'Composer', Input: 'Input', Attachments: 'Attachments', AddAttachment: 'AddAttachment' },
  // A box with words in it, nothing attached.
  useAuiState: (read: (state: unknown) => unknown) => read({ composer: { isEmpty: false, text: 'Ship it', attachments: [] } }),
}));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: 'RowTouch' }));
vi.mock('@/theme', () => ({ scaleType: <T>(style: T) => style, useTheme: () => ({ uiScale: 1, chat: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('../composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('../composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('../voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('../voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('../voice/dictationRules', () => ({ showsChatMic: () => true }));
vi.mock('./chatThread', () => ({ attachmentPreview: () => null, attachedFile: () => undefined }));

const { ChatTabComposer } = await import('./ChatTabComposer');

it('sends and puts the keyboard away in the same tap', () => {
  const props = {
    box: { current: null }, agent: 'Claude', disabled: false, pending: false, working: false, canStop: false, riskyMode: null, canConfigure: false,
    marks: [], onDraft: () => undefined, onCaret: () => undefined, onAttach: () => undefined, onRemoveAttachment: () => undefined, onSettings: () => undefined, onStop: () => undefined,
    onSubmit: () => phone.steps.push('sent'), voice: { phase: 'idle', preview: '' }, onSetupVoice: () => undefined, onVoiceOptions: () => undefined,
  };
  // SAFETY: the test gives the props the composer reads; the rest are left out.
  const send = draw(createElement(ChatTabComposer, props as never)).find(element => element.props.testID === 'chat-send');
  (send?.props.onPress as () => void)();
  expect(phone.steps).toEqual(['sent', 'keyboard down']);
});
