import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { clearPageAssetCache, inlinePageAssets, pageRoot, type InlineOptions } from './inline';
import type { ImageResizer } from './resize';
import { assetWarnings, cardPageWarnings, pageAssetWarnings } from './warnings';
import { cssReferences } from './css';
import { decodeReferences, htmlParts, srcsetCandidates } from './html';
import { imageSize } from './imageSize';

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
    expect(result.html).toContain(`data:image/jpeg;base64,${b64('SMALL')}`);
    expect(result.placeholders).toEqual(expect.arrayContaining([{ ref: 'shots/many.png', reason: 'pixel-limit', bytes: 3000 }]));
    expect(Buffer.byteLength(result.html)).toBeLessThanOrEqual(6000);
    expect(Buffer.from(result.html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1] ?? '', 'base64').toString()).toContain('open it on mini');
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
  it('names each reference that will not show and why, for links and the Summary page', async () => {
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
      expect.stringMatching(/^summary\.html is a Summary page, which loads nothing from the network, so https:\/\/example\.com\/x\.png won't show/),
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
    expect(refs.map(ref => ref.kind === 'import' ? ['import', ref.value, ref.conditions] : ['url', ref.value])).toEqual([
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
    expect(htmlParts(`<A!=${'!!='.repeat(50_000)}`)).toEqual([]);
    expect(htmlParts(`<A!${'!'.repeat(50_000)}`)).toEqual([]);
    expect(htmlParts(`<img src=a.png ${'x '.repeat(50_000)}><p>`)).toHaveLength(2);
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
