import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { cachedPageCount, clearPageAssetCache, inlinePageAssets, pageRoot, type InlineOptions } from './inline';
import { descriptorStat, readServed } from './safeRead';
import { isThumbnailOf, nativeImageResizer, type ImageResizer, type NativeImageModule } from './resize';
import { assetWarnings, cardPageWarnings, pageAssetWarnings } from './warnings';
import { cssReferences } from './css';
import { decodeReferences, htmlParts, srcsetCandidates } from '../../../../shared/utils/html';
import { imageSize } from '../../../../shared/utils/imageSize';

// Every root here is passed explicitly (`scopes`): nothing walks up looking for .git, so the suite
// behaves the same when the temporary folder is itself inside a git worktree.
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-page-assets-')));
let count = 0;

/** A fresh folder: <work>/mock/ holds the page; <work>/current/ is a sibling folder. */
function workspace() {
  const work = path.join(base, `w${count++}`);
  const mock = path.join(work, 'mock');
  fs.mkdirSync(path.join(mock, 'shots'), { recursive: true });
  fs.mkdirSync(path.join(work, 'current'), { recursive: true });
  return { work, mock, page: path.join(mock, 'index.html') };
}

function write(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

/** A PNG header claiming width × height (enough for imageSize), padded to `bytes`. */
function pngHeader(width: number, height: number, bytes = 64): Buffer {
  const out = Buffer.alloc(bytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(out);
  out.write('IHDR', 12, 'latin1');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

const b64 = (data: string | Buffer) => Buffer.from(data).toString('base64');
const noResize: ImageResizer = async () => null;
const inline = (html: string, page: string, options: InlineOptions = {}) => inlinePageAssets(html, page, { resize: noResize, noCache: true, ...options });

beforeEach(() => clearPageAssetCache());
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe('inlinePageAssets', () => {
  it('inlines img, srcset, poster, a linked stylesheet with url() and a conditional @import, inline styles and fonts', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A-PNG');
    write(path.join(mock, 'shots/a@2x.png'), 'A2-PNG');
    write(path.join(mock, 'poster.jpg'), 'POSTER');
    write(path.join(mock, 'css/style.css'), '@import url("more.css") screen and (min-width: 1px);\nbody{background:url(../shots/a.png)}');
    write(path.join(mock, 'css/more.css'), '@font-face{font-family:x;src:url("../fonts/x.woff2") format("woff2")}');
    write(path.join(mock, 'fonts/x.woff2'), 'FONT');
    write(path.join(work, 'current/b.png'), 'B-PNG');
    const html = `<!doctype html><html><head><link rel="stylesheet" href="css/style.css" media="screen"><style>.h{background-image:url('../current/b.png')}</style></head><body>
<img src="shots/a.png?v=2" srcset="shots/a.png 1x, shots/a@2x.png 2x" alt="a">
<div style="background:url(&quot;shots/a.png&quot;)"></div>
<video poster="poster.jpg"></video>
<img src='../current/b.png'>
</body></html>`;
    const result = await inline(html, page, { scopes: [work] });
    expect(result.omitted).toEqual([]);
    const out = result.html;
    const a = `data:image/png;base64,${b64('A-PNG')}`;
    expect(out).toContain(`<img src="${a}" srcset="${a} 1x, data:image/png;base64,${b64('A2-PNG')} 2x" alt="a">`);
    expect(out).toContain(`style="background:url(${a})"`);
    expect(out).toContain(`poster="data:image/jpeg;base64,${b64('POSTER')}"`);
    expect(out).toContain(`<img src="data:image/png;base64,${b64('B-PNG')}">`);
    expect(out).toContain(`.h{background-image:url(data:image/png;base64,${b64('B-PNG')})}`);
    // The stylesheet is a <style media> now; its @import keeps its condition; its url()s resolve from its own URL.
    expect(out).not.toContain('<link');
    expect(out).toContain(`<style media="screen">@media screen and (min-width: 1px){@font-face{font-family:x;src:url(data:font/woff2;base64,${b64('FONT')}) format("woff2")}}`);
    expect(out).toContain(`body{background:url(${a})}</style>`);
  });

  it('leaves http(s), protocol-relative, data:, # and script, comment, textarea and title text alone, and lists the remote ones', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'app.js'), 'alert(1)');
    write(path.join(mock, 'shots/a.png'), 'A');
    const html = '<title><img src="shots/a.png"></title><img src="https://example.com/x.png"><img src="//cdn.example.com/y.png"><img src="data:image/png;base64,AAAA"><a href="#top">x</a><script src="app.js"></script><script>var s = "<img src=\\"shots/a.png\\">";</script><!-- <img src="shots/a.png"> --><textarea><img src="shots/a.png"></textarea>';
    const result = await inline(html, page);
    expect(result.html).toBe(html);
    expect(result.remote).toEqual(['https://example.com/x.png', '//cdn.example.com/y.png']);
  });

  it('refuses traversal outside the root, a symlink out of it, and absolute or file:// paths outside it, naming each reason', async () => {
    const { work, mock, page } = workspace();
    const secret = path.join(base, `secret${count++}`);
    write(path.join(secret, 'id.png'), 'SECRET');
    fs.symlinkSync(secret, path.join(mock, 'link'));
    fs.symlinkSync(path.join(secret, 'id.png'), path.join(mock, 'file-link.png'));
    const html = `<img src="../../../../../../etc/hosts.png"><img src="link/id.png"><img src="file-link.png"><img src="${pathToFileURL(path.join(secret, 'id.png')).href}"><img src="nope.png"><img src="shots">`;
    const result = await inline(html, page, { scopes: [work] });
    expect(result.html).toBe(html);
    expect(result.omitted).toEqual([
      { ref: '../../../../../../etc/hosts.png', reason: 'outside' },
      { ref: 'link/id.png', reason: 'outside' },
      { ref: 'file-link.png', reason: 'outside' },
      { ref: pathToFileURL(path.join(secret, 'id.png')).href, reason: 'outside' },
      { ref: 'nope.png', reason: 'missing' },
      { ref: 'shots', reason: 'not-file' },
    ]);
  });

  it('reads a stylesheet reference only when it lands on a .css file, never a config file it points at (#1905 review F-1)', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, '.env'), 'API_TOKEN=secret-value');
    write(path.join(mock, 'config.json'), '{"password":"hunter2"}');
    write(path.join(mock, 'Site.CSS'), 'body{color:red}');
    const html = '<link rel=stylesheet href=.env><style>@import "config.json";</style><link rel=stylesheet href=Site.CSS>';
    const result = await inline(html, page);
    expect(result.html).not.toContain('secret-value');
    expect(result.html).not.toContain('hunter2');
    expect(result.html).toContain('<style>body{color:red}</style>');
    expect(result.omitted).toContainEqual({ ref: '.env', reason: 'unknown-type' });
    expect(result.omitted).toContainEqual({ ref: 'config.json', reason: 'unknown-type' });
  });

  it('parses a srcset only as far as the reference cap, leaving the rest as written (#1905 review F-2)', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A-PNG');
    const rest = Array.from({ length: 6_000 }, (_, at) => `shots/n${at}.png ${at + 2}x`).join(', ');
    const html = `<img srcset="shots/a.png 1x, ${rest}">`;
    const result = await inline(html, page);
    expect(result.html).toContain(`<img srcset="data:image/png;base64,${b64('A-PNG')} 1x, `);
    // Everything past the cap is the page's own text, unparsed.
    expect(result.html).toContain('shots/n5999.png 6001x">');
    expect(result.omitted).toContainEqual({ ref: 'references past the first 5000', reason: 'cap' });
    const limited = srcsetCandidates('a.png 1x, b.png 2x, c.png 3x', 2);
    expect(limited.map(candidate => candidate.url)).toEqual(['a.png', 'b.png']);
    expect('a.png 1x, b.png 2x, c.png 3x'.slice(limited.restAt)).toBe('c.png 3x');
  });

  it('serializes safely: a closing style tag in a stylesheet cannot end the element, and rewritten attributes are quoted and escaped', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'x.css'), 'a::after{content:"</style><script>alert(1)</script>"}');
    write(path.join(mock, 'shots/a b.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const html = `<link rel=stylesheet href=x.css><img src=shots/a%20b.svg#v"x alt=y><div style='background:url("shots/a b.svg")'></div>`;
    const out = (await inline(html, page)).html;
    expect(out).toContain('<style>a::after{content:"<\\/style><script>alert(1)</script>"}</style>');
    expect(out.match(/<\/style/gi)).toHaveLength(1);
    const svg = `data:image/svg+xml;base64,${b64('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;
    // The fragment is kept (an SVG view), escaped as the double-quoted attribute it is now.
    expect(out).toContain(`<img src="${svg}#v%22x" alt=y>`);
    expect(out).toContain(`<div style="background:url(${svg})"></div>`);
  });

  it('reads references as a browser does: entities, srcset with commas, fragments, a base href, and leaves unknown entities and Windows paths as written', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/a&b.png'), 'AB');
    write(path.join(mock, 'shots/c,d.png'), 'CD');
    write(path.join(mock, 'sub/icons.svg'), '<svg/>');
    const html = '<base href="sub/"><img src="../shots/a&amp;b.png"><img srcset="../shots/c,d.png 1x,../shots/a&amp;b.png 2x"><img src="icons.svg#home"><img src="../shots/a&bogus;.png"><img src="C:\\shots\\x.png"><img src="\\\\server\\share\\x.png">';
    const result = await inline(html, page);
    expect(result.html).toContain(`<img src="data:image/png;base64,${b64('AB')}">`);
    expect(result.html).toContain(`<img srcset="data:image/png;base64,${b64('CD')} 1x, data:image/png;base64,${b64('AB')} 2x">`);
    expect(result.html).toContain(`<img src="data:image/svg+xml;base64,${b64('<svg/>')}#home">`);
    expect(result.html).toContain('<img src="../shots/a&bogus;.png">');
    expect(result.omitted).toEqual(expect.arrayContaining([{ ref: 'src="../shots/a&bogus;.png"', reason: 'unparsed' }, { ref: '\\\\server\\share\\x.png', reason: 'network-path' }]));
    if (process.platform !== 'win32') expect(result.omitted).toContainEqual({ ref: 'C:\\shots\\x.png', reason: 'drive-path' });
  });

  it('parses CSS in context: comments and strings are not references, and an import cycle stops', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    write(path.join(mock, 'a.css'), '@import "b.css";/* url(shots/a.png) */.x{content:"url(shots/a.png)";background:url(shots/a.png)}');
    write(path.join(mock, 'b.css'), '@import url(a.css);.y{}');
    const result = await inline('<link rel="stylesheet" href="a.css">', page);
    expect(result.html).toBe(`<style>.y{}/* url(shots/a.png) */.x{content:"url(shots/a.png)";background:url(data:image/png;base64,${b64('A')})}</style>`.replace('.y{}', '@import url(a.css);.y{}'));
    expect(result.omitted).toEqual([{ ref: 'a.css', reason: 'cycle' }]);
  });

  it('resolves an imported sheet through a link from its logical URL, but authorizes its real path', async () => {
    const { work, mock, page } = workspace();
    write(path.join(work, 'shared/theme/t.css'), '.t{background:url(../bg.png)}');
    write(path.join(work, 'shared/bg.png'), 'SHARED-BG');
    write(path.join(mock, 'bg.png'), 'MOCK-BG');
    fs.symlinkSync(path.join(work, 'shared/theme'), path.join(mock, 'theme'));
    // Logical: mock/theme/t.css, so ../bg.png is mock/bg.png, as a browser loading the file: URL reads it.
    const result = await inline('<link rel="stylesheet" href="theme/t.css">', page, { scopes: [work] });
    expect(result.html).toBe(`<style>.t{background:url(data:image/png;base64,${b64('MOCK-BG')})}</style>`);
    // Without the worktree, the linked sheet's real path is outside the page folder.
    const narrow = await inline('<link rel="stylesheet" href="theme/t.css">', page);
    expect(narrow.omitted).toEqual([{ ref: 'theme/t.css', reason: 'outside' }]);
  });

  it('reads nothing past what it checked: a file that grows, a folder swapped for a link, a FIFO', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    write(path.join(mock, 'shots/b.png'), 'B');
    const grow = await inline('<img src="shots/a.png">', page, { scopes: [work], hooks: { beforeRead: (file) => fs.appendFileSync(file, 'MORE') } });
    expect(grow.placeholders).toEqual([{ ref: 'shots/a.png', reason: 'changed', bytes: 1 }]);
    expect(grow.html).not.toContain(b64('AMORE'));

    const secret = path.join(base, `secret${count++}`);
    write(path.join(secret, 'b.png'), 'SECRET');
    const swap = await inline('<img src="shots/b.png">', page, {
      scopes: [work],
      hooks: { beforeOpen: () => { fs.renameSync(path.join(mock, 'shots'), path.join(mock, 'old-shots')); fs.symlinkSync(secret, path.join(mock, 'shots')); } },
    });
    expect(swap.placeholders).toEqual([{ ref: 'shots/b.png', reason: 'changed', bytes: 1 }]);
    expect(swap.html).not.toContain(b64('SECRET'));

    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [path.join(mock, 'pipe.png')]);
      const fifo = await inline('<img src="pipe.png">', page, { scopes: [work] });
      expect(fifo.omitted).toEqual([{ ref: 'pipe.png', reason: 'not-file' }]);
    }
  });

  it('a cached page is checked again: a retargeted link, a skipped file that appears, an edited file', async () => {
    const { work, mock, page } = workspace();
    const secret = path.join(base, `secret${count++}`);
    write(path.join(secret, 'x.png'), 'SECRET');
    write(path.join(mock, 'shots/real.png'), 'REAL');
    fs.symlinkSync(path.join(mock, 'shots/real.png'), path.join(mock, 'alias.png'));
    const html = '<img src="alias.png"><img src="shots/real.png"><img src="later.png">';
    const options = { scopes: [work], resize: noResize };
    const first = await inlinePageAssets(html, page, options);
    expect(first.omitted).toEqual([{ ref: 'later.png', reason: 'missing' }]);
    expect(first.html.split(b64('REAL')).length - 1).toBe(2);
    // The alias now points outside the root.
    fs.unlinkSync(path.join(mock, 'alias.png'));
    fs.symlinkSync(path.join(secret, 'x.png'), path.join(mock, 'alias.png'));
    const second = await inlinePageAssets(html, page, options);
    expect(second.html).not.toContain(b64('SECRET'));
    expect(second.omitted).toContainEqual({ ref: 'alias.png', reason: 'outside' });
    // A skipped reference becomes a file.
    write(path.join(mock, 'later.png'), 'LATER');
    expect((await inlinePageAssets(html, page, options)).html).toContain(b64('LATER'));
    // An edited file.
    write(path.join(mock, 'shots/real.png'), 'EDITED');
    expect((await inlinePageAssets(html, page, options)).html).toContain(b64('EDITED'));
  });
});

// T-181 review 2, blocker 1: the bytes read are the file that was checked.
describe('reads bound to the checked file', () => {
  it('refuses a regular file put in its place, or its folder replaced by another real folder, before reading it', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    write(path.join(mock, 'shots/b.png'), 'B');
    // A different regular file renamed over the checked one between the probe and the open.
    const swapped = await inline('<img src="shots/a.png">', page, {
      scopes: [work],
      hooks: { beforeOpen: (file) => { write(`${file}.new`, 'EVIL'); fs.renameSync(`${file}.new`, file); } },
    });
    expect(swapped.placeholders).toEqual([{ ref: 'shots/a.png', reason: 'changed', bytes: 1 }]);
    expect(swapped.html).not.toContain(b64('EVIL'));
    // The folder moved away and a new real folder (no link) with a file of the same name put there.
    const moved = await inline('<img src="shots/b.png">', page, {
      scopes: [work],
      hooks: { beforeOpen: () => { fs.renameSync(path.join(mock, 'shots'), path.join(mock, 'gone')); write(path.join(mock, 'shots/b.png'), 'C'); } },
    });
    expect(moved.placeholders).toEqual([{ ref: 'shots/b.png', reason: 'changed', bytes: 1 }]);
    expect(moved.html).not.toContain(b64('C'));
  });

  it('serves a top-level page through the same reader: regular, bounded, the file checked', async () => {
    const { mock } = workspace();
    write(path.join(mock, 'page.html'), '<p>x</p>');
    expect(await readServed(path.join(mock, 'page.html'), 100)).toEqual({ bytes: Buffer.from('<p>x</p>') });
    expect(await readServed(path.join(mock, 'page.html'), 4)).toEqual({ refused: 'too-large' });
    expect(await readServed(path.join(mock, 'page.html'), 100, { beforeOpen: (file) => { write(`${file}.new`, '<p>other</p>'); fs.renameSync(`${file}.new`, file); } })).toEqual({ refused: 'changed' });
    expect(await readServed(mock, 100)).toEqual({ refused: 'not-file' });
    expect(await readServed(path.join(mock, 'none.html'), 100)).toEqual({ refused: 'missing' });
  });
});

// T-181 review 3: the open file is bound to the probe to the nanosecond, and a failed stat is a refusal.
describe('reads bound to the checked file, to the nanosecond', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('refuses an open file whose modification or change time differs by a nanosecond from the probe', async () => {
    const { mock } = workspace();
    const file = path.join(mock, 'page.html');
    write(file, '<p>one</p>');
    // Injected: the same file, size and identity, one time off by 1 ns (a rewrite within one tick).
    for (const shift of [{ mtimeNs: 1n }, { ctimeNs: 1n }]) {
      const real = descriptorStat.of;
      const stat = vi.spyOn(descriptorStat, 'of').mockImplementation(async (handle) => {
        const found = await real(handle);
        // SAFETY: the copy keeps BigIntStats' prototype (isFile and the rest); only one time moves.
        const moved = Object.assign(Object.create(Object.getPrototypeOf(found)) as fs.BigIntStats, found);
        if ('mtimeNs' in shift) moved.mtimeNs = found.mtimeNs + shift.mtimeNs;
        else moved.ctimeNs = found.ctimeNs + shift.ctimeNs;
        return moved;
      });
      expect(await readServed(file, 100)).toEqual({ refused: 'changed' });
      stat.mockRestore();
    }
    expect(await readServed(file, 100)).toEqual({ bytes: Buffer.from('<p>one</p>') });
  });

  // Windows moves a file's change time on the system clock's tick (~15 ms), so a rewrite within
  // one tick isn't seen there by any stat: this is the real-disk case where the platform keeps it.
  it.skipIf(process.platform === 'win32')('refuses a same-size rewrite on disk that puts the modification time back', async () => {
    const { mock } = workspace();
    const file = path.join(mock, 'page.html');
    write(file, '<p>one</p>');
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    const rewrite = (target: string) => {
      fs.writeFileSync(target, '<p>two</p>');
      fs.utimesSync(target, 1_700_000_000, 1_700_000_000);
    };
    expect(await readServed(file, 100, { beforeOpen: rewrite })).toEqual({ refused: 'changed' });
    expect(await readServed(file, 100, { beforeRead: rewrite })).toEqual({ refused: 'changed' });
    expect(await readServed(file, 100)).toEqual({ bytes: Buffer.from('<p>two</p>') });
  });

  it('refuses, never throws, when the open file can\'t be stat\'ed or read', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'page.html'), '<p>x</p>');
    write(path.join(mock, 'shots/a.png'), 'A');
    const stat = vi.spyOn(descriptorStat, 'of').mockRejectedValue(Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' }));
    expect(await readServed(path.join(mock, 'page.html'), 100)).toEqual({ refused: 'changed' });
    const result = await inline('<img src="shots/a.png">', page);
    expect(result.placeholders).toEqual([{ ref: 'shots/a.png', reason: 'changed', bytes: 1 }]);
    stat.mockRestore();
    expect(await readServed(path.join(mock, 'page.html'), 100)).toEqual({ bytes: Buffer.from('<p>x</p>') });
  });
});

// T-181 review 3: admission is bounded, a failed pass gives its turn back, and nothing waits forever on a thumbnail.
describe('admission', () => {
  it('gives a turn back when a pass fails', async () => {
    const pages = Array.from({ length: 4 }, () => workspace());
    for (const { mock } of pages) write(path.join(mock, 'shots/a.png'), 'A');
    const failing = { beforeOpen: () => { throw new Error('disk gone'); } };
    for (const { page } of pages.slice(0, 3)) {
      await expect(inlinePageAssets('<img src="shots/a.png">', page, { resize: noResize, noCache: true, hooks: failing })).rejects.toThrow('disk gone');
    }
    // Had the failures kept their turns, this would wait forever.
    const ok = await inlinePageAssets('<img src="shots/a.png">', pages[3].page, { resize: noResize, noCache: true });
    expect(ok.html).toContain(b64('A'));
  });

  it('sends a page as written, with a warning, once two passes run and eight wait', async () => {
    const pages = Array.from({ length: 11 }, () => workspace());
    for (const { mock } of pages) write(path.join(mock, 'shots/a.png'), 'A');
    const releases: Array<() => void> = [];
    const hooks = { beforeRead: () => new Promise<void>(resolve => releases.push(resolve)) };
    const passes = pages.slice(0, 10).map(({ page }) => inlinePageAssets('<img src="shots/a.png">', page, { resize: noResize, noCache: true, hooks }));
    await expect.poll(() => releases.length).toBe(2);
    // Two running, eight waiting: the eleventh doesn't wait.
    const overflow = await inlinePageAssets('<img src="shots/a.png">', pages[10].page, { resize: noResize, hooks });
    expect(overflow).toMatchObject({ html: '<img src="shots/a.png">', busy: true });
    expect(cachedPageCount()).toBe(0);
    expect(assetWarnings('index.html', overflow, 'link')).toEqual([expect.stringMatching(/^Pane was busy reading other pages, so index\.html wasn't checked/)]);
    for (let released = 0; released < 10; released++) {
      await expect.poll(() => releases.length).toBeGreaterThan(0);
      releases.shift()?.();
    }
    for (const result of await Promise.all(passes)) expect(result.html).toContain(b64('A'));
  });

  // T-181 review 4: the host answers inside the viewer's 10 s, within one budget for the whole request.
  it('answers inside its time with a slow downscale: what is done inline, the rest a labelled placeholder, nothing cached', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    write(path.join(mock, 'shots/wide.png'), pngHeader(3200, 1000, 3000));
    // A thumbnailer that would answer long after the viewer gave up.
    const slow: ImageResizer = () => new Promise(resolve => setTimeout(() => resolve({ bytes: Buffer.from('LATE'), type: 'image/jpeg' }), 5_000).unref());
    const started = Date.now();
    const result = await inlinePageAssets('<img src="shots/a.png"><img src="shots/wide.png">', page, { scopes: [work], budget: 2000, resize: slow, timeBudgetMs: 200, machine: 'mini' });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.html).toContain(b64('A'));
    expect(result.placeholders).toEqual([{ ref: 'shots/wide.png', reason: 'time', bytes: 3000 }]);
    expect(Buffer.from(result.html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1] ?? '', 'base64').toString()).toContain('reopen the page in a moment');
    expect(assetWarnings('index.html', result, 'link')).toEqual([expect.stringMatching(/shots\/wide\.png shows as a placeholder on another machine: Pane couldn't make each smaller in the time/)]);
    expect(cachedPageCount()).toBe(0);
  });

  it('answers inside its time from a backed-up queue: the page as written, a warning, nothing cached', async () => {
    const pages = Array.from({ length: 3 }, () => workspace());
    for (const { mock } of pages) write(path.join(mock, 'shots/a.png'), 'A');
    const releases: Array<() => void> = [];
    const hooks = { beforeRead: () => new Promise<void>(resolve => releases.push(resolve)) };
    const running = pages.slice(0, 2).map(({ page }) => inlinePageAssets('<img src="shots/a.png">', page, { resize: noResize, noCache: true, hooks }));
    await expect.poll(() => releases.length).toBe(2);
    const started = Date.now();
    const waited = await inlinePageAssets('<img src="shots/a.png">', pages[2].page, { resize: noResize, timeBudgetMs: 200 });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(waited).toMatchObject({ html: '<img src="shots/a.png">', busy: true });
    expect(cachedPageCount()).toBe(0);
    for (const release of releases.splice(0)) release();
    await Promise.all(running);
    // The request that gave up left the queue: the next one gets a turn.
    expect((await inlinePageAssets('<img src="shots/a.png">', pages[2].page, { resize: noResize })).html).toContain(b64('A'));
  });

  it('decodes here when the system thumbnailer never answers', async () => {
    const image = (width: number) => ({
      isEmpty: () => false,
      getSize: () => ({ width, height: width }),
      resize: ({ width: to }: { width: number }) => image(to),
      toPNG: () => Buffer.alloc(width),
      toJPEG: () => Buffer.alloc(width * 2),
    });
    const native: NativeImageModule = { createFromBuffer: () => image(3200), createThumbnailFromPath: () => new Promise(() => undefined) };
    const resize = nativeImageResizer({ native, thumbnails: true, thumbnailTimeoutMs: 50 });
    expect(await resize(pngHeader(3200, 3200), 'image/png', 1600)).toEqual({ bytes: Buffer.alloc(1600), type: 'image/png' });
  });

  it.each([
    ['a wide picture', [3200, 1800], [1024, 1024], 'decoded'],
    ['a square picture', [2000, 2000], [1024, 1024], 'decoded'],
    ['a wide picture', [3200, 1800], [1600, 900], 'thumbnail'],
  ] as const)('given %s of %j and a thumbnail of %j, sends the %s one', async (_name, [width, height], [madeWidth, madeHeight], sent) => {
    const image = (size: { width: number; height: number }, png: Buffer) => ({
      isEmpty: () => false,
      getSize: () => size,
      resize: () => image({ width: 1600, height: 900 }, Buffer.from('decoded')),
      toPNG: () => png,
      toJPEG: () => Buffer.alloc(1_000),
    });
    const thumbnail = pngHeader(madeWidth, madeHeight);
    // As on macOS, the thumbnail says it has the size that was asked for, whatever its pixels are.
    const native: NativeImageModule = { createFromBuffer: () => image({ width, height }, Buffer.alloc(0)), createThumbnailFromPath: async (_file, box) => image(box, thumbnail) };
    const resized = await nativeImageResizer({ native, thumbnails: true })(pngHeader(width, height), 'image/png', 1600);
    expect(resized?.bytes).toEqual(sent === 'thumbnail' ? thumbnail : Buffer.from('decoded'));
  });

  it('knows a thumbnail of a picture by its shape, as the picture is shown', () => {
    expect(isThumbnailOf(pngHeader(1366, 768), pngHeader(3200, 1800))).toBe(true);
    expect(isThumbnailOf(pngHeader(512, 512), pngHeader(3200, 1800))).toBe(false);
    // A JPEG stored 3200 × 1800 that its EXIF tag turns on its side.
    const turned = Buffer.from('ffd8ffe100224578696600004d4d002a00000008000101120003000000010006000000000000ffc000110807080c8003012200021101031101', 'hex');
    turned.writeUInt16BE(1800, turned.indexOf('ffc0', 0, 'hex') + 5);
    turned.writeUInt16BE(3200, turned.indexOf('ffc0', 0, 'hex') + 7);
    expect(imageSize(turned)).toEqual({ width: 3200, height: 1800 });
    expect(isThumbnailOf(pngHeader(768, 1366), turned)).toBe(true);
    expect(isThumbnailOf(pngHeader(1366, 768), turned)).toBe(false);
  });

  it('reads at most its tags, keeping only those that can name a file', () => {
    const scan = htmlParts('<p><img src=a.png><b><img src=b.png>', 3);
    expect(scan.truncated).toBe(true);
    expect(scan.parts.map(part => part.kind === 'tag' && part.name)).toEqual(['img']);
  });
});

// T-181 review 2, blocker 2: every kind of work a page can ask for has a bound.
describe('bounded work', () => {
  it('reads malformed CSS in linear time: each failed @import is skipped once', () => {
    const rules = '@import "a.css" screen and (x\n'.repeat(20_000);
    const started = Date.now();
    const scan = cssReferences(`${rules}{}`);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(scan.references).toEqual([]);
    const capped = cssReferences(`.a{background:url(x.png)}`.repeat(1000), 50);
    expect(capped.truncated).toBe(true);
    expect(capped.tokens).toBe(50);
  });

  it('leaves an @import the token cap cuts through as written, never reading to the end of the text', () => {
    // at-keyword, space, string, space, `screen`: the cap falls inside the import's conditions.
    const source = '@import "a.css" screen and (min-width: 100px);.b{background:url(b.png)}';
    const cut = cssReferences(source, 5);
    expect(cut).toEqual({ references: [], tokens: 5, truncated: true });
    // With room for the whole rule, the same import is read with its conditions.
    expect(cssReferences(source).references[0]).toMatchObject({ kind: 'import', value: 'a.css', end: source.indexOf(';') + 1, conditions: { media: 'screen and (min-width: 100px)' } });
  });

  it('caps the references, probes and remote names one page makes, whether repeated or distinct', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    const repeated = await inline('<img src="shots/a.png">'.repeat(4000), page);
    expect(repeated.html.split(b64('A')).length - 1).toBe(4000);
    const started = Date.now();
    const distinct = await inline(Array.from({ length: 6000 }, (_, index) => `<img src="gone${index}.png"><img src="https://x.test/${index}.png">`).join(''), page);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(distinct.omitted).toContainEqual({ ref: 'references past the first 5000', reason: 'cap' });
    expect(distinct.omitted).toContainEqual({ ref: 'files past the first 1000 looked at', reason: 'cap' });
    expect(distinct.remote).toHaveLength(50);
    expect(distinct.remoteMore).toBeGreaterThan(0);
  });

  it('runs at most two cold passes at once, however many distinct pages are asked for', async () => {
    const pages = Array.from({ length: 6 }, () => workspace());
    for (const { mock } of pages) write(path.join(mock, 'shots/a.png'), 'A');
    let active = 0;
    let most = 0;
    const releases: Array<() => void> = [];
    const hooks = {
      beforeRead: async () => {
        active++;
        most = Math.max(most, active);
        await new Promise<void>(resolve => releases.push(resolve));
        active--;
      },
    };
    const passes = pages.map(({ page }) => inlinePageAssets('<img src="shots/a.png">', page, { resize: noResize, hooks }));
    for (let round = 0; round < 6; round++) {
      await expect.poll(() => releases.length).toBeGreaterThan(0);
      releases.shift()?.();
    }
    await Promise.all(passes);
    expect(most).toBe(2);
  });
});

// T-181 review 2: the cache validates and rebuilds in one operation per key, and keeps no refusal.
describe('the cache', () => {
  it('shares one validate-or-rebuild between concurrent calls, and writes one entry', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    const options = { scopes: [work], resize: noResize };
    await inlinePageAssets('<img src="shots/a.png">', page, options);
    write(path.join(mock, 'shots/a.png'), 'EDITED');
    const [one, two] = await Promise.all([inlinePageAssets('<img src="shots/a.png">', page, options), inlinePageAssets('<img src="shots/a.png">', page, options)]);
    expect(one).toBe(two);
    expect(one.html).toContain(b64('EDITED'));
    expect(cachedPageCount()).toBe(1);
  });

  it('does not keep a result a refused read changed: the next view reads again', async () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    let interfere = true;
    const hooks = { beforeRead: (file: string) => { if (interfere) fs.appendFileSync(file, 'X'); } };
    const first = await inlinePageAssets('<img src="shots/a.png">', page, { scopes: [work], resize: noResize, hooks });
    expect(first.placeholders).toEqual([{ ref: 'shots/a.png', reason: 'changed', bytes: 1 }]);
    expect(cachedPageCount()).toBe(0);
    interfere = false;
    const second = await inlinePageAssets('<img src="shots/a.png">', page, { scopes: [work], resize: noResize, hooks });
    expect(second.placeholders).toEqual([]);
    expect(second.html).toContain(b64('AX'));
  });
});

describe('the page budget', () => {
  it('leaves out a stylesheet too large for the page alone, says so, and keeps inlining the rest', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'huge.css'), `.x{content:"${'a'.repeat(4000)}"}`);
    write(path.join(mock, 'small.css'), '.s{}');
    write(path.join(mock, 'shots/a.png'), 'A');
    const html = '<link rel="stylesheet" href="huge.css"><link rel="stylesheet" href="small.css"><img src="shots/a.png">';
    const result = await inline(html, page, { budget: 2000 });
    expect(result.omitted).toEqual([{ ref: 'huge.css', reason: 'stylesheet-over-budget' }]);
    expect(result.html).toBe(`<link rel="stylesheet" href="huge.css"><style>.s{}</style><img src="data:image/png;base64,${b64('A')}">`);
    expect(assetWarnings('index.html', result, 'link')).toEqual([expect.stringMatching(/^index\.html references huge\.css: a stylesheet that alone would pass/)]);
  });

  it('counts a stylesheet once per place it is used, downscales the heaviest images, then shows placeholders naming why', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/wide.png'), pngHeader(3200, 1000, 3000));
    write(path.join(mock, 'shots/also.png'), pngHeader(800, 600, 3000));
    write(path.join(mock, 'shots/many.png'), pngHeader(20000, 20000, 3000));
    const resize: ImageResizer = async () => ({ bytes: Buffer.from('SMALL'), type: 'image/jpeg' });
    const html = '<img src="shots/wide.png"><img src="shots/also.png"><img src="shots/many.png">';
    const result = await inline(html, page, { budget: 6000, resize, machine: 'mini' });
    expect(result.downscaled).toEqual(['shots/wide.png']);
    // Marked with the file the page used, so a screen can ask for the original (D-680); the others aren't.
    expect(result.html).toContain(`data:image/jpeg;base64,${b64('SMALL')}" data-pane-original="shots/wide.png"`);
    expect(result.html.match(/data-pane-original/g)).toHaveLength(1);
    expect(result.placeholders).toEqual(expect.arrayContaining([{ ref: 'shots/many.png', reason: 'pixel-limit', bytes: 3000 }]));
    expect(Buffer.byteLength(result.html)).toBeLessThanOrEqual(6000);
    expect(Buffer.from(result.html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1] ?? '', 'base64').toString()).toContain('open it on mini');
  });

  it('names a font left out for the budget, and a page that passes it even with placeholders', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'f.woff2'), Buffer.alloc(3000, 1));
    const dropped = await inline('<style>@font-face{font-family:x;src:url(f.woff2)}</style><p>x</p>', page, { budget: 1000 });
    expect(dropped.omitted).toEqual([{ ref: 'f.woff2', reason: 'page-budget' }]);
    expect(dropped.html).toContain('src:url(data:,)');
    expect(assetWarnings('index.html', dropped, 'link')).toEqual([expect.stringMatching(/f\.woff2: left out to keep the page under/)]);
    write(path.join(mock, 'shots/a.png'), 'A'.repeat(300));
    const fellBack = await inline(`<img src="shots/a.png">${'x'.repeat(900)}`, page, { budget: 1000 });
    expect(fellBack.fellBack).toBe(true);
    expect(assetWarnings('index.html', fellBack, 'link')).toEqual([expect.stringMatching(/even with its images as placeholders/)]);
  });

  it('caps the reasons it lists, then counts the rest', async () => {
    const { page } = workspace();
    const html = Array.from({ length: 60 }, (_, index) => `<img src="gone${index}.png">`).join('');
    const result = await inline(html, page);
    expect(result.omitted).toHaveLength(50);
    expect(result.omittedMore).toBe(10);
    expect(result.html).toBe(html);
  });
});

