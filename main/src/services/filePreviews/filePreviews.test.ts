import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotDocument } from '../../../../shared/types/autopilot';
import { isTurned } from '../../../../shared/utils/imageSize';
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

it('knows a photo that its EXIF tag turns on its side', () => {
  const photo = (tiff: string) => {
    const tag = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tiff, 'hex')]);
    return Buffer.concat([Buffer.from('ffd8ffe000040000ffe1', 'hex'), Buffer.from([0, tag.length + 2]), tag, Buffer.from('ffda000800000000000000000000000000000000', 'hex')]);
  };
  expect(isTurned(photo('4d4d002a00000008000101120003000000010006000000000000'))).toBe(true);
  expect(isTurned(photo('49492a0008000000010012010300010000000800000000000000'))).toBe(true);
  // Upside down is still as wide; a cut-short tag, another format and no tag at all say nothing.
  expect(isTurned(photo('4d4d002a00000008000101120003000000010003000000000000'))).toBe(false);
  expect(isTurned(photo('4d4d002a00000008ffff'))).toBe(false);
  expect(isTurned(png(10, 10))).toBe(false);
  expect(isTurned(Buffer.from('ffd8', 'hex'))).toBe(false);
});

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

  it('draws no page or SVG that holds an image with too many pixels', async () => {
    const previews = createFilePreviews({ draw, shrink });
    const inline = (width: number) => `<svg><image href="data:image/png;base64,${png(width, width).toString('base64')}"/></svg>`;
    const nested = (width: number) => `<style>html{background:url(data:image/svg+xml;charset=utf-8;base64,${Buffer.from(inline(width)).toString('base64')})}</style>`;
    for (const [name, data, type] of [['page.html', inline(20_000)], ['logo.svg', inline(20_000), 'image/svg+xml'], ['nested.html', nested(20_000)]] as const) {
      const file = write(name, data);
      expect(await previews(file, read(file, type), false), name).toEqual({ kind: 'none' });
    }
    expect(draw).not.toHaveBeenCalled();
    const fine = write('fine.html', inline(2_000) + nested(2_000));
    expect((await previews(fine, read(fine), false)).kind).toBe('image');
  });

  it('checks a page crafted to be slow to search in no time', async () => {
    const previews = createFilePreviews({ draw, shrink });
    for (const part of ['data:image/a', 'data:image/a;', 'data:image/png;a=']) {
      const file = write('crafted.html', part.repeat(Math.ceil(1024 * 1024 / part.length)));
      const started = performance.now();
      await previews(file, read(file), false);
      // A few ms when bounded; minutes when not.
      expect(performance.now() - started, part).toBeLessThan(2_000);
    }
  });

  it('goes on with the other pages in a folder after one that is slow to read', async () => {
    const previews = createFilePreviews({ draw, shrink });
    const [slow, next] = ['slow', 'next'].map(name => write(`${name}.html`, name));
    let finish: () => void = () => undefined;
    const held = new Promise<void>(resolve => { finish = resolve; });
    expect(await previews(slow, async () => { await held; return read(slow)(); }, false)).toEqual({ kind: 'none', busy: true });
    expect((await previews(next, read(next), false)).kind).toBe('image');
    finish();
  }, 15_000);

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

  // The answer's timer is real; only the clock that sets each ask's deadline is held. The timer can fire a
  // millisecond before Date.now() reaches the deadline, so with a free clock whether 'next' still draws
  // once 'slow' finishes would depend on that moment.
  it('makes one at a time, answers busy in time, and keeps a late picture for the next ask', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let finish: (picture: Buffer) => void = () => undefined;
    draw.mockImplementationOnce(() => new Promise<Buffer>(resolve => { finish = resolve; }));
    const previews = createFilePreviews({ draw, shrink, answerMs: 150 });
    const [slow, next] = ['slow', 'next'].map(name => write(`${name}.html`, name));
    const answers = await Promise.all([previews(slow, read(slow), false), previews(next, read(next), false)]);
    expect(answers).toEqual([{ kind: 'none', busy: true }, { kind: 'none', busy: true }]);
    expect(draw).toHaveBeenCalledTimes(1);
    // 'next' gets its turn only now, well past its deadline: it is not drawn for an answer already given.
    vi.setSystemTime(Date.now() + 10_000);
    finish(Buffer.from('late'));
    await vi.waitFor(async () => expect(decoded(await previews(slow, read(slow), false))).toBe('late'));
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws a waiting page only once the page before it is finished', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const steps: string[] = [];
    let finish: (picture: Buffer) => void = () => undefined;
    draw.mockImplementationOnce(async (html) => {
      steps.push(`start ${html}`);
      const picture = await new Promise<Buffer>(resolve => { finish = resolve; });
      steps.push(`end ${html}`);
      return picture;
    }).mockImplementationOnce(async (html) => {
      steps.push(`start ${html}`);
      return Buffer.from(html);
    });
    const previews = createFilePreviews({ draw, shrink, answerMs: 150 });
    const [slow, next] = ['slow', 'next'].map(name => write(`${name}.html`, name));
    const answers = await Promise.all([previews(slow, read(slow), false), previews(next, read(next), false)]);
    expect(answers).toEqual([{ kind: 'none', busy: true }, { kind: 'none', busy: true }]);
    // The clock still before 'next''s deadline: its turn draws it, after 'slow', not beside it.
    finish(Buffer.from('late'));
    await vi.waitFor(async () => expect(decoded(await previews(next, read(next), false))).toBe('next'));
    expect(steps).toEqual(['start slow', 'end slow', 'start next']);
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
