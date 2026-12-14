// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chatTabViewer } from '../../../../shared/chatTabViewer';
import type { ChatTabClient, ChatTabView } from '../../../../shared/types/chatTab';
import ChatTabPanel from './ChatTabPanel';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const prediction = 'Run the tests.';
const chip = () => document.querySelector<HTMLButtonElement>('button[aria-label="Accept suggested prompt"]');

async function mount(draft = '') {
  const view: ChatTabView = {
    panelId: 'chat', agent: 'claude', generation: 1, status: 'idle', messageCount: 2, promptSuggestion: prediction,
    commands: [], controls: [], permissions: [], questions: [], queue: [], canAttachImages: false,
    transcript: { panelId: 'chat', generation: 1, revision: 0, start: 0, messages: [] },
  };
  const send = vi.fn();
  const unused = async (): Promise<never> => { throw new Error('Unexpected chat action'); };
  const client: ChatTabClient = {
    get: async () => ({ ...view }), agents: async () => [], onState: () => () => {}, onEvent: () => () => {}, send,
    history: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused,
    configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, files: unused,
  };
  const viewer = chatTabViewer(client, 'chat');
  viewer.setDraft(draft);
  await act(async () => root.render(<ChatTabPanel panelId="chat" client={client} />));
  const box = document.querySelector('textarea')!;
  const press = (key: string, init?: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    act(() => { box.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  return { view, viewer, box, press, send };
}

it.each(['Tab', 'ArrowRight', 'tap'])('fills the editable draft with %s and never sends it', async key => {
  const { box, viewer, press, send } = await mount();
  expect(box.value).toBe('');
  expect(box.getAttribute('aria-description')).toContain(prediction);
  if (key === 'tap') act(() => chip()!.click());
  else expect(press(key)).toBe(true);
  expect(box.value).toBe(prediction);
  expect(viewer.snapshot().draft).toBe(prediction);
  expect(chip()).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it('leaves modified keys and IME input alone and dismisses only this turn on Escape', async () => {
  const { view, viewer, box, press } = await mount();
  expect(press('Tab', { shiftKey: true })).toBe(false);
  expect(press('ArrowRight', { isComposing: true })).toBe(false);
  expect(chip()).not.toBeNull();
  expect(press('Escape')).toBe(true);
  await act(() => viewer.refresh());
  expect(chip()).toBeNull();
  expect(box.value).toBe('');
  view.messageCount = 4;
  await act(() => viewer.refresh());
  expect(chip()).not.toBeNull();
});

it('keeps a restored draft intact and hides the prediction as soon as the user types', async () => {
  const { viewer, box, press } = await mount('My unsent draft');
  expect(chip()).toBeNull();
  expect(press('Tab')).toBe(false);
  expect(box.value).toBe('My unsent draft');
  expect(viewer.snapshot().draft).toBe('My unsent draft');
  const type = (text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
  type('');
  expect(chip()).not.toBeNull();
  type('a');
  expect(chip()).toBeNull();
  expect(viewer.snapshot().draft).toBe('a');
});

it('hides the prediction while delivery is uncertain or the agent is busy', async () => {
  const { view, viewer } = await mount();
  act(() => viewer.setPendingDelivery({ operationId: 'pending', text: 'My unsent draft' }));
  expect(chip()).toBeNull();
  view.status = 'working';
  await act(() => viewer.refresh());
  act(() => viewer.setPendingDelivery());
  expect(chip()).toBeNull();
});