describe('browser parity', () => {
  it('ignores an @import after an ordinary rule, as a browser does', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'late.css'), '.late{}');
    write(path.join(mock, 'early.css'), '.early{}');
    const result = await inline('<style>@charset "utf-8";@layer base;@import "early.css";.a{}@import url(late.css);</style>', page);
    expect(result.html).toBe('<style>@charset "utf-8";@layer base;.early{}.a{}@import url(late.css);</style>');
    expect(result.omitted).toEqual([]);
  });

  it('never reads a srcset candidate a browser drops for bad descriptors', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A');
    const result = await inline('<img srcset="shots/a.png 1x, shots/b.png 2q, shots/c.png 100w 2x">', page);
    expect(result.html).toBe(`<img srcset="data:image/png;base64,${b64('A')} 1x, shots/b.png 2q, shots/c.png 100w 2x">`);
    expect(result.omitted).toEqual([]);
  });

  it('types one file by the name each reference uses', async () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'shots/pic.png'), 'P');
    fs.symlinkSync(path.join(mock, 'shots/pic.png'), path.join(mock, 'shots/pic.jpg'));
    const result = await inline('<img src="shots/pic.png"><img src="shots/pic.jpg">', page);
    expect(result.html).toBe(`<img src="data:image/png;base64,${b64('P')}"><img src="data:image/jpeg;base64,${b64('P')}">`);
  });
});

