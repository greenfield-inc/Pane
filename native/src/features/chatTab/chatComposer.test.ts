import { describe, expect, it } from 'vitest';

import type { ChatTabView } from '@shared/types/chatTab';

import { CHAT_IMAGE_MAX_BYTES, chatImageProblem, chatSendRequest, isLateCorrection, messageOnItsWay, stillQueued } from './chatComposer';

describe('chatImageProblem', () => {
  it('accepts the image types desktop accepts, up to 5 MiB', () => {
    for (const mimeType of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) expect(chatImageProblem({ mimeType, size: 10 })).toBeUndefined();
    expect(chatImageProblem({ mimeType: 'image/png', size: CHAT_IMAGE_MAX_BYTES })).toBeUndefined();
  });
  it('says what to choose instead', () => {
    expect(chatImageProblem({ mimeType: 'image/heic', size: 10 })).toBe('Choose a PNG, JPEG, WebP or GIF image.');
    expect(chatImageProblem({ mimeType: 'image/png', size: CHAT_IMAGE_MAX_BYTES + 1 })).toBe('Choose an image smaller than 5 MiB.');
  });
});

describe('chatSendRequest', () => {
  const image = { mimeType: 'image/png', data: 'AAAA' };
  it('sends text alone without an images field', () => {
    expect(chatSendRequest('op-1', 'hi', [])).toEqual({ operationId: 'op-1', text: 'hi' });
  });
  it('sends images as base64 + mimeType, like desktop', () => {
    expect(chatSendRequest('op-1', 'look', [image])).toEqual({ operationId: 'op-1', text: 'look', images: [image] });
  });
  it('sends an image-only prompt', () => {
    expect(chatSendRequest('op-1', '  ', [image])).toEqual({ operationId: 'op-1', text: '', images: [image] });
  });
  it('sends nothing when there is neither text nor an image', () => {
    expect(chatSendRequest('op-1', ' \n', [])).toBeUndefined();
  });
});

it('shows a queued message once, also while the conversation already has it', () => {
  const queue = [{ operationId: 'a', text: 'hold', queuedAt: '' }, { operationId: 'b', text: 'hold', queuedAt: '' }];
  expect(stillQueued(queue, [{ id: 'user:a' }]).map(item => item.operationId)).toEqual(['b']);
  // The same words sent twice are two messages.
  expect(stillQueued(queue, [{ id: 'user:z' }])).toEqual(queue);
});

describe('messageOnItsWay', () => {
  const request = { operationId: 'op', text: 'yes' };
  const said = (...ids: string[]) => ({ panelId: 'p', generation: 1, revision: 1, start: 0, messages: ids.map(id => ({ id, role: 'user' as const, parts: [{ type: 'text' as const, text: 'yes' }] })) });
  const view: ChatTabView = { panelId: 'p', agent: 'claude', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], messageCount: 0, queue: [{ operationId: 'op', text: 'yes', queuedAt: '' }] };
  const on = (transcript: ReturnType<typeof said>, options: Partial<Parameters<typeof messageOnItsWay>[1]> = {}) =>
    messageOnItsWay({ view, transcript, confirmingDelivery: false }, { leaving: request, working: false, ...options });

  it('shows until the conversation holds that message, whatever else says the same', () => {
    expect(on(said('user:other'))).toBe(request);
    expect(on(said('user:other', 'user:op'))).toBeUndefined();
  });
  it('stays in an idle conversation while the message passes through the queue, and becomes its entry when the agent works', () => {
    expect(on(said())).toBe(request);
    expect(on(said(), { working: true })).toBeUndefined();
  });
  it('goes once the message is back in the box', () => {
    expect(on(said(), { returned: request })).toBeUndefined();
  });
  it('shows a send still being confirmed when the chat is opened again', () => {
    const state = { view: undefined, transcript: said(), pendingDelivery: request };
    expect(messageOnItsWay({ ...state, confirmingDelivery: true }, { working: false })).toBe(request);
    expect(messageOnItsWay({ ...state, confirmingDelivery: false }, { working: false })).toBeUndefined();
  });
});

it('tells a correction iOS applies after a send from the next message being typed', () => {
  const after = (sinceMs: number, sent = 'Teh') => ({ sent, sinceMs });
  expect(isLateCorrection('The', after(120))).toBe(true);
  expect(isLateCorrection('I', after(120, 'so do i'))).toBe(true);
  expect(isLateCorrection('N', after(120))).toBe(false);
  expect(isLateCorrection('', after(120))).toBe(false);
  expect(isLateCorrection('The', after(900))).toBe(false);
});
