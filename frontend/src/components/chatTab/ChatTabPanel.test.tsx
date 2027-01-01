// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chatTabViewer } from '../../../../shared/chatTabViewer';
import type { ChatTabClient, ChatTabEvent, ChatTabSend, ChatTabView } from '../../../../shared/types/chatTab';
import { controllerTargetFor } from '../../controller/controllerTargets';
import ChatTabPanel from './ChatTabPanel';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const prediction = 'Run the tests.';
const chip = () => document.querySelector<HTMLButtonElement>('button[aria-label="Accept suggested prompt"]');

async function mount(draft = '', options: { canAttachImages?: boolean; status?: ChatTabView['status']; promptSuggestion?: string } = {}) {
  const view: ChatTabView = {
    panelId: 'chat', agent: 'claude', generation: 1, status: options.status ?? 'idle', messageCount: 2,
    commands: [], controls: [], permissions: [], questions: [], queue: [], canAttachImages: options.canAttachImages ?? false,
    transcript: { panelId: 'chat', generation: 1, revision: 0, start: 0, messages: [] },
  };
  const initialSuggestion = options.promptSuggestion ?? (options.status === 'working' ? undefined : prediction);
  if (initialSuggestion !== undefined) view.promptSuggestion = initialSuggestion;
  const send = vi.fn(async (_panelId: string, request: ChatTabSend) => ({ operationId: request.operationId, state: 'accepted' as const, generation: 1, fingerprint: 'fp' }));
  const stateListeners = new Set<(next: ChatTabView) => void>();
  const eventListeners = new Set<(event: ChatTabEvent) => void>();
  let deferredGet: (() => Promise<ChatTabView>) | undefined;
  const unused = async (): Promise<never> => { throw new Error('Unexpected chat action'); };
  const editMessage = vi.fn(async (_id: string, _generation: number, _message: string, _text: string) => {});
  const client: ChatTabClient = {
    editMessage,
    get: async () => (deferredGet ? deferredGet() : { ...view }),
    agents: async () => [],
    onState: callback => { stateListeners.add(callback); return () => { stateListeners.delete(callback); }; },
    onEvent: callback => { eventListeners.add(callback); return () => { eventListeners.delete(callback); }; },
    send,
    history: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused,
    configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, files: unused,
  };
  const emitState = () => {
    const next: ChatTabView = { ...view, transcript: undefined };
    act(() => { stateListeners.forEach(callback => callback(next)); });
  };
  const deferNextGet = () => {
    let release!: () => void;
    deferredGet = () => {
      deferredGet = undefined;
      const snap = { ...view };
      return new Promise(resolve => { release = () => resolve(snap); });
    };
    return () => release();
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
  const emitEvent = (event: ChatTabEvent) => eventListeners.forEach(listener => listener(event));
  return { client, view, viewer, box, press, send, editMessage, emitState, emitEvent, deferNextGet };
}

it('offers edits only at idle fork points and keeps both drafts when the agent refuses', async () => {
  const { editMessage, view, viewer, box, send, emitState } = await mount('Unsent draft');
  view.transcript!.messages = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'No fork here' }] },
    { id: 'u2', role: 'user', editable: true, parts: [{ type: 'text', text: 'Original question' }] },
  ];
  await act(async () => viewer.refresh());
  const buttons = () => document.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit and continue"]');
  expect(buttons()).toHaveLength(0);
  view.canEditMessages = true;
  emitState();
  expect(buttons()).toHaveLength(1);
  view.status = 'working';
  emitState();
  expect(buttons()).toHaveLength(0);
  view.status = 'idle';
  emitState();
  act(() => buttons()[0].click());
  const dialog = document.querySelector('dialog[aria-label="Edit and continue"]')!;
  const input = dialog.querySelector('textarea')!;
  expect(input.value).toBe('Original question');
  expect(dialog.textContent).toContain('Files stay as they are');
  expect(dialog.textContent).toContain('Use /resume to reopen the original, including later messages');
  expect(editMessage).not.toHaveBeenCalled();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'New question');
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  const submit = dialog.querySelectorAll('button')[1];
  editMessage.mockRejectedValueOnce(new Error('Cannot fork here'));
  await act(async () => submit.click());
  expect(dialog.textContent).toContain('Cannot fork here');
  expect(input.value).toBe('New question');
  expect(box.value).toBe('Unsent draft');
  await act(async () => submit.click());
  expect(editMessage).toHaveBeenLastCalledWith('chat', 1, 'u2', 'New question');
  expect(dialog.isConnected).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('shows a streamed reply in order while keeping the next draft ready to send', async () => {
  const { box, view, emitState, emitEvent } = await mount('Next question', { status: 'working' });
  await act(async () => {
    for (const [index, text] of ['Read ', 'the ', '**report**.'].entries()) {
      emitEvent({ panelId: 'chat', generation: 1, revision: index + 1, index: 0,
        change: { type: 'append', id: 'answer', role: 'assistant', part: { type: 'text', text } } });
    }
    view.status = 'idle';
    emitState();
  });
  expect(document.querySelector('[aria-label="Conversation messages"]')?.textContent).toContain('Read the report.');
  expect(box.value).toBe('Next question');
});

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

