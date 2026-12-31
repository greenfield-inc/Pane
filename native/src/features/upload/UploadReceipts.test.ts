import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw, textOf } from '@/testing/miniReact';

import type { UploadReceipt } from './useUploads';

vi.mock('react-native', () => ({ Image: 'Image', Pressable: 'Pressable', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, radius: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text' }));

const { UploadReceipts } = await import('./UploadReceipts');

const receipt = { id: '1', name: 'spec.pdf', isImage: false, totalBytes: 2048, receivedBytes: 0, secondsLeft: null, paused: false, error: null } as UploadReceipt;
const said = (state: UploadReceipt['state'], done?: string) => draw(createElement(UploadReceipts, { receipts: [{ ...receipt, state }], done, onCancel: () => undefined, onRetry: () => undefined }))
  .filter(element => element.type === 'Text').map(element => textOf(element));

it('says a waiting file\'s size, and where a copied one\'s path went', () => {
  expect(said('queued')).toContain('waiting · 2 KB');
  expect(said('done')).toEqual(expect.arrayContaining(['spec.pdf · 2 KB on Mac mini', 'Path inserted at the cursor']));
  expect(said('done', 'Path added to draft')).toContain('Path added to draft');
});
