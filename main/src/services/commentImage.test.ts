import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NOTIFY_PAGE_LIMIT_BYTES, type NotifyItem } from '../../../shared/types/notify';
import { readCommentImage } from './commentImage';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-comment-image-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const files = path.join(base, 'files');
const images = path.join(base, 'images');
const made = (name: string) => path.join(files, 'pane-1_1766850000000_ab12cd', name);
const outside = path.join(base, 'elsewhere', 'files', 'pane-1_1766850000000_ab12cd', 'photo.png');
function write(file: string, data: Buffer): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}
const commented = (...paths: string[]): NotifyItem => ({
  id: 'n1', ui: 'approve', title: 'Which header?', source: { name: 'api', agent: 'Claude' }, state: 'waiting', createdAt: 1,
  talk: [{ id: 't1', at: 2, text: ['Like this', ...paths].join('\n') }],
});
/** Reads a file its comment names. */
const read = (file: string, small = false, resize = () => Promise.resolve<{ bytes: Buffer; type: string } | null>(null)) => readCommentImage(commented(file), file, [files, images], small, resize);
const whole = { kind: 'image', dataUrl: `data:image/png;base64,${PNG.toString('base64')}` };

describe('a picture sent with a comment', () => {
  beforeAll(() => {
    fs.mkdirSync(images, { recursive: true });
    write(made('photo.png'), PNG);
    write(outside, PNG);
  });

  it('is read from either folder sent files land in', async () => {
    expect(await read(made('photo.png'))).toEqual(whole);
    expect(await read(write(path.join(images, 'pane-1_1_1766850000000_ab12cd.png'), PNG))).toEqual(whole);
  });

  it('is refused when none of the person’s comments on that approval names it', async () => {
    const other = write(made('other.png'), PNG);
    const refused = { kind: 'missing', message: 'That file was not sent with a comment on this approval.' };
    expect(await readCommentImage(commented(made('photo.png')), other, [files])).toEqual(refused);
    expect(await readCommentImage(undefined, other, [files])).toEqual(refused);
    const agents = commented();
    agents.talk = [{ id: 't1', at: 2, text: other, by: 'Claude' }];
    expect(await readCommentImage(agents, other, [files])).toEqual(refused);
    // A path in a sentence is text, not a file.
    expect(await readCommentImage(commented(`See ${other} please`), other, [files])).toEqual(refused);
  });

  it('is refused outside the folders: by its path, by .. and by a link', async () => {
    const climbing = `${files}${path.sep}..${path.sep}elsewhere${path.sep}files${path.sep}pane-1_1766850000000_ab12cd${path.sep}photo.png`;
    fs.symlinkSync(outside, made('link.png'));
    fs.symlinkSync(path.dirname(outside), path.join(files, 'pane-1_1766850000001_ab12cd'));
    for (const file of [outside, climbing, made('link.png'), path.join(files, 'pane-1_1766850000001_ab12cd', 'photo.png')]) {
      expect(await read(file), file).toEqual({ kind: 'missing', message: expect.stringContaining('outside the folders') });
    }
  });

  it('is refused when it is not an image, by name or by its bytes', async () => {
    for (const name of ['notes.pdf', 'logo.svg']) expect(await read(write(made(name), PNG))).toMatchObject({ kind: 'missing', message: expect.stringContaining('not a picture') });
    expect(await read(write(made('secret.png'), Buffer.from('TOKEN=abc')))).toMatchObject({ kind: 'missing', message: expect.stringContaining('not a picture') });
  });

  it('is refused when too large, and said to be deleted when it is gone', async () => {
    expect(await read(write(made('huge.png'), Buffer.concat([PNG, Buffer.alloc(NOTIFY_PAGE_LIMIT_BYTES)])))).toMatchObject({ kind: 'missing', message: expect.stringContaining('too large') });
    expect(await read(made('gone.png'))).toEqual({ kind: 'missing', message: 'gone.png was deleted.', deleted: true });
  });

  it('is sent small for a chip, and not at all when it can’t be made small', async () => {
    const big = write(made('big.png'), Buffer.concat([PNG, Buffer.alloc(300 * 1024)]));
    const small = { bytes: Buffer.from('small'), type: 'image/jpeg' };
    expect(await read(big, true, () => Promise.resolve(small))).toEqual({ kind: 'image', dataUrl: `data:image/jpeg;base64,${small.bytes.toString('base64')}` });
    expect(await read(big, true)).toEqual({ kind: 'large' });
    expect(await read(made('photo.png'), true)).toEqual(whole);
  });
});
