import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { clearPageAssetCache, inlinePageAssets, MAX_ASSETS, pageAssetWarnings, pageRoot, type ImageResizer } from './pageAssets';

const MiB = 1024 * 1024;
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

const b64 = (data: string | Buffer) => Buffer.from(data).toString('base64');
const noResize: ImageResizer = () => null;

beforeEach(() => clearPageAssetCache());
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe('inlinePageAssets', () => {
  it('inlines img, srcset, poster, a linked stylesheet with url() and @import, inline styles and fonts', () => {
    const { work, mock, page } = workspace();
    write(path.join(mock, 'shots/a.png'), 'A-PNG');
    write(path.join(mock, 'shots/a@2x.png'), 'A2-PNG');
    write(path.join(mock, 'poster.jpg'), 'POSTER');
    write(path.join(mock, 'css/style.css'), '@import "more.css";\nbody{background:url(../shots/a.png)}');
    write(path.join(mock, 'css/more.css'), '@font-face{font-family:x;src:url("../fonts/x.woff2") format("woff2")}');
    write(path.join(mock, 'fonts/x.woff2'), 'FONT');
    write(path.join(work, 'current/b.png'), 'B-PNG');
    const html = `<!doctype html><html><head><link rel="stylesheet" href="css/style.css"><style>.h{background-image:url('../current/b.png')}</style></head><body>
<img src="shots/a.png?v=2#frag" srcset="shots/a.png 1x, shots/a@2x.png 2x" alt="a">
<div style="background:url(&quot;shots/a.png&quot;)"></div>
<video poster="poster.jpg"></video>
<img src='../current/b.png'>
</body></html>`;
    const result = inlinePageAssets(html, page, { root: work, resize: noResize });
    expect(result.skipped).toEqual([]);
    const out = result.html;
    expect(out).toContain(`<img src="data:image/png;base64,${b64('A-PNG')}" srcset="data:image/png;base64,${b64('A-PNG')} 1x, data:image/png;base64,${b64('A2-PNG')} 2x" alt="a">`);
    expect(out).toContain(`style="background:url(data:image/png;base64,${b64('A-PNG')})"`);
    expect(out).toContain(`poster="data:image/jpeg;base64,${b64('POSTER')}"`);
    expect(out).toContain(`<img src='data:image/png;base64,${b64('B-PNG')}'>`);
    expect(out).toContain(`.h{background-image:url(data:image/png;base64,${b64('B-PNG')})}`);
    // The stylesheet is a <style> now, its @import is the imported sheet's text, and its url()s resolve from its own folder.
    expect(out).not.toContain('<link');
    expect(out).toContain(`<style>@font-face{font-family:x;src:url(data:font/woff2;base64,${b64('FONT')}) format("woff2")}`);
    expect(out).toContain(`body{background:url(data:image/png;base64,${b64('A-PNG')})}</style>`);
    expect(out).not.toContain('\u0000');
  });

  it('leaves http(s), protocol-relative, data:, # and <script src> alone, and lists the remote ones', () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'app.js'), 'alert(1)');
    write(path.join(mock, 'shots/a.png'), 'A');
    const html = '<img src="https://example.com/x.png"><img src="//cdn.example.com/y.png"><img src="data:image/png;base64,AAAA"><a href="#top">x</a><script src="app.js"></script><script>var s = "<img src=\\"shots/a.png\\">";</script><pre>&lt;img src="shots/a.png"&gt;</pre>';
    const result = inlinePageAssets(html, page, { resize: noResize });
    expect(result.html).toBe(html);
    expect(result.remote).toEqual(['https://example.com/x.png', '//cdn.example.com/y.png']);
  });

  it('refuses traversal outside the root, a symlink out of it, and absolute or file:// paths outside it', () => {
    const { work, mock, page } = workspace();
    const secret = path.join(base, `secret${count++}`);
    write(path.join(secret, 'id.png'), 'SECRET');
    fs.symlinkSync(secret, path.join(mock, 'link'));
    const html = `<img src="../../../../../../etc/hosts"><img src="link/id.png"><img src="/etc/hosts"><img src="${pathToFileURL(path.join(secret, 'id.png')).href}"><img src="nope.png">`;
    const result = inlinePageAssets(html, page, { root: work, resize: noResize });
    expect(result.html).toBe(html);
    expect(result.html).not.toContain(b64('SECRET'));
    expect(result.skipped).toEqual([
      { ref: '../../../../../../etc/hosts', reason: 'outside' },
      { ref: 'link/id.png', reason: 'outside' },
      { ref: '/etc/hosts', reason: 'outside' },
      { ref: pathToFileURL(path.join(secret, 'id.png')).href, reason: 'outside' },
      { ref: 'nope.png', reason: 'missing' },
    ]);
  });

  it('inlines absolute and file:// paths, and a symlink that stays inside the root', () => {
    const { work, mock, page } = workspace();
    write(path.join(work, 'current/b.png'), 'B');
    fs.symlinkSync(path.join(work, 'current'), path.join(mock, 'cur'));
    const html = `<img src="${path.join(work, 'current/b.png')}"><img src="${pathToFileURL(path.join(work, 'current/b.png')).href}"><img src="cur/b.png">`;
    const result = inlinePageAssets(html, page, { root: work, resize: noResize });
    expect(result.skipped).toEqual([]);
    expect(result.html.match(/data:image\/png;base64,/g)).toHaveLength(3);
  });

  it("uses only the page's folder as the root when it is in no worktree or Session folder", () => {
    const { work, mock, page } = workspace();
    write(path.join(work, 'current/b.png'), 'B');
    write(path.join(mock, 'shots/a.png'), 'A');
    expect(pageRoot(page)).toBe(mock);
    const result = inlinePageAssets('<img src="shots/a.png"><img src="../current/b.png">', page, { resize: noResize });
    expect(result.html).toContain(b64('A'));
    expect(result.skipped).toEqual([{ ref: '../current/b.png', reason: 'outside' }]);
  });

  it('widens the root to the worktree (a folder holding .git) or Session folder the page is in', () => {
    const { work, mock, page } = workspace();
    write(path.join(work, '.git'), 'gitdir: /somewhere/else');
    expect(pageRoot(page)).toBe(work);
    expect(pageRoot(path.join(mock, 'deeper/x.html'))).toBe(work);
    const paneDir = path.join(base, `pane${count++}`);
    const session = path.join(paneDir, 'sessions', 'abc');
    fs.mkdirSync(path.join(session, 'plans'), { recursive: true });
    vi.stubEnv('PANE_DIR', paneDir);
    try {
      expect(pageRoot(path.join(session, 'plans', 'p.html'))).toBe(session);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it(`stops at ${MAX_ASSETS} assets`, () => {
    const { mock, page } = workspace();
    let html = '';
    for (let index = 0; index <= MAX_ASSETS; index++) {
      write(path.join(mock, `shots/${index}.png`), `P${index}`);
      html += `<img src="shots/${index}.png">`;
    }
    const result = inlinePageAssets(html, page, { resize: noResize });
    expect(result.skipped).toEqual([{ ref: `shots/${MAX_ASSETS}.png`, reason: 'cap' }]);
    expect(result.html.match(/data:image\/png/g)).toHaveLength(MAX_ASSETS);
  });

  it('downscales the largest images first to fit the budget, then shows placeholders naming the file and machine', () => {
    const { mock, page } = workspace();
    for (const [name, size] of [['big.png', 6 * MiB], ['mid.png', 4 * MiB], ['small.png', 1 * MiB]] as const) write(path.join(mock, name), Buffer.alloc(size, 1));
    const html = '<img src="big.png"><img src="mid.png"><img src="small.png">';
    const resized: number[] = [];
    // Downscaling makes an image a tenth of its size.
    const resize: ImageResizer = (bytes) => {
      resized.push(bytes.length);
      return { bytes: bytes.subarray(0, Math.floor(bytes.length / 10)), type: 'image/jpeg' };
    };
    const fits = inlinePageAssets(html, page, { budget: 12 * MiB, resize, machine: 'studio' });
    expect(fits.downscaled.map(file => path.basename(file))).toEqual(['big.png']);
    expect(resized).toEqual([6 * MiB]);
    expect(fits.placeholders).toEqual([]);
    expect(Buffer.byteLength(fits.html)).toBeLessThanOrEqual(12 * MiB);
    expect(fits.html).toContain('<img src="data:image/jpeg;base64,');

    // A decoder that can't shrink them: the largest become placeholders until the page fits.
    const tight = inlinePageAssets(html, page, { budget: 3 * MiB, resize: noResize, machine: 'studio', noCache: true });
    expect(tight.placeholders.map(file => path.basename(file))).toEqual(['big.png', 'mid.png']);
    expect(Buffer.byteLength(tight.html)).toBeLessThanOrEqual(3 * MiB);
    const svg = Buffer.from(/<img src="data:image\/svg\+xml;base64,([^"]+)"/.exec(tight.html)?.[1] ?? '', 'base64').toString('utf8');
    expect(svg).toContain('big.png (6.0 MB)');
    expect(svg).toContain('open it on studio');
  });

  it('downscales an image too large to read as it is, and shows a placeholder when it cannot', () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'huge.png'), Buffer.alloc(10 * MiB, 2));
    const shrunk = inlinePageAssets('<img src="huge.png">', page, { resize: bytes => ({ bytes: bytes.subarray(0, 1000), type: 'image/png' }) });
    expect(shrunk.downscaled.map(file => path.basename(file))).toEqual(['huge.png']);
    expect(shrunk.html.length).toBeLessThan(2000);
    const kept = inlinePageAssets('<img src="huge.png">', page, { resize: noResize, noCache: true });
    expect(kept.placeholders.map(file => path.basename(file))).toEqual(['huge.png']);
    expect(kept.html).toContain('data:image/svg+xml;base64,');
  });

  it('leaves a page whose own HTML is over the budget unchanged', () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'a.png'), 'A');
    const html = `<img src="a.png">${'x'.repeat(2000)}`;
    expect(inlinePageAssets(html, page, { budget: 1000, resize: noResize }).html).toBe(html);
  });

  it('caches by the page and the files it read, and reads again when one changes', () => {
    const { mock, page } = workspace();
    const file = path.join(mock, 'a.png');
    write(file, 'ONE');
    const html = '<img src="a.png"><img src="later.png">';
    const first = inlinePageAssets(html, page, { resize: noResize });
    expect(inlinePageAssets(html, page, { resize: noResize })).toBe(first);
    write(file, 'TWO!');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const second = inlinePageAssets(html, page, { resize: noResize });
    expect(second).not.toBe(first);
    expect(second.html).toContain(b64('TWO!'));
    // A missing file that appears is read too.
    write(path.join(mock, 'later.png'), 'LATER');
    expect(inlinePageAssets(html, page, { resize: noResize }).html).toContain(b64('LATER'));
  });
});