describe('pageRoot', () => {
  it("is the narrowest approval folder holding the page, else the page's own folder; never home or a disk's root", async () => {
    const { work, mock, page } = workspace();
    write(page, '<p>');
    const session = path.join(base, `sessions${count++}`, 'S-1');
    fs.mkdirSync(session, { recursive: true });
    expect(await pageRoot(page, [work, mock])).toBe(mock);
    expect(await pageRoot(page, [work])).toBe(work);
    // A sibling Session's folder, or a worktree that doesn't hold the page: the page's folder.
    expect(await pageRoot(page, [session])).toBe(mock);
    expect(await pageRoot(page, [os.homedir(), path.parse(page).root])).toBe(mock);
  });
});

describe('post-time warnings', () => {
  it('names each reference that will not show and why, for links and the Explainer page', async () => {
    const { work, mock } = workspace();
    const link = path.join(mock, 'mock.html');
    const summary = path.join(mock, 'summary.html');
    write(path.join(work, 'current/b.png'), 'B');
    write(link, '<img src="../current/b.png"><img src="gone.png">');
    write(summary, '<img src="https://example.com/x.png">');
    const narrow = await cardPageWarnings({ links: [{ label: 'Mock', path: link }] }, { summaryPage: summary });
    expect(narrow).toEqual([
      expect.stringMatching(/^mock\.html references \.\.\/current\/b\.png: outside .* Move it beside the page/),
      expect.stringMatching(/^mock\.html references gone\.png: not there/),
      expect.stringMatching(/^summary\.html is an Explainer page, which loads nothing from the network, so https:\/\/example\.com\/x\.png won't show/),
    ]);
    // With the worktree as the approval's folder, the sibling folder is fine; links the card had before aren't checked again.
    expect(await cardPageWarnings({ links: [{ label: 'Mock', path: link }] }, { scopes: [work] })).toEqual([expect.stringMatching(/gone\.png: not there/)]);
    expect(await cardPageWarnings({ links: [{ label: 'Mock', path: link }] }, { known: { links: [{ label: 'Mock', path: link }] } })).toEqual([]);
  });

  it('warns about a stylesheet left out of the page', async () => {
    const { mock } = workspace();
    const link = path.join(mock, 'big.html');
    write(path.join(mock, 'huge.css'), `.x{content:"${'a'.repeat(17 * 1024 * 1024)}"}`);
    write(link, '<link rel="stylesheet" href="huge.css">');
    expect(await pageAssetWarnings(link, 'link')).toEqual([expect.stringMatching(/huge\.css: over the size Pane sends for one file/)]);
  });
});

describe('parsers', () => {
  it('tokenizes CSS: url tokens, url() with strings, @import conditions, escapes, and not 5url(', () => {
    const refs = cssReferences('@import url("a.css") layer(x) supports(display:grid) print;@import \'b.css\';.a{background:url( c\\).png )}.b{width:5url(x)}.c{background-image:image-set("d.png" 1x)}/* url(e.png) */');
    expect(refs.references.map(ref => ref.kind === 'import' ? ['import', ref.value, ref.conditions] : ['url', ref.value])).toEqual([
      ['import', 'a.css', { layer: 'x', supports: 'display:grid', media: 'print' }],
      ['import', 'b.css', {}],
      ['url', 'c).png'],
      ['url', 'd.png'],
    ]);
  });

  it('decodes character references as the HTML parser does in an attribute', () => {
    expect(decodeReferences('a&amp;b&#x41;&#66;&lt')).toBe('a&bAB<');
    expect(decodeReferences('a&ampx=1')).toBe('a&ampx=1');
    expect(decodeReferences('&#128;')).toBe('\u20ac');
    expect(decodeReferences('&nosuch;')).toBeUndefined();
  });

  // CodeQL js/redos: a tag that never closes, with many repeated attribute starts, is read in one pass.
  it('reads a hostile unterminated tag in linear time', () => {
    const started = Date.now();
    expect(htmlParts(`<A!=${'!!='.repeat(50_000)}`).parts).toEqual([]);
    expect(htmlParts(`<A!${'!'.repeat(50_000)}`).parts).toEqual([]);
    // A tag naming no file (<p>) isn't kept.
    expect(htmlParts(`<img src=a.png ${'x '.repeat(50_000)}><p>`).parts).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('splits srcset candidates by the HTML rules', () => {
    expect(srcsetCandidates(' a.png 1x,b,c.png 2x , d.png')).toEqual([
      { url: 'a.png', descriptors: '1x' },
      { url: 'b,c.png', descriptors: '2x' },
      { url: 'd.png', descriptors: '' },
    ]);
  });

  it('reads PNG, GIF and JPEG sizes from their headers', () => {
    expect(imageSize(pngHeader(3200, 1000))).toEqual({ width: 3200, height: 1000 });
    const gif = Buffer.alloc(16);
    gif.write('GIF89a', 0, 'latin1');
    gif.writeUInt16LE(40, 6);
    gif.writeUInt16LE(30, 8);
    expect(imageSize(gif)).toEqual({ width: 40, height: 30 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 50, 0, 70, 3, 0, 0, 0, 0]);
    expect(imageSize(jpeg)).toEqual({ width: 70, height: 50 });
  });
});
