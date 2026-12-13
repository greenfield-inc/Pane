// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { arrangeComposerControls } from '../../../../shared/chatComposerControls';
import { AgentChatActions, AgentChatConfiguration } from './AgentChatConfiguration';

const controls = arrangeComposerControls([
  { id: 'engine', category: 'model', name: 'Model', currentValue: 'sonnet-v5', options: [
    { name: 'Sonnet', value: 'sonnet-v5' }, { name: 'Opus', value: 'vendor/opus:2026' },
  ] },
  { id: 'depth', category: 'thought_level', name: 'Effort', currentValue: 'L', options: [
    { name: 'Low', value: 'L' }, { name: 'High', value: 'think-hard' },
  ] },
  { id: 'agent:style', name: 'Style', currentValue: 'text', options: [
    { name: 'Text', value: 'text' }, { name: 'JSON', value: 'application/json' },
  ] },
  { id: 'fast_mode', name: 'Fast mode', currentValue: '0', options: [
    { name: 'Off', value: '0' }, { name: 'On', value: '1' },
  ] },
]);

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(element: ReactNode) {
  act(() => root.render(element));
}

function button(name: string) {
  const found = [...document.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent)?.startsWith(name));
  if (!found) throw new Error(`No button named ${name}`);
  return found;
}

function press(key: string) {
  act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
}

it('moves between settings and sends the exact model, effort and extra option values', () => {
  const configure = vi.fn();
  mount(<AgentChatConfiguration controls={controls} disabled={false} configure={configure} />);
  const trigger = button('Conversation configuration');
  act(() => trigger.click());
  expect(document.querySelector('[role="radiogroup"][aria-label="Effort"]')?.getAttribute('aria-orientation')).toBe('horizontal');
  expect(button('Sonnet').getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(button('Sonnet'));
  press('ArrowDown');
  expect(document.activeElement).toBe(button('Opus'));
  act(() => button('Opus').click());
  press('Tab');
  expect(document.activeElement).toBe(button('Low'));
  press('ArrowRight');
  expect(document.activeElement).toBe(button('High'));
  act(() => button('High').click());
  press('Tab');
  expect(document.activeElement).toBe(button('Text'));
  act(() => button('JSON').click());
  expect(configure.mock.calls).toEqual([['engine', 'vendor/opus:2026'], ['depth', 'think-hard'], ['agent:style', 'application/json']]);
  press('Escape');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('keeps settings locked during a turn while still allowing uploads', () => {
  const settings = { controls, disabled: true, configure: vi.fn() };
  mount(<><AgentChatConfiguration {...settings} /><AgentChatActions {...settings} upload={vi.fn()} /></>);
  expect(button('Conversation configuration').disabled).toBe(true);
  act(() => button('Composer actions').click());
  expect(button('Upload image').disabled).toBe(false);
  expect(button('Fast mode').disabled).toBe(true);
  act(() => button('Fast mode').click());
  expect(settings.configure).not.toHaveBeenCalled();
});

it('offers an upload shortcut and tooltips, wraps focus and closes on selection or Escape', () => {
  const upload = vi.fn();
  const configure = vi.fn();
  mount(<AgentChatActions controls={controls} disabled={false} configure={configure} upload={upload} refresh={vi.fn()} />);
  const trigger = button('Composer actions');
  act(() => {
    trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    vi.advanceTimersByTime(500);
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Composer actions');
  act(() => trigger.click());
  const item = button('Upload image');
  expect(item.getAttribute('aria-keyshortcuts')).toContain('Control+U');
  expect(document.activeElement).toBe(item);
  press('ArrowUp');
  expect(document.activeElement).toBe(button('Fast mode'));
  press('ArrowDown');
  expect(document.activeElement).toBe(item);
  act(() => item.click());
  expect(upload).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  act(() => trigger.click());
  act(() => button('Fast mode').click());
  expect(configure.mock.calls).toEqual([['fast_mode', '1']]);
  act(() => trigger.click());
  press('Escape');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});
