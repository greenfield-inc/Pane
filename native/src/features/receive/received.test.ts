import { describe, expect, it } from 'vitest';

import type { PickedFile } from '../upload/pickFiles';
import { chatAttachmentsFrom, isReceivedCopy, plainSharedText, sharedLabel } from './received';

const file = (name: string, mimeType: string, size = 2048): PickedFile => ({ uri: `file:///cache/pane-received/a/${name}`, name, mimeType, size, md5: '', isImage: mimeType.startsWith('image/'), read: async () => '' });
const png = file('shot.png', 'image/png');
const MiB = 1024 * 1024;

describe('chatAttachmentsFrom', () => {
  const all = { images: true, files: true };
  const names = (files: readonly PickedFile[]) => files.map(({ name }) => name);

  it('puts an image an agent reads in the message, carrying its bytes', async () => {
    expect(await chatAttachmentsFrom([png], all, async uri => `bytes-of:${uri}`, 1700)).toEqual({
      images: [{ key: 'file:///cache/pane-received/a/shot.png-1700-0', uri: png.uri, mimeType: 'image/png', data: `bytes-of:${png.uri}` }], files: [],
    });
  });

  it.each([
    file('spec.pdf', 'application/pdf'), file('notes.txt', 'text/plain'), file('data.json', 'application/json'), file('site.zip', 'application/zip'), file('Makefile', 'application/octet-stream'),
    file('clip.mov', 'video/quicktime'), file('IMG_1.HEIC', 'image/heic'), file('huge.png', 'image/png', 5 * MiB + 1), file('empty.png', 'image/png', 0),
  ])('copies $name as a file, beside the images', async other => {
    const sorted = await chatAttachmentsFrom([other, png], all, async () => 'AAAA');
    expect(names(sorted.files)).toEqual([other.name]);
    expect(sorted.images.map(image => image.uri)).toEqual([png.uri]);
    expect(sorted.problem).toBeUndefined();
  });

  it('keeps an image of exactly 5 MiB in the message', async () => {
    expect((await chatAttachmentsFrom([file('full.png', 'image/png', 5 * MiB)], all, async () => 'AAAA')).images).toHaveLength(1);
  });

  it('copies images too for an agent that takes none, and says so where files can\'t be copied', async () => {
    expect(names((await chatAttachmentsFrom([png], { images: false, files: true }, async () => 'AAAA')).files)).toEqual(['shot.png']);
    expect(await chatAttachmentsFrom([png], { images: false, files: false }, async () => 'AAAA')).toEqual({ images: [], files: [], problem: 'shot.png was not attached. This agent can’t take images.' });
  });

  it('refuses the rest where files can\'t be copied, and keeps the images', async () => {
    const imagesOnly = { images: true, files: false };
    const pdf = await chatAttachmentsFrom([file('spec.pdf', 'application/pdf'), png], imagesOnly, async () => 'AAAA');
    expect(pdf.images.map(image => image.uri)).toEqual([png.uri]);
    expect(pdf).toMatchObject({ files: [], problem: 'spec.pdf was not attached. Choose a PNG, JPEG, WebP or GIF image.' });
    expect(await chatAttachmentsFrom([file('huge.png', 'image/png', 5 * MiB + 1)], imagesOnly, async () => 'AAAA')).toEqual({ images: [], files: [], problem: 'huge.png was not attached. Choose an image smaller than 5 MiB.' });
  });

  it('says so when an image cannot be read, and keeps the others', async () => {
    const gone = file('gone.png', 'image/png');
    const sorted = await chatAttachmentsFrom([gone, png], all, async uri => { if (uri === gone.uri) throw new Error('ENOENT'); return 'AAAA'; });
    expect(sorted.images.map(image => image.uri)).toEqual([png.uri]);
    expect(sorted.problem).toBe('gone.png was not attached. Pane could not read it: try again, or attach it with the + button.');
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
