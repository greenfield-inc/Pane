// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileEditorHeader } from '../panels/editor/FileEditorHeader';
import { useBrowserDownload } from './DownloadButton';

let root: Root;
const invoke = vi.fn();
const save = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { invoke });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(file => { save(file); return 'blob:test'; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function BrowserTab({ url }: { url: string }) {
  const { name, save } = useBrowserDownload('tab', url);
  return name ? <button aria-label={`Download ${name}`} onClick={() => void save()} /> : null;
}

it('saves the displayed file with its decoded name and hides Download after web navigation', async () => {
  const url = 'file:///reports/May%20report.html?rev=2#results';
  invoke.mockResolvedValueOnce({ data: 'AP8B' });
  await act(async () => root.render(<BrowserTab url={url} />));
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Download May report.html"]')?.click());
  expect(invoke).toHaveBeenCalledWith('panels:read-browser-file', 'tab', url);
  const file: File = save.mock.calls[0][0];
  expect(file.name).toBe('May report.html');
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0, 255, 1]));
  for (const web of ['https://example.org', 'http://localhost:3000']) {
    await act(async () => root.render(<BrowserTab url={web} />));
    expect(document.querySelector('button')).toBeNull();
  }
});

it.each([true, false])('reads the saved file on each attempt in the editor or preview (save state %s)', async showSaveState => {
  await act(async () => root.render(<FileEditorHeader sessionId="host-pane" filePath="docs/plan.md" gitStatus="clean" hasUnsavedChanges={false} showSaveState={showSaveState} />));
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Download plan.md"]');
  invoke.mockRejectedValueOnce(new Error('ENOENT')).mockResolvedValueOnce({ tooLarge: true }).mockResolvedValueOnce({ data: '' });
  await act(async () => button?.click());
  expect(invoke).toHaveBeenCalledWith('file:download', { sessionId: 'host-pane', filePath: 'docs/plan.md' });
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Could not download plan.md');
  await act(async () => button?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain('8 MiB');
  expect(save).not.toHaveBeenCalled();
  await act(async () => button?.click());
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'plan.md', size: 0 }));
});
