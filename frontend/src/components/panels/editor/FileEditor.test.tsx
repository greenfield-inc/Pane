// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HeadlessFileTree } from './FileEditor';

let root: Root;
let container: HTMLDivElement;
const select = vi.fn();
const search = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { invoke(channel: string, request: { pattern: string }) {
    if (channel === 'file:list') return Promise.resolve({ success: true, files: [] });
    if (channel === 'file:search') return search(request.pattern);
    throw new Error(channel);
  } });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  search.mockReset();
  select.mockClear();
});

const show = (sessionId: string) => act(async () => root.render(
  <HeadlessFileTree sessionId={sessionId} initialShowSearch selectedPath={null} onFileSelect={select}
    onHtmlOpenAsFile={() => {}} onHtmlPreview={() => {}} />,
));

const type = (input: HTMLInputElement, text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

const matches = (name: string) => ({ success: true, files: [{ name, path: name, isDirectory: false }] });

it('keeps rows visible but blocks Enter until the latest search answers, even with replies reversed', async () => {
  vi.useFakeTimers();
  let answer!: (value: ReturnType<typeof matches>) => void;
  search.mockResolvedValueOnce(matches('plan.md'))
    .mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }))
    .mockResolvedValueOnce(matches('panel.ts'));
  await show('alpha');
  const input = container.querySelector('input')!;
  type(input, 'p');
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(container.textContent).toContain('plan.md');

  type(input, 'pa');
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  type(input, 'pan');
  type(input, 'pane');
  await act(async () => { await vi.advanceTimersByTimeAsync(99); });
  expect(search).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('plan.md');
  const enter = () => act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })); });
  enter();
  expect(select).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(search).toHaveBeenLastCalledWith('pane');
  await act(async () => answer(matches('past.txt')));
  expect(container.textContent).toContain('panel.ts');
  expect(container.textContent).not.toContain('past.txt');
  enter();
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ path: 'panel.ts' }), { clickCount: 0 });
});

it('drops prior file names when switching sessions or clearing search', async () => {
  vi.useFakeTimers();
  search.mockResolvedValueOnce(matches('alpha.md')).mockResolvedValueOnce(matches('beta.md'));
  await show('alpha');
  const input = container.querySelector('input')!;
  type(input, 'md');
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(container.textContent).toContain('alpha.md');
  await show('beta');
  expect(container.textContent).not.toContain('alpha.md');
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(container.textContent).toContain('beta.md');
  type(input, '');
  type(input, 'b');
  expect(container.textContent).not.toContain('beta.md');
});
