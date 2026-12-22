import { afterAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readOriginalImage, resolveImageRef } from './originalImage';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-original-image-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

function write(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

describe('readOriginalImage (D-680)', () => {
  const work = path.join(base, 'work');
  const page = path.join(work, 'plan', 'index.html');
  write(page, '<img src="shots/wide.png">');
  write(path.join(work, 'plan', 'shots', 'wide.png'), 'ORIGINAL-PNG');
  write(path.join(work, 'shared', 'b.jpg'), 'B-JPG');
  write(path.join(work, 'plan', 'notes.txt'), 'text');
  write(path.join(base, 'outside.png'), 'SECRET');

  it('reads the image the page used, as a data URL', async () => {
    expect(await readOriginalImage(page, 'shots/wide.png')).toEqual({ kind: 'image', dataUrl: `data:image/png;base64,${Buffer.from('ORIGINAL-PNG').toString('base64')}` });
    expect(await readOriginalImage(page, './shots/wide.png#view')).toMatchObject({ kind: 'image' });
  });

  it('reaches past the page folder only as far as the approval scope does', async () => {
    expect(await readOriginalImage(page, '../shared/b.jpg')).toMatchObject({ kind: 'missing', message: expect.stringContaining('outside') });
    expect(await readOriginalImage(page, '../shared/b.jpg', [work])).toMatchObject({ kind: 'image', dataUrl: expect.stringMatching(/^data:image\/jpeg;base64,/u) });
    expect(await readOriginalImage(page, '../../outside.png', [work])).toMatchObject({ kind: 'missing' });
  });

  it('refuses anything but a PNG or JPEG beside the page', async () => {
    expect(await readOriginalImage(page, 'notes.txt')).toMatchObject({ kind: 'missing' });
    expect(await readOriginalImage(page, 'shots/gone.png')).toMatchObject({ kind: 'missing' });
    expect(await readOriginalImage(page, 'https://example.com/a.png')).toMatchObject({ kind: 'missing' });
    expect(await readOriginalImage(page, '/etc/hosts')).toMatchObject({ kind: 'missing' });
  });

  it('resolves references as the page would', () => {
    expect(resolveImageRef(page, 'shots/a%20b.png')).toEqual({ file: path.join(work, 'plan', 'shots', 'a b.png') });
    expect(resolveImageRef(page, 'data:image/png;base64,AA')).toMatchObject({ refused: expect.any(String) });
    expect(resolveImageRef(page, '#x')).toMatchObject({ refused: expect.any(String) });
    expect(resolveImageRef(page, '//host/a.png')).toMatchObject({ refused: expect.any(String) });
  });
});