it('adds words dictated for a chat that has left the screen to what was typed there since', async () => {
  const { client, viewer } = await mount();
  const dictatedInto = controllerTargetFor('chat')!;
  const show = () => act(async () => root.render(<ChatTabPanel panelId="chat" client={client} />));
  const leave = () => act(async () => root.render(null));
  const box = () => document.querySelector('textarea')!;
  await leave();
  await show();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), 'Fix');
    box().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
  await leave();
  act(() => dictatedInto.insertText('the login test'));
  expect(viewer.snapshot().draft).toBe('Fix the login test');
  await show();
  expect(box().value).toBe('Fix the login test');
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

it('keeps suggestions hidden and ignores Tab while an image-only send is encoding (F-4)', async () => {
  const { box, viewer, press, send } = await mount('', { canAttachImages: true });
  expect(chip()).not.toBeNull();

  // Defer File.arrayBuffer() so assistant-ui holds the image in composer.submission while isEmpty is true.
  let releaseBytes: ((buffer: ArrayBuffer) => void) | undefined;
  const image = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
  image.arrayBuffer = () => new Promise<ArrayBuffer>(resolve => { releaseBytes = resolve; });

  const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(dropEvent, 'dataTransfer', { value: { files: [image], types: ['Files'] } });
  await act(async () => {
    document.querySelector('.chat-tab')!.dispatchEvent(dropEvent);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(chip()).toBeNull();

  // Submit the image-only message; bytes are still encoding so pendingDelivery is not set yet.
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(releaseBytes).toBeTypeOf('function');
  expect(viewer.snapshot().pendingDelivery).toBeUndefined();
  expect(chip()).toBeNull();
  expect(press('Tab')).toBe(false);
  expect(box.value).toBe('');
  expect(viewer.snapshot().draft).toBe('');

  // Complete encoding; onNew sends the image with empty text without clobbering any accepted draft.
  await act(async () => {
    releaseBytes!(new Uint8Array([137, 80, 78, 71]).buffer);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toMatchObject({ text: '', images: [{ mimeType: 'image/png' }] });
});

it('does not offer a stale cached suggestion on remount before delayed get() answers (F-5)', async () => {
  const { client, view, deferNextGet } = await mount();
  expect(chip()).not.toBeNull();

  act(() => root.unmount());
  view.status = 'idle';
  view.promptSuggestion = undefined;
  const release = deferNextGet();

  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<ChatTabPanel panelId="chat" client={client} />));
  const box = document.querySelector('textarea')!;
  const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => { box.dispatchEvent(event); });

  expect(chip()).toBeNull();
  expect(event.defaultPrevented).toBe(false);
  expect(box.value).toBe('');

  await act(async () => {
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(chip()).toBeNull();
});

it('announces a late suggestion politely when the empty composer already has focus, without repeating on refresh (F-7)', async () => {
  const { view, viewer, box, emitState } = await mount('', { status: 'working' });
  const live = () => document.querySelector<HTMLSpanElement>('span[role="status"][aria-live="polite"]')!;
  expect(live().textContent).toBe('');

  act(() => { box.focus(); });
  view.status = 'idle';
  view.promptSuggestion = prediction;
  emitState();

  expect(live().textContent).toContain('Tab');
  expect(box.getAttribute('aria-description')).toContain(prediction);

  // Refreshing the same idle turn does not re-announce.
  live().textContent = '';
  await act(() => viewer.refresh());
  expect(live().textContent).toBe('');
});

it('frees the box of an unconfirmed message with Edit instead, and sends it as a new one', async () => {
  const { client, viewer, box, send } = await mount('ship it');
  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click());
  send.mockRejectedValueOnce(new Error('connection lost'));
  client.receipt = async () => { throw new Error('offline'); };
  await submit();
  expect(box.readOnly).toBe(true);
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Edit instead')!.click());
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: undefined, error: expect.stringContaining('may still have arrived') });
  expect(box.readOnly).toBe(false);
  await submit();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1].operationId).not.toBe(send.mock.calls[0][1].operationId);
  expect(box.value).toBe('');
});

it('leaves a waiting approval open when a message taken back then fails', async () => {
  vi.useFakeTimers();
  const { client, view, viewer, send } = await mount('do this instead');
  const permission = vi.fn(async () => {});
  client.permission = permission;
  client.withdraw = vi.fn();
  view.permissions = [{ id: 'perm-1', generation: 1, title: 'Run npm test', toolCall: {}, options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }] }];
  await act(() => viewer.refresh());
  let fail!: (error: Error) => void;
  send.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click());
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Edit instead')!.click());
  expect(client.withdraw).toHaveBeenCalledWith(send.mock.calls[0][1].operationId);
  await act(async () => fail(new Error('connection lost')));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(permission).not.toHaveBeenCalled();
});

it('takes a message whose answer was lost out of the box once it shows in the queue', async () => {
  const { client, view, viewer, box, send } = await mount('ship it');
  let late!: (error: Error) => void;
  send.mockImplementationOnce(() => new Promise((_, reject) => { late = reject; }));
  client.receipt = async () => { throw new Error('offline'); };
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!.click());
  const { operationId } = send.mock.calls[0][1];
  await act(async () => late(new Error('connection lost')));
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: { operationId }, error: expect.stringContaining('connection lost') });

  view.queue = [{ operationId, text: 'ship it', queuedAt: '' }];
  await act(() => viewer.refresh());
  expect(viewer.snapshot()).toMatchObject({ draft: '', pendingDelivery: undefined, error: undefined });
  expect(box.value).toBe('');
});
