import { describe, expect, it } from 'vitest';

import { isReceivedCopy, plainSharedText, sharedLabel } from './received';

const png = { uri: 'file:///cache/pane-received/a/shot.png', name: 'shot.png', mimeType: 'image/png', size: 2048 };

describe('sharedLabel', () => {
  it.each([
    [{ text: '', files: [png] }, '1 image'],
    [{ text: '', files: [png, png, png] }, '3 images'],
    [{ text: '', files: [{ ...png, mimeType: 'application/pdf' }] }, '1 file'],
    [{ text: '', files: [png, { ...png, mimeType: 'application/pdf' }] }, '2 files'],
    [{ text: 'https://example.com', files: [] }, 'Text'],
    [{ text: 'look', files: [png] }, '1 image and text'],
  ])('%j reads %s', (shared, label) => {
    expect(sharedLabel(shared)).toBe(label);
  });
});

describe('plainSharedText', () => {
  it('drops what a terminal would act on and keeps line breaks and tabs', () => {
    const esc = String.fromCharCode(27);
    const bell = String.fromCharCode(7);
    expect(plainSharedText(`ls${esc}[2J${bell}\tdone\r\nnext\rlast${String.fromCharCode(127)}`)).toBe('ls[2J\tdone\nnext\nlast');
  });

  it('leaves ordinary text alone', () => {
    expect(plainSharedText('https://example.com/a?b=1 — ünïcode 😀')).toBe('https://example.com/a?b=1 — ünïcode 😀');
  });
});

describe('isReceivedCopy', () => {
  it('is true only for a copy under pane-received', () => {
    expect(isReceivedCopy('file:///data/cache/pane-received/abc/shot.png')).toBe(true);
    expect(isReceivedCopy('file:///data/cache/DocumentPicker/shot.png')).toBe(false);
  });
});
