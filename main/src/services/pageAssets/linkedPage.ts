import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { LinkedPageRead } from '../../../../shared/types/approvalPage';
import { NOTIFY_PAGE_LIMIT_BYTES } from '../../../../shared/types/notify';
import { inlinePageAssets, realScopes } from './inline';
import { probe, readInside, type ReadRefusal } from './safeRead';

/**
 * Another local page a link in an approval's page names, read on the machine that holds the approval.
 *
 * Only an `.html` or `.htm` file inside the folders that approval's own pages load files from: its
 * scopes, and the folder of the page the person started from (`start`). `from`, the page the link is
 * in, only resolves a relative link: it never widens those folders, however many links were followed.
 * The rule is checked on the file's real path and read through safeRead.ts, as the page's images are.
 */

const HTML_FILE = /\.html?$/iu;
const only = (name: string) => `Pane opens only web pages and .html files from here, and ${name} is neither.`;

/** The file a link names, as a browser showing the page at `from` would resolve it, or why Pane won't. */
function linkedFile(from: string, href: string): { file: string } | { refused: string } {
  let url: URL;
  try {
    url = new URL(href, pathToFileURL(from));
    // A host is a file on another computer, which this would reach over the network.
    if (url.protocol === 'file:' && url.host) return { refused: 'Pane won\'t open this link: it names a file on a network share.' };
    if (url.protocol !== 'file:') return { refused: only('this link') };
    url.hash = '';
    url.search = '';
    return { file: fileURLToPath(url) };
  } catch {
    return { refused: 'Pane won\'t open this link: its address can\'t be read.' };
  }
}

function refusal(name: string, why: ReadRefusal): string {
  switch (why) {
    case 'outside': return `Pane won't open ${name}: it's outside the folders this approval's pages can use.`;
    case 'missing': return `There's no ${name} where this link points.`;
    case 'not-file': return `Pane won't open ${name}: it isn't a regular file.`;
    case 'too-large': return `${name} is larger than ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB, too large to show here.`;
    case 'changed': return `${name} changed while Pane read it. Go back and click the link again.`;
  }
}

export async function readLinkedPage(start: string, link: { href: string; from?: string }, scopes: readonly string[]): Promise<LinkedPageRead> {
  // Any file can be linked from an approval; only a page gives its folder to the pages it links.
  if (!HTML_FILE.test(start)) return { kind: 'refused', message: only(path.basename(start)) };
  const linked = linkedFile(link.from ?? start, link.href);
  if ('refused' in linked) return { kind: 'refused', message: linked.refused };
  const { file } = linked;
  const name = path.basename(file) || 'this link';
  if (!HTML_FILE.test(file)) return { kind: 'refused', message: only(name) };
  const startFile = await fsp.realpath(start).catch(() => path.resolve(start));
  let why: ReadRefusal = 'outside';
  for (const root of [...await realScopes(scopes), path.dirname(startFile)]) {
    const found = await probe(file, root);
    if (found.state === 'outside') continue;
    // A link named .html that leads to another kind of file.
    if (found.canonical && !HTML_FILE.test(found.canonical)) return { kind: 'refused', message: only(name) };
    const read = await readInside(found, root, NOTIFY_PAGE_LIMIT_BYTES);
    if ('bytes' in read) return { kind: 'page', path: file, html: (await inlinePageAssets(read.bytes.toString('utf8'), file, { scopes })).html };
    why = read.refused;
  }
  return { kind: 'refused', message: refusal(name, why) };
}
