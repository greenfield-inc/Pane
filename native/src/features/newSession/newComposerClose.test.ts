import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw, miniReact as react, textOf } from '@/testing/miniReact';

import type { PickedFile } from '../upload/pickFiles';
import type { NewComposerProps } from './NewComposer';

interface Menu { actions: readonly { label: string; onPress: () => void }[] }
const menus = vi.hoisted(() => [] as Menu[]);
const voice = vi.hoisted(() => ({ phase: 'listening', error: null as string | null, preview: '', startedAt: 0, audio: null, finish: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ chat: {}, colors: {}, uiScale: 1 }), scaleType: <T>(style: T) => style }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1, showActionMenu: (menu: Menu) => { menus.push(menu); } }));
vi.mock('../composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('../composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
vi.mock('../controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('../receive/ContentReceiver', () => ({ ContentReceiver: 'ContentReceiver' }));
vi.mock('../receive/received', () => ({ ANY_FILE: ['*/*'], IMAGES_ONLY: ['image/*'] }));
vi.mock('../voice/DictationKeys', () => ({ DictationKeys: 'DictationKeys' }));
vi.mock('../voice/DictationMic', () => ({ DictationMic: 'DictationMic', RecordingTime: 'RecordingTime' }));
vi.mock('../voice/DictationSheets', () => ({ DictationSheets: 'DictationSheets', useDictationSheets: () => ({}) }));
vi.mock('../voice/VoiceAudio', () => ({ VoiceAudio: 'VoiceAudio' }));
vi.mock('../voice/VoiceMessage', () => ({ VoiceMessage: 'VoiceMessage' }));
vi.mock('../voice/useVoiceDictation', () => ({ useVoiceDictation: () => voice }));

const { NewComposer } = await import('./NewComposer');

const quiet: NewComposerProps = {
  text: '', onText: () => undefined, onDictated: () => undefined, onDictating: () => undefined, finishing: false, onFinished: () => undefined, images: [], onRemoveImage: () => undefined, files: [], onRemoveFile: () => undefined,
  readingImages: false, takesFiles: true, onAttach: () => undefined, onReceive: () => undefined, pinned: false, onPinned: () => undefined, busy: false, blocked: false, onSubmit: () => undefined,
};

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

const compose = (change: Partial<NewComposerProps>) => {
  Object.assign(voice, { phase: 'idle', error: null });
  return draw(createElement(NewComposer, { ...quiet, ...change }));
};
const press = (change: Partial<NewComposerProps>, testID: string) => (compose(change).find(element => element.props.testID === testID)?.props.onPress as () => void)();

it.each([
  { takesFiles: true, labels: ['Photos', 'Camera', 'Files', 'Pin on start'], sources: ['photos', 'camera', 'files'], accepts: ['*/*'] },
  { takesFiles: false, labels: ['Attach images', 'Pin on start'], sources: ['photos'], accepts: ['image/*'] },
])('offers $labels from +, and takes $accepts dropped or pasted', ({ takesFiles, labels, sources, accepts }) => {
  menus.length = 0;
  const onAttach = vi.fn();
  press({ takesFiles, onAttach }, 'new-plus');
  expect(menus[0].actions.map(action => action.label)).toEqual(labels);
  for (const action of menus[0].actions.slice(0, -1)) action.onPress();
  expect(onAttach.mock.calls).toEqual(sources.map(source => [source]));
  expect(compose({ takesFiles }).find(element => element.type === 'ContentReceiver')?.props.accepts).toEqual(accepts);
});

it('shows each file beside the images, and takes out the one whose X is pressed', () => {
  const pdf: PickedFile = { uri: 'file:///spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 2048, md5: '', isImage: false, read: async () => '' };
  const onRemoveFile = vi.fn();
  const change = { files: [pdf], images: [{ key: 'a', uri: 'file:///a.png', mimeType: 'image/png', data: '' }], onRemoveFile };
  expect(compose(change).filter(element => element.props.testID === 'file-chip').map(textOf)).toEqual(['spec.pdf2 KB']);
  expect(compose(change).flatMap(element => element.props.accessibilityLabel ?? [])).toContain('Attached image 1');
  press(change, 'file-chip-remove');
  expect(onRemoveFile).toHaveBeenCalledExactlyOnceWith(pdf);
});
