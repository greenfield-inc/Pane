import { expect, it } from 'vitest';
import { pictureBox, picturesOf, sentParts } from '../../../../shared/chatPictures';
import { bytesToBase64 } from '../../../../shared/utils/base64';

const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], byte => parseInt(byte, 16));
const base64 = (text: string) => bytesToBase64(hex(text));
/** A PNG's first 24 bytes, which is all its size needs. */
const png = (width: number, height: number) => base64(`89504e470d0a1a0a0000000d49484452${[width, height].map(side => side.toString(16).padStart(8, '0')).join('')}`);
/** A 4032 × 3024 JPEG whose EXIF tag says how its camera was held. */
const photo = (orientation: number) => base64(`ffd8ffe1002245786966000049492a0008000000010012010300010000000${orientation}00000000000000ffc00011080bd00fc003012200021101031101`);
const image = (data: string) => ({ type: 'content' as const, content: { type: 'image', mimeType: 'image/png', data } });
const box = (data: string) => pictureBox({ src: '', data }, { width: 320, height: 240 });

it('keeps a message\'s order, with pictures that follow each other together', () => {
  const parts = sentParts({ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Before' }, image('a'), image('b'), { type: 'text', text: 'after' }, image('c')] });
  expect(parts.map(part => 'text' in part ? part.text : part.pictures.map(picture => picture.data))).toEqual(['Before', ['a', 'b'], 'after', ['c']]);
  expect(picturesOf(parts).map(picture => picture.src)).toEqual(['a', 'b', 'c'].map(data => `data:image/png;base64,${data}`));
});

it('knows the box one picture is shown whole in before it loads', () => {
  expect(box(png(1600, 900))).toEqual({ width: 320, height: 180 });
  expect(box(png(1200, 2400))).toEqual({ width: 120, height: 240 });
  expect(box(png(100, 80))).toEqual({ width: 100, height: 80 });
  // A long screenshot can still be pressed.
  expect(box(png(1200, 24000))).toEqual({ width: 44, height: 240 });
  expect(box('bm90IGEgcGljdHVyZQ==')).toEqual({ width: 320, height: 240 });
});

it('stands a photo up when its camera was held upright', () => {
  expect(box(photo(1))).toEqual({ width: 320, height: 240 });
  expect(box(photo(6))).toEqual({ width: 180, height: 240 });
});
