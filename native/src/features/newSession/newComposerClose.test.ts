import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw, miniReact as react } from '@/testing/miniReact';

import type { NewComposerProps } from './NewComposer';

const voice = vi.hoisted(() => ({ phase: 'listening', error: null as string | null, preview: '', startedAt: 0, audio: null, finish: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ chat: {}, colors: {}, uiScale: 1 }), scaleType: <T>(style: T) => style }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1, showActionMenu: () => undefined }));
vi.mock('../composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('../composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('../controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('../receive/ContentReceiver', () => ({ ContentReceiver: 'ContentReceiver' }));
vi.mock('../receive/received', () => ({ ANY_FILE: [] }));
vi.mock('../voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('../voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('../voice/DictationSheets', () => ({ DictationSheets: 'DictationSheets', useDictationSheets: () => ({}) }));
vi.mock('../voice/VoiceAudio', () => ({ VoiceAudio: 'VoiceAudio' }));
vi.mock('../voice/VoiceMessage', () => ({ VoiceMessage: 'VoiceMessage' }));
vi.mock('../voice/useVoiceDictation', () => ({ useVoiceDictation: () => voice }));

const { NewComposer } = await import('./NewComposer');

const quiet: NewComposerProps = {
  text: '', onText: () => undefined, onDictated: () => undefined, onDictating: () => undefined, finishing: false, onFinished: () => undefined, images: [], onRemoveImage: () => undefined, files: [], onRemoveFile: () => undefined, readingImages: false,
  onAttach: () => undefined, onReceive: () => undefined, pinned: false, onPinned: () => undefined, busy: false, blocked: false, onSubmit: () => undefined,
};

it('draws a pasted image from its bytes, as its copy is deleted once read, and takes out the file pressed', () => {
  Object.assign(voice, { phase: 'idle', error: null });
  const onRemoveFile = vi.fn();
  const file = { uri: 'file:///picker/spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 1, md5: '', isImage: false, read: async () => '' };
  const shown = draw(createElement(NewComposer, {
    ...quiet, onRemoveFile, files: [{ key: 'one', file }, { key: 'two', file }],
    images: [{ key: 'a', uri: 'file:///cache/pane-received/1/shot.png', mimeType: 'image/png', data: 'AAAA' }],
  }));
  expect(shown.filter(({ type }) => type === 'Image').map(({ props }) => props.source)).toEqual([{ uri: 'data:image/png;base64,AAAA' }]);
  // SAFETY: the remove button's own press.
  (shown.filter(({ props }) => props.testID === 'new-file-remove')[1].props.onPress as () => void)();
  expect(onRemoveFile.mock.calls).toEqual([['two']]);
});

it.each([{ error: null, message: false }, { error: 'The voice connection dropped. Kept what was heard.', message: true }])('ends the recording once when New closes, and says when its words are in ($error)', ({ error, message }) => {
  Object.assign(voice, { phase: 'listening', error: null });
  voice.finish.mockClear();
  const onFinished = vi.fn();
  const box = react.create();
  const show = (finishing: boolean) => react.render(box, () => NewComposer({ ...quiet, finishing, onFinished }));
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
