import { expect, it, vi } from 'vitest';

import { miniReact as react } from '@/testing/miniReact';

import type { NewComposerProps } from './NewComposer';

const voice = vi.hoisted(() => ({ phase: 'listening', error: null as string | null, preview: '', startedAt: 0, audio: null, finish: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }));

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ chat: {}, colors: {}, uiScale: 1 }), scaleType: <T>(style: T) => style }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1, showActionMenu: () => undefined }));
vi.mock('../composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('../composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('../controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('../receive/ContentReceiver', () => ({ ContentReceiver: 'ContentReceiver' }));
vi.mock('../receive/received', () => ({ ANY_FILE: [] }));
vi.mock('../upload/FileChip', () => ({ FileChip: 'FileChip' }));
vi.mock('../voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('../voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('../voice/DictationSheets', () => ({ DictationSheets: 'DictationSheets', useDictationSheets: () => ({}) }));
vi.mock('../voice/VoiceAudio', () => ({ VoiceAudio: 'VoiceAudio' }));
vi.mock('../voice/VoiceMessage', () => ({ VoiceMessage: 'VoiceMessage' }));
vi.mock('../voice/useVoiceDictation', () => ({ useVoiceDictation: () => voice }));

const { NewComposer } = await import('./NewComposer');

it.each([{ error: null, message: false }, { error: 'The voice connection dropped. Kept what was heard.', message: true }])('ends the recording once when New closes, and says when its words are in ($error)', ({ error, message }) => {
  Object.assign(voice, { phase: 'listening', error: null });
  voice.finish.mockClear();
  const onFinished = vi.fn();
  const box = react.create();
  const show = (finishing: boolean) => react.render(box, () => NewComposer({
    text: '', onText: () => undefined, onDictated: () => undefined, onDictating: () => undefined, finishing, onFinished, images: [], onRemoveImage: () => undefined, files: [], onRemoveFile: () => undefined, readingImages: false,
    onAttach: () => undefined, onReceive: () => undefined, pinned: false, onPinned: () => undefined, busy: false, blocked: false, onSubmit: () => undefined,
  } satisfies NewComposerProps));
  show(false);
  expect(voice.finish).not.toHaveBeenCalled();
  show(true);
  voice.phase = 'transcribing';
  show(true);
  expect(voice.finish).toHaveBeenCalledTimes(1);
  expect(onFinished).not.toHaveBeenCalled();
  Object.assign(voice, { phase: 'idle', error });
  show(true);
  expect(onFinished.mock.calls).toEqual([[message]]);
});
