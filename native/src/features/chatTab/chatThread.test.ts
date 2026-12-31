import { describe, expect, it } from 'vitest';

import { queuedLabel } from './chatComposer';
import { attachmentPreview, attachmentSize, chatFileAttachment, chatImageAttachment, chatSendFromComposer, composedText, restorableAttachments } from './chatThread';

const picked = { key: 'asset-1', uri: 'file:///photos/IMG_1.jpg', mimeType: 'image/jpeg', data: 'AAAA' };

/** What the composer hands onNew: its text, and its attachments as complete. */
function composed(text: string, images: typeof picked[] = []) {
  return {
    content: text ? [{ type: 'text' as const, text }] : [],
    attachments: images.map(image => ({ ...chatImageAttachment(image), id: image.key, type: 'image', status: { type: 'complete' as const }, content: chatImageAttachment(image).content })),
  };
}

describe('chatImageAttachment', () => {
  it('is a ready image attachment that carries the bytes as a data URL', () => {
    const attachment = chatImageAttachment(picked);
    expect(attachment).toEqual({ id: 'asset-1', type: 'image', name: 'IMG_1.jpg', contentType: 'image/jpeg', content: [{ type: 'image', image: 'data:image/jpeg;base64,AAAA' }] });
    expect(attachmentPreview(attachment)).toBe('data:image/jpeg;base64,AAAA');
  });
});

describe('chatSendFromComposer', () => {
  it('sends text alone as one host request with the given operation ID', () => {
    expect(chatSendFromComposer('op-1', composed('hello'))).toEqual({ operationId: 'op-1', text: 'hello' });
  });
  it('sends attached images as base64 + mimeType', () => {
    expect(chatSendFromComposer('op-2', composed('look', [picked, { ...picked, key: 'asset-2', mimeType: 'image/png', data: 'CCCC' }]))).toEqual({
      operationId: 'op-2', text: 'look', images: [{ mimeType: 'image/jpeg', data: 'AAAA' }, { mimeType: 'image/png', data: 'CCCC' }],
    });
  });
  it('sends an image-only message with empty text', () => {
    expect(chatSendFromComposer('op-3', composed('', [picked]))).toEqual({ operationId: 'op-3', text: '', images: [{ mimeType: 'image/jpeg', data: 'AAAA' }] });
  });
  it('sends nothing for blank text and no image', () => {
    expect(chatSendFromComposer('op-4', composed('  \n'))).toBeUndefined();
  });
  it('refuses an image it cannot read instead of sending without it', () => {
    const message = composed('look', [picked]);
    message.attachments[0].content = [{ type: 'image', image: 'file:///photos/IMG_1.heic' }];
    expect(() => chatSendFromComposer('op-5', message)).toThrow('An attached image could not be read. Remove it and attach it again.');
  });
});

describe('a file attached to a message', () => {
  const pdf = { name: 'spec.pdf', mimeType: 'application/pdf', size: 2048, path: '/panes/files/1/spec.pdf' };
  const zip = { name: 'site.zip', mimeType: 'application/zip', size: 0, path: '/panes/files/2/site.zip' };
  const files = (...attached: typeof pdf[]) => attached.map(file => ({ ...chatFileAttachment(file), id: file.path, type: 'file', status: { type: 'complete' as const } }));

  it('sends its path under the text, beside the images', () => {
    const message = composed('look', [picked]);
    expect(chatSendFromComposer('op-6', { ...message, attachments: [...files(pdf), ...message.attachments, ...files(zip)] })).toEqual({
      operationId: 'op-6', text: 'look\n/panes/files/1/spec.pdf\n/panes/files/2/site.zip', images: [{ mimeType: 'image/jpeg', data: 'AAAA' }],
    });
  });
  it('sends alone, as its path', () => {
    expect(chatSendFromComposer('op-7', { ...composed(' '), attachments: files(pdf) })).toEqual({ operationId: 'op-7', text: '/panes/files/1/spec.pdf' });
  });
  it('is not part of what was typed, and comes back whole when the message can\'t go', () => {
    const message = { ...composed('look'), attachments: files(pdf) };
    expect(composedText(message)).toBe('look');
    const [back] = restorableAttachments(message);
    expect(back).toMatchObject({ type: 'file', name: 'spec.pdf' });
    expect(attachmentSize(back)).toBe(2048);
    expect(attachmentPreview(back)).toBeUndefined();
  });
});

describe('restorableAttachments', () => {
  it('gives back the sent images as they were, so the draft stays until the host confirms it', () => {
    const message = composed('look', [picked]);
    expect(composedText(message)).toBe('look');
    expect(restorableAttachments(message)).toEqual([chatImageAttachment(picked)]);
  });
});

describe('queuedLabel', () => {
  it('shows the text preview, or the images when there is no text', () => {
    expect(queuedLabel({ text: 'next step' })).toBe('next step');
    expect(queuedLabel({ text: '', imageCount: 3 })).toBe('3 images');
    expect(queuedLabel({ text: '', images: [{ mimeType: 'image/png', data: 'A' }] })).toBe('1 image');
  });
});
