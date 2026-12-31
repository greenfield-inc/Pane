import { afterAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { readLinkedPage } from './linkedPage';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-linked-page-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

function write(name: string, data: string): string {
  const file = path.join(base, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

describe('readLinkedPage: which files a link in an approval\'s page may open', () => {
  const work = path.join(base, 'work');
  const start = write('work/plan/index.html', '<a href="next.html">next</a>');
  const next = write('work/plan/sub/next.html', '<img src="../shot.png"><h1>Next</h1>');
  const spaced = write('work/plan/Release notes.HTM', '<h1>Notes</h1>');
  const sibling = write('work/other/page.html', '<h1>Sibling</h1>');
  const outside = write('elsewhere/private.html', '<h1>SECRET</h1>');
  write('work/plan/shot.png', 'PNG');
  write('work/plan/notes.txt', 'SECRET');
  write('work-two/near.html', '<h1>SECRET</h1>');
  fs.mkdirSync(path.join(work, 'plan', 'folder.html'));

  const refused = (word: string) => ({ kind: 'refused', message: expect.stringContaining(word) });
  const opens = (file: string) => ({ kind: 'page', path: file });

  it('opens a page beside the first one, relative or file:, with its #part, and puts its files inline', async () => {
    expect(await readLinkedPage(start, { href: 'sub/next.html#part' }, [work])).toEqual({ kind: 'page', path: next, html: `<img src="data:image/png;base64,${Buffer.from('PNG').toString('base64')}"><h1>Next</h1>` });
    expect(await readLinkedPage(start, { href: `${pathToFileURL(next).href}?x=1#part` }, [])).toMatchObject(opens(next));
    expect(await readLinkedPage(start, { href: 'Release%20notes.HTM' }, [])).toMatchObject(opens(spaced));
  });

  it('reaches past the first page\'s folder only as far as the approval\'s folders do', async () => {
    expect(await readLinkedPage(start, { href: '../other/page.html' }, [])).toEqual(refused('outside'));
    expect(await readLinkedPage(start, { href: '../other/page.html' }, [work])).toMatchObject(opens(sibling));
    for (const href of ['../../elsewhere/private.html', '../../work-two/near.html', pathToFileURL(outside).href, '%2e%2e/%2e%2e/elsewhere/private.html', '..\\..\\elsewhere\\private.html']) {
      expect(await readLinkedPage(start, { href }, [work]), href).toEqual(refused('outside'));
    }
  });

  it('a bare path on the disk is no way around the folders (a drive path reads as a scheme, as in a browser)', async () => {
    expect(await readLinkedPage(start, { href: outside }, [work])).toMatchObject({ kind: 'refused' });
  });

  it('a page reached by a link widens nothing: `from` only resolves its relative links', async () => {
    expect(await readLinkedPage(start, { href: '../index.html', from: next }, [])).toMatchObject(opens(start));
    // Even a `from` nobody was sent to gives no folder of its own.
    expect(await readLinkedPage(start, { href: 'private.html', from: outside }, [work])).toEqual(refused('outside'));
    expect(await readLinkedPage(start, { href: 'page.html', from: sibling }, [])).toEqual(refused('outside'));
  });

  it('a file outside reads the same whether or not it exists', async () => {
    const there = await readLinkedPage(start, { href: '../../elsewhere/private.html' }, [work]);
    const gone = await readLinkedPage(start, { href: '../../nowhere/private.html' }, [work]);
    expect(there).toEqual(gone);
  });

  it('never gives a home folder or the disk\'s root', async () => {
    expect(await readLinkedPage(start, { href: pathToFileURL(outside).href }, [path.parse(base).root, os.homedir()])).toEqual(refused('outside'));
  });

  it('refuses anything but an .html file, a folder, a network path and an address it can\'t read', async () => {
    expect(await readLinkedPage(start, { href: 'notes.txt' }, [work])).toEqual(refused('notes.txt is neither'));
    expect(await readLinkedPage(start, { href: 'folder.html' }, [work])).toEqual(refused('regular file'));
    expect(await readLinkedPage(start, { href: 'gone.html' }, [work])).toEqual(refused('There\'s no gone.html'));
    expect(await readLinkedPage(start, { href: '//server/share/a.html' }, [work])).toEqual(refused('network share'));
    expect(await readLinkedPage(start, { href: 'https://example.com/a.html' }, [work])).toMatchObject({ kind: 'refused' });
    for (const href of ['..%2f..%2felsewhere%2fprivate.html', 'a%00.html', 'http://']) expect(await readLinkedPage(start, { href }, [work]), href).toMatchObject({ kind: 'refused' });
  });

  it('only a page of the approval\'s gives its folder, not another file it links', async () => {
    expect(await readLinkedPage(path.join(work, 'plan', 'notes.txt'), { href: 'index.html' }, [])).toMatchObject({ kind: 'refused' });
  });

  it.skipIf(process.platform === 'win32')('follows a link on the disk to where it really leads', async () => {
    fs.symlinkSync(outside, path.join(work, 'plan', 'escape.html'));
    fs.symlinkSync(path.dirname(outside), path.join(work, 'plan', 'away'));
    fs.symlinkSync(path.join(work, 'plan', 'notes.txt'), path.join(work, 'plan', 'disguised.html'));
    fs.symlinkSync(next, path.join(work, 'plan', 'fine.html'));
    expect(await readLinkedPage(start, { href: 'escape.html' }, [work])).toEqual(refused('outside'));
    expect(await readLinkedPage(start, { href: 'away/private.html' }, [work])).toEqual(refused('outside'));
    expect(await readLinkedPage(start, { href: 'disguised.html' }, [work])).toEqual(refused('neither'));
    expect(await readLinkedPage(start, { href: 'fine.html' }, [work])).toMatchObject({ kind: 'page' });
  });

  // macOS and Windows disks ignore case: the same file by another spelling, and no way out by one.
  it.runIf(process.platform === 'darwin')('odd-case paths are the file they lead to', async () => {
    expect(await readLinkedPage(start, { href: 'SUB/NEXT.HTML' }, [work])).toMatchObject({ kind: 'page' });
    expect(await readLinkedPage(start, { href: '../../ELSEWHERE/PRIVATE.HTML' }, [work])).toEqual(refused('outside'));
  });
});
