// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DiffTabView } from './DiffTabView';
import { ThemeProvider } from '../../../contexts/ThemeContext';

const getFileDiff = vi.fn();
let root: Root;
const result = (patch: string) => ({ success: true, data: { file: { path: 'file', kind: 'modified' }, patch, status: 'changed' } });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    sessions: { getFileDiff },
    events: { onNativeAppearanceUpdated: () => () => {} },
    setBackgroundColor: async () => {},
    setTitleBarOverlay: async () => {},
  });
  root = createRoot(document.createElement('div'));
  getFileDiff.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('keeps six 4 MiB patches, evicts the oldest, and skips oversized UTF-8 patches', async () => {
  const open = (hash: string) => act(async () => root.render(
    <ThemeProvider><DiffTabView sessionId="s" filePath="file" diffRef={{ kind: 'scope', scope: { kind: 'commit', hash } }} /></ThemeProvider>
  ));
  const patch = 'é'.repeat(2 * 1024 * 1024);
  getFileDiff.mockResolvedValue(result(patch));
  for (const hash of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await open(hash);
  await open('b');
  expect(getFileDiff).toHaveBeenCalledTimes(7);
  await open('a');
  expect(getFileDiff).toHaveBeenCalledTimes(8);
  getFileDiff.mockResolvedValue(result(patch + 'x'));
  await open('large');
  await open('g');
  await open('large');
  expect(getFileDiff).toHaveBeenCalledTimes(10);
});

it('coalesces watcher bursts into one follow-up read and drops queued work on unmount', async () => {
  let finish!: () => void;
  getFileDiff.mockImplementation(() => new Promise(resolve => { finish = () => resolve(result('')); }));
  await act(async () => root.render(
    <ThemeProvider><DiffTabView sessionId="s" filePath="file" diffRef={{ kind: 'scope', scope: { kind: 'working-tree' } }} /></ThemeProvider>
  ));
  const tick = () => act(() => {
    window.dispatchEvent(new CustomEvent('git-status-updated', { detail: { sessionId: 's' } }));
  });
  tick();
  tick();
  expect(getFileDiff).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(getFileDiff).toHaveBeenCalledTimes(2);
  tick();
  await act(async () => root.render(null));
  await act(async () => finish());
  expect(getFileDiff).toHaveBeenCalledTimes(2);
});
