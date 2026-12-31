// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HeadlessFileTree } from './FileEditor';

let root: Root;
let container: HTMLDivElement;
const select = vi.fn();
const search = vi.fn();
const write = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { invoke(channel: string, request: { pattern: string; fileName: string }) {
    if (channel === 'file:list') return Promise.resolve({ success: true, files: [] });
    if (channel === 'file:search') return search(request.pattern);
    if (channel === 'file:write-binary') return write(request.fileName);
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
  write.mockReset();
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

const drop = (...names: string[]) => act(async () => {
  const files = names.map(name => new File(['sample'], name));
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'], getData: () => '' } });
  container.querySelector('[role="tree"]')!.dispatchEvent(event);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(names[0]));
});

it('counts outstanding uploads across overlapping drops, including failed writes', async () => {
  const finish = new Map<string, (result: { success: boolean; error?: string }) => void>();
  write.mockImplementation((name: string) => new Promise(resolve => finish.set(name, resolve)));
  await show('alpha');
  const status = () => container.querySelector('[role="status"]')?.textContent;
  await drop('one.txt', 'two.txt');
  await drop('three.txt');
  expect(status()).toBe('3 uploads left');
  await act(async () => finish.get('three.txt')!({ success: true }));
  expect(status()).toBe('2 uploads left');
  await act(async () => {
    finish.get('one.txt')!({ success: false, error: 'Read only' });
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('two.txt'));
  });
  expect(status()).toBe('1 upload left');
  await act(async () => finish.get('two.txt')!({ success: true }));
  expect(status()).toBe('');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('one.txt (Read only)');
});

it('shows progress in the Files controls without moving keyboard focus', async () => {
  let finish!: (result: { success: boolean }) => void;
  write.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await show('alpha');
  const controls = container.querySelector('[role="group"][aria-label="Files"]');
  const refresh = container.querySelector<HTMLButtonElement>('[title="Refresh all"]')!;
  refresh.focus();
  await drop('one.txt');
  expect(controls?.querySelector('[role="status"]')?.textContent).toBe('1 upload left');
  expect(document.activeElement).toBe(refresh);
  await act(async () => finish({ success: true }));
  expect(controls?.querySelector('[role="status"]')?.textContent).toBe('');
  expect(document.activeElement).toBe(refresh);
});