it('reads `&amp;quot;` in an attribute once, as `&quot;`', () => {
  const { mock, page } = workspace();
  write(path.join(mock, '&quot;.png'), 'Q');
  expect(inlinePageAssets('<img src="&amp;quot;.png">', page, { resize: noResize }).html).toContain(b64('Q'));
});

describe('pageAssetWarnings', () => {
  it('names references outside the root, missing files, and remote images in a Summary; a clean page has none', () => {
    const { mock, page } = workspace();
    write(path.join(mock, 'a.png'), 'A');
    write(page, '<img src="a.png"><img src="../../outside.png"><img src="gone.png"><img src="https://example.com/r.png">');
    const link = pageAssetWarnings(page, 'link');
    expect(link).toHaveLength(2);
    expect(link[0]).toContain("index.html references ../../outside.png, outside its folder and its worktree");
    expect(link[1]).toContain("index.html references gone.png, which isn't there");
    const summary = pageAssetWarnings(page, 'summary');
    expect(summary).toHaveLength(3);
    expect(summary[2]).toContain('loads nothing from the network, so https://example.com/r.png won');
    write(page, '<img src="a.png">');
    expect(pageAssetWarnings(page, 'summary')).toEqual([]);
    expect(pageAssetWarnings(path.join(mock, 'a.png'), 'link')).toEqual([]);
  });
});
