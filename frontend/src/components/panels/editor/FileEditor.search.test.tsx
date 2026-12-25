// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeadlessFileTree } from './FileEditor';

interface SearchRequest {
  sessionId: string;
  pattern: string;
  limit: number;
  fuzzy: boolean;
}

interface PendingSearch {
  request: SearchRequest;
  resolve: (result: { success: boolean; files: Array<{ path: string; isDirectory: boolean }> }) => void;
}

let root: Root;
let container: HTMLDivElement;
let pending: PendingSearch[];
const selected = vi.fn();

function searchInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Search files..."]');
  if (!input) throw new Error('No file search box');
  return input;
}

function typeSearch(text: string) {
  const input = searchInput();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
}

function resolveSearch(index: number, paths: string[]) {
  const entry = pending[index];
  if (!entry) throw new Error(`No pending search ${index}`);
  act(() => {
    entry.resolve({
      success: true,
      files: paths.map(path => ({ path, isDirectory: false })),
    });
  });
}

function parentLabel(path: string): HTMLElement {
  const label = document.querySelector<HTMLElement>(`[title="${path}"]`);
  if (!label) throw new Error(`No result for ${path}`);
  return label;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  pending = [];
  selected.mockClear();
  const invoke = vi.fn((channel: string, request: SearchRequest) => {
    if (channel === 'file:list') return Promise.resolve({ success: true, files: [] });
    if (channel === 'file:search') {
      return new Promise(resolve => { pending.push({ request, resolve }); });
    }
    return Promise.reject(new Error(`Unexpected IPC: ${channel}`));
  });
  vi.stubGlobal('electronAPI', { invoke });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    root.render(
      <HeadlessFileTree
        sessionId="session-1"
        selectedPath={null}
        initialShowSearch
        onFileSelect={selected}
        onHtmlPreview={vi.fn()}
        onHtmlOpenAsFile={vi.fn()}
      />,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Files tab search box', () => {
  it('searches nested paths with fuzzy matching and shows each file with its parent folder', async () => {
    typeSearch('api appsettings');
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });

    expect(pending).toHaveLength(1);
    expect(pending[0].request).toMatchObject({
      sessionId: 'session-1',
      pattern: 'api appsettings',
      fuzzy: true,
    });

    resolveSearch(0, ['ProjectA.API/appsettings.json', 'ProjectB.Core/appsettings.json']);
    await act(async () => {});

    expect(parentLabel('ProjectA.API/appsettings.json').textContent).toBe('ProjectA.API');
    expect(parentLabel('ProjectA.API/appsettings.json').parentElement?.textContent).toContain('appsettings.json');
    expect(parentLabel('ProjectB.Core/appsettings.json').textContent).toBe('ProjectB.Core');

    act(() => { parentLabel('ProjectB.Core/appsettings.json').closest('button')!.click(); });
    expect(selected).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'appsettings.json', path: 'ProjectB.Core/appsettings.json', isDirectory: false }),
      expect.anything(),
    );
  });

  it('ignores a slower response to an older query', async () => {
    typeSearch('api');
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(pending).toHaveLength(1);

    typeSearch('api appsettings');
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(pending).toHaveLength(2);
    expect(pending[1].request.pattern).toBe('api appsettings');

    resolveSearch(1, ['ProjectA.API/appsettings.json']);
    await act(async () => {});
    expect(parentLabel('ProjectA.API/appsettings.json')).toBeTruthy();

    resolveSearch(0, ['ProjectA.Web/application.ts']);
    await act(async () => {});
    expect(parentLabel('ProjectA.API/appsettings.json')).toBeTruthy();
    expect(document.querySelector('[title="ProjectA.Web/application.ts"]')).toBeNull();

    typeSearch('   ');
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(pending).toHaveLength(2);
    expect(document.body.textContent).not.toContain('No matching files');
  });
});