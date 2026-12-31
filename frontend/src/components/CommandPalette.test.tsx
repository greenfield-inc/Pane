// @vitest-environment happy-dom
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../contexts/ThemeContext';
import { useHotkey } from '../hooks/useHotkey';
import { useConfigStore } from '../stores/configStore';
import { useHotkeyStore } from '../stores/hotkeyStore';
import { CommandPalette } from './CommandPalette';

let root: Root;
let container: HTMLDivElement;
const drawn = vi.fn();

function Command({ label }: { label: string }) {
  useHotkey({ id: 'toggle-sidebar', label, category: 'view', action: () => {} });
  return null;
}

const show = (label: string, isOpen: boolean) => act(async () => root.render(
  <ThemeProvider>
    <Command label={label} />
    <Profiler id="palette" onRender={drawn}>
      <CommandPalette isOpen={isOpen} onClose={() => {}} projects={[]} onNewPane={() => {}} />
    </Profiler>
  </ThemeProvider>,
));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useConfigStore.setState({ config: {} });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  drawn.mockReset();
  useConfigStore.setState({ config: null });
  vi.unstubAllGlobals();
});
afterAll(() => { Reflect.deleteProperty(globalThis, 'fastdom'); });

const register = (id: `terminal-shortcut-${string}`, label: string) => act(async () => {
  useHotkeyStore.getState().register({ id, label, keys: 'mod+alt+9', category: 'tools', action: () => {} });
});

it('draws nothing for commands that come, go or change name while closed', async () => {
  await show('Hide sidebar', false);
  drawn.mockClear();
  await register('terminal-shortcut-a', 'Snippet');
  await register('terminal-shortcut-a', 'Snippet, renamed');
  await act(async () => useHotkeyStore.getState().unregister('terminal-shortcut-a'));
  expect(drawn).not.toHaveBeenCalled();
});

it('shows a command\'s new name while open', async () => {
  await show('Hide the sidebar now', true);
  await act(async () => {
    const input = document.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'sidebar now');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.body.textContent).toContain('Hide the sidebar now');
  await show('Show the sidebar now', true);
  expect(document.body.textContent).toContain('Show the sidebar now');
  expect(document.body.textContent).not.toContain('Hide the sidebar now');
});

it('keeps a renamed command registered once, and removes it with its view', async () => {
  await show('Hide sidebar', false);
  const before = useHotkeyStore.getState().hotkeys;
  await show('Show sidebar', false);
  expect(useHotkeyStore.getState().hotkeys).toBe(before);
  expect(before.get('toggle-sidebar')?.label).toBe('Show sidebar');
  await act(async () => root.render(null));
  expect(useHotkeyStore.getState().hotkeys.has('toggle-sidebar')).toBe(false);
});
