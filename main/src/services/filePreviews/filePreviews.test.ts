import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotDocument } from '../../../../shared/types/autopilot';
import { createFilePreviews } from './filePreviews';

/** A PNG's header: all that is read before its pixels are. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(26);
  header.writeUInt32BE(0x89504e47, 0);
  header.write('IHDR', 12, 'latin1');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

describe('createFilePreviews', () => {
  let root: string;
  const draw = vi.fn(async (html: string, dark: boolean): Promise<Buffer | undefined> => Buffer.from(`${dark ? 'dark' : 'light'} ${html}`));
  const shrink = vi.fn(async (_bytes: Buffer, _type: string, size: { width: number }): Promise<{ bytes: Buffer; type: string } | undefined> => ({ bytes: Buffer.from(`was ${size.width} wide`), type: 'image/jpeg' }));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-previews-'));
    draw.mockClear();
    shrink.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(name: string, data: string | Buffer): string {
    const file = path.join(root, name);
    fs.writeFileSync(file, data);
    return file;
  }
  const read = (file: string, type?: string) => async (): Promise<AutopilotDocument> => {
    const bytes = fs.readFileSync(file);
    return type ? { kind: 'image', path: file, dataUrl: `data:${type};base64,${bytes.toString('base64')}` } : { kind: 'html', url: '', path: file, html: bytes.toString() };
  };
  const decoded = (preview: { kind: string; dataUrl?: string }) => Buffer.from(preview.dataUrl?.split(',')[1] ?? '', 'base64').toString();

  it('draws a page once, again for the other theme, and again when its file changes', async () => {
    const previews = createFilePreviews({ draw, shrink });
    const file = write('plan.html', '<h1>One</h1>');
    expect(decoded(await previews(file, read(file), false))).toBe('light <h1>One</h1>');
    await previews(file, read(file), false);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(decoded(await previews(file, read(file), true))).toBe('dark <h1>One</h1>');
    write('plan.html', '<h1>Two</h1>');
    expect(decoded(await previews(file, read(file), false))).toBe('light <h1>Two</h1>');
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it('shrinks a PNG, and draws the images it can\'t shrink', async () => {
    const previews = createFilePreviews({ draw, shrink });
    const wide = write('wide.png', png(3000, 1500));
    expect(decoded(await previews(wide, read(wide, 'image/png'), false))).toBe('was 3000 wide');
    expect(draw).not.toHaveBeenCalled();
    for (const [name, type, data] of [['tall.png', 'image/png', png(1200, 9000)], ['logo.svg', 'image/svg+xml', '<svg/>']] as const) {
      const file = write(name, data);
      expect(decoded(await previews(file, read(file, type), false))).toContain(`url("data:${type};base64,`);
    }
    shrink.mockResolvedValueOnce(undefined);
    const failed = write('failed.png', png(3000, 1501));
    expect(decoded(await previews(failed, read(failed, 'image/png'), false))).toContain('url("data:');
  });

  it('decodes neither a broken image nor one with too many pixels', async () => {
    const previews = createFilePreviews({ draw, shrink });
    for (const [name, data] of [['broken.png', 'not a picture'], ['empty.png', ''], ['zero.png', png(0, 10)], ['huge.png', png(30_000, 30_000)]] as const) {
      const file = write(name, data);
      expect(await previews(file, read(file, 'image/png'), false), name).toEqual({ kind: 'none' });
    }
    expect(shrink).not.toHaveBeenCalled();
    expect(draw).not.toHaveBeenCalled();
  });

  it('reads no file of a kind without a preview, and gives none for what the read refuses', async () => {
    const previews = createFilePreviews({ draw, shrink });
    const missing = vi.fn(async (): Promise<AutopilotDocument> => ({ kind: 'missing', path: '', message: 'too large' }));
    for (const name of ['notes.md', 'report.pdf', 'clip.mp4']) expect(await previews(write(name, 'x'), missing, false)).toEqual({ kind: 'none' });
    expect(missing).not.toHaveBeenCalled();
    expect(await previews(write('big.html', 'x'), missing, false)).toEqual({ kind: 'none' });
    expect(await previews(path.join(root, 'gone.html'), missing, false)).toEqual({ kind: 'none' });
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it('sends no picture over 200 KB, and tries a file that gave none again after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const previews = createFilePreviews({ draw, shrink });
    const file = write('plan.html', '<h1>One</h1>');
    draw.mockResolvedValueOnce(Buffer.alloc(200 * 1024 + 1));
    expect(await previews(file, read(file), false)).toEqual({ kind: 'none' });
    expect(await previews(file, read(file), false)).toEqual({ kind: 'none' });
    expect(draw).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect((await previews(file, read(file), false)).kind).toBe('image');
  });

  it('keeps previews up to its limit, dropping the least recently used', async () => {
    draw.mockImplementation(async () => Buffer.alloc(750));
    // Each is 1,023 characters as a data URL.
    const previews = createFilePreviews({ draw, shrink, keptBytes: 2_100 });
    const [a, b, c] = ['a', 'b', 'c'].map(name => write(`${name}.html`, name));
    for (const file of [a, b, a, c]) await previews(file, read(file), false);
    expect(draw).toHaveBeenCalledTimes(3);
    await previews(a, read(a), false);
    expect(draw).toHaveBeenCalledTimes(3);
    await previews(b, read(b), false);
    expect(draw).toHaveBeenCalledTimes(4);
  });

  it('makes one at a time, answers busy in time, and keeps a late picture for the next ask', async () => {
    let finish: (picture: Buffer) => void = () => undefined;
    draw.mockImplementationOnce(() => new Promise<Buffer>(resolve => { finish = resolve; }));
    const previews = createFilePreviews({ draw, shrink, answerMs: 150 });
    const [slow, next] = ['slow', 'next'].map(name => write(`${name}.html`, name));
    const answers = await Promise.all([previews(slow, read(slow), false), previews(next, read(next), false)]);
    expect(answers).toEqual([{ kind: 'none', busy: true }, { kind: 'none', busy: true }]);
    expect(draw).toHaveBeenCalledTimes(1);
    finish(Buffer.from('late'));
    await vi.waitFor(async () => expect(decoded(await previews(slow, read(slow), false))).toBe('late'));
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('answers busy for a file on a hung disk and goes on with the rest', async () => {
    const share = path.join(root, 'share');
    fs.mkdirSync(share);
    const hung = write(path.join('share', 'a.html'), 'a');
    const good = write('good.html', 'good');
    const real = fs.promises.stat.bind(fs.promises);
    let wake: () => void = () => undefined;
    const stat = vi.spyOn(fs.promises, 'stat').mockImplementation(async (file) => {
      if (String(file).startsWith(share)) await new Promise<void>(resolve => { wake = resolve; });
      return real(file);
    });
    try {
      const previews = createFilePreviews({ draw, shrink });
      const [first, second, rest] = await Promise.all([previews(hung, read(hung), false), previews(hung, read(hung), false), previews(good, read(good), false)]);
      expect([first, second]).toEqual([{ kind: 'none', busy: true }, { kind: 'none', busy: true }]);
      expect(rest.kind).toBe('image');
      expect(stat.mock.calls.filter(([file]) => String(file).startsWith(share))).toHaveLength(1);
    } finally {
      wake();
      stat.mockRestore();
    }
  }, 15_000);
});
