import { describe, expect, it } from 'vitest';

import { chatImagesFrom, isReceivedCopy, plainSharedText, sharedLabel } from './received';

const png = { uri: 'file:///cache/pane-received/a/shot.png', name: 'shot.png', mimeType: 'image/png', size: 2048 };

describe('chatImagesFrom', () => {
  it('turns a received image into a draft image carrying its bytes', async () => {
    const result = await chatImagesFrom([png], async uri => `bytes-of:${uri}`, 1700);
    expect(result).toEqual({ images: [{ key: 'file:///cache/pane-received/a/shot.png-1700-0', uri: png.uri, mimeType: 'image/png', data: `bytes-of:${png.uri}` }] });
  });

  it('leaves out a file an agent cannot read as an image and says which', async () => {
    const pdf = { uri: 'file:///cache/pane-received/b/spec.pdf', name: 'spec.pdf', mimeType: 'application/pdf', size: 10 };
    const result = await chatImagesFrom([pdf, png], async () => 'AAAA', 5);
    expect(result.images.map(image => image.uri)).toEqual([png.uri]);
    expect(result.problem).toBe('spec.pdf was not attached. Choose a PNG, JPEG, WebP or GIF image.');
  });

  it('leaves out an image over 5 MiB without reading it', async () => {
    const reads: string[] = [];
    const result = await chatImagesFrom([{ ...png, name: 'huge.png', size: 5 * 1024 * 1024 + 1 }], async uri => { reads.push(uri); return ''; });
    expect(result).toEqual({ images: [], problem: 'huge.png was not attached. Choose an image smaller than 5 MiB.' });
    expect(reads).toEqual([]);
  });

  it('says so when an image cannot be read, and keeps the others', async () => {
    const other = { ...png, uri: 'file:///cache/pane-received/c/gone.png', name: 'gone.png' };
    const result = await chatImagesFrom([other, png], async uri => { if (uri === other.uri) throw new Error('ENOENT'); return 'AAAA'; }, 1);
    expect(result.images.map(image => image.uri)).toEqual([png.uri]);
    expect(result.problem).toBe('gone.png was not attached. Pane could not read it: try again, or attach it with the + button.');
  });
});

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
