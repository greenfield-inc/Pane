import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { filesOutsidePageFolder, localReference, outsidePageFolderWarning, OUTSIDE_PAGE_FOLDER_FIX } from './outsideFolder';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-outside-folder-')));
let count = 0;

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

/** A fresh <work>/page/ holding index.html, with <work>/shared/ beside it. */
interface TestPage {
  page: string;
  work: string;
}

function page(html: string, files: Record<string, string> = {}): TestPage {
  const work = path.join(base, `case-${count++}`);
  fs.mkdirSync(path.join(work, 'page', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(work, 'shared'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    fs.writeFileSync(path.join(work, name), text);
  }
  const pagePath = path.join(work, 'page', 'index.html');
  fs.writeFileSync(pagePath, html);
  return { page: pagePath, work };
}

describe('filesOutsidePageFolder', () => {
  it('finds nothing for references inside the page folder and the folders inside it', async () => {
    const { page: pagePath } = page(`
      <link rel="stylesheet" href="style.css">
      <script src="./app.js"></script>
      <img src="assets/a.png" srcset="assets/a.png 1x, assets/b.png 2x">
      <div style="background: url('assets/bg.png')"></div>
      <style>body { background: url(assets/c.png) }</style>`, { 'page/style.css': 'h1 { background: url(assets/d.png) }' });
    expect(await filesOutsidePageFolder(pagePath)).toEqual([]);
    expect(await outsidePageFolderWarning(pagePath)).toBeUndefined();
  });

  it('lists every kind of reference that resolves outside the folder', async () => {
    const { page: pagePath, work } = page(`
      <script src="../shared/app.js"></script>
      <img src="../shared/a.png" srcset="assets/ok.png 1x, ../shared/b.png 2x">
      <a href="../../notes.html" style="background: url('../shared/bg.png')"><img src="../shared/icon.png"></a>
      <svg><image href="../shared/art.svg"/></svg>
      <object data="../shared/diagram.svg"></object>
      <embed src="../shared/file.pdf">
      <style>body { background: url("../shared/c.png") }</style>`);
    const shared = (name: string) => path.join(work, 'shared', name);
    expect((await filesOutsidePageFolder(pagePath)).sort()).toEqual([
      shared('art.svg'),
      shared('diagram.svg'),
      shared('file.pdf'),
      shared('icon.png'),
      shared('a.png'),
      shared('app.js'),
      shared('b.png'),
      shared('bg.png'),
      shared('c.png'),
    ].sort());
    expect(await outsidePageFolderWarning(pagePath)).toEqual({
      code: 'OUTSIDE_PAGE_FOLDER',
      files: expect.arrayContaining([shared('app.js')]),
      fix: OUTSIDE_PAGE_FOLDER_FIX,
    });
  });

  it('ignores destinations that load only when the person follows a link', async () => {
    const { page: pagePath } = page(`
      <a href="../index.html">Home</a><map><area href="../detail.html"></map>
      <link rel="canonical" href="../index.html">
      <link rel="alternate" href="../feed.xml">
      <link rel="next" href="../next.html">`);
    expect(await outsidePageFolderWarning(pagePath)).toBeUndefined();
  });

  it('skips nested template content and keeps resource links after the template', async () => {
    const { page: pagePath, work } = page(`
      <template><base href="../"><img src="../unused.png">
        <template><style>p { background: url(../ignored.png) }</style></template>
        <script>const text = "</template>"</script><img src="../still-unused.png">
      </TEMPLATE>
      <link rel="shortcut ICON" href="../logo.ico">
      <link rel="preload" as="image" href="../cover.png">
      <img src="inside.png">`);
    expect(await filesOutsidePageFolder(pagePath)).toEqual([path.join(work, 'logo.ico'), path.join(work, 'cover.png')]);
  });

  it('keeps earlier warnings when a later file check stalls', async () => {
    const { page: pagePath, work } = page('<img src="../first.png"><img src="slow.png"><img src="../last.png">');
    const realpath = fsp.realpath;
    const started = Promise.withResolvers<void>();
    const slow = Promise.withResolvers<string>();
    const lookup = vi.spyOn(fsp, 'realpath').mockImplementation(async file => {
      if (file === path.join(work, 'page', 'slow.png')) {
        started.resolve();
        return slow.promise;
      }
      return realpath(file);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const warning = outsidePageFolderWarning(pagePath);
      await started.promise;
      await vi.advanceTimersByTimeAsync(500);
      expect((await warning)?.files).toEqual([path.join(work, 'first.png')]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      slow.resolve(path.join(work, 'page', 'slow.png'));
      lookup.mockRestore();
      vi.useRealTimers();
    }
  });

  it('checks absolute file URLs without their query or fragment', async () => {
    const { page: pagePath, work } = page('');
    const inside = pathToFileURL(path.join(work, 'page', 'assets', 'a.png'));
    const outside = path.join(work, 'shared', 'a b.svg');
    fs.writeFileSync(pagePath, `<img src="${inside}?v=1"><img src="${pathToFileURL(outside)}?v=2#logo">`);
    expect(await filesOutsidePageFolder(pagePath)).toEqual([outside]);
  });

  it.runIf(process.platform === 'win32')('recognizes drive paths with either separator', async () => {
    const { page: pagePath, work } = page('');
    const a = path.join(work, 'shared', 'a.png');
    const b = path.join(work, 'shared', 'b.png');
    fs.writeFileSync(pagePath, `<img src="${a}"><img src="${b.replaceAll('\\', '/')}?v=1#x"><img src="${path.join(work, 'page', 'ok.png')}">`);
    expect(await filesOutsidePageFolder(pagePath)).toEqual([a, b]);
  });

  it('skips remote URLs and anchors', async () => {
    const { page: pagePath } = page(`
      <script src="https://cdn.example.com/app.js"></script>
      <link rel="stylesheet" href="http://example.com/x.css">
      <img src="data:image/png;base64,AAAA" srcset="blob:https://example.com/1 2x">
      <a href="#section">jump</a>
      <a href="mailto:someone@example.com">mail</a>
      <a href="//example.com/x.png">protocol-relative</a>
      <style>body { background: url(https://example.com/bg.png) }</style>`);
    expect(await filesOutsidePageFolder(pagePath)).toEqual([]);
  });

  it('reads linked local stylesheets one level deep, against the stylesheet itself', async () => {
    const { page: pagePath, work } = page('<link rel="stylesheet" href="assets/style.css">', {
      'page/assets/style.css': '@import "../../shared/more.css"; h1 { background: url(ok.png) } h2 { background: url(../../shared/bg.png) }',
      'shared/more.css': 'h3 { background: url(deeper.png) }',
    });
    expect((await filesOutsidePageFolder(pagePath)).sort()).toEqual([
      path.join(work, 'shared', 'bg.png'),
      path.join(work, 'shared', 'more.css'),
    ].sort());
  });

  it('lists a stylesheet outside the folder without reading past it', async () => {
    const { page: pagePath, work } = page('<link rel="stylesheet" href="../shared/style.css">', {
      'shared/style.css': 'h1 { background: url(other.png) }',
    });
    expect(await filesOutsidePageFolder(pagePath)).toEqual([path.join(work, 'shared', 'style.css')]);
  });

  it('follows <base href>', async () => {
    const { page: pagePath, work } = page('<base href="../shared/"><img src="a.png">');
    expect(await filesOutsidePageFolder(pagePath)).toEqual([path.join(work, 'shared', 'a.png')]);
  });

  it('reports a stylesheet behind an escaping directory link without scanning it', async () => {
    const { page: pagePath, work } = page('<link rel="stylesheet" href="link/style.css">', {
      'shared/style.css': 'body { background: url(../../other.png) }',
    });
    fs.symlinkSync(path.join(work, 'shared'), path.join(work, 'page', 'link'), 'junction');
    expect(await filesOutsidePageFolder(pagePath)).toEqual([path.join(work, 'page', 'link', 'style.css')]);
  });

  it('allows a sibling directory link that resolves back inside the page folder', async () => {
    const { page: pagePath, work } = page('<img src="../alias/logo.png">', { 'page/logo.png': 'x' });
    fs.symlinkSync(path.join(work, 'page'), path.join(work, 'alias'), 'junction');
    expect(await outsidePageFolderWarning(pagePath)).toBeUndefined();
  });

  it('checks only HTML pages, and a missing page has nothing', async () => {
    const { work } = page('');
    const script = path.join(work, 'page', 'app.js');
    fs.writeFileSync(script, '// <img src="../shared/a.png">');
    expect(await filesOutsidePageFolder(script)).toEqual([]);
    expect(await filesOutsidePageFolder(path.join(work, 'page', 'missing.html'))).toEqual([]);
  });
});

describe('localReference', () => {
  const pageUrl = 'file:///work/page/index.html';
  it.skipIf(process.platform === 'win32')('resolves relative references to files, without query or fragment', () => {
    expect(localReference('../x.png?v=1#frag', pageUrl)).toBe(path.resolve('/work/x.png'));
    expect(localReference('  assets/y.png ', pageUrl)).toBe(path.resolve('/work/page/assets/y.png'));
  });
  it('leaves remote URLs, anchors and empty references', () => {
    for (const ref of ['', '   ', '#top', 'https://a.example/x.png', 'http://a.example', 'data:text/plain,x', 'blob:https://a.example/1', 'javascript:void(0)', 'file://server/share/x.png']) {
      expect(localReference(ref, pageUrl)).toBeUndefined();
    }
  });
});
