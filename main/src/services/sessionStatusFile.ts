import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSION_BOARD_STEPS, type SessionStatusFile } from '../../../shared/types/orchestrationSession';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../shared/validation/boundaryDecoder';

/** A Session's status file is agent-written: a huge one, or one with thousands of entries, must not slow every overview read. */
const MAX_FILE_BYTES = 1_000_000;
const MAX_ENTRIES = 200;
const MAX_TEXT = 500;

const listsSchema = boundary.object({
  items: boundary.optional(boundary.json), done: boundary.optional(boundary.json),
  decisions: boundary.optional(boundary.json), sources: boundary.optional(boundary.json), links: boundary.optional(boundary.json),
});

/** Plain text: `next` may hold <b>, <code> and links for the status page, which the board doesn't draw. */
const text: BoundarySchema<string> = {
  decode(current) {
    let value = boundary.string.decode(current).slice(0, MAX_TEXT * 8);
    for (let before = ''; before !== value;) {
      before = value;
      value = value.replace(/<[^>]*>/g, '');
    }
    value = value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;
  },
};

/** A field an entry can do without: a wrong type reads as absent instead of losing the entry. */
function lenient<Value>(schema: BoundarySchema<Value>): BoundarySchema<Value | undefined> {
  return { decode: current => decodeOptionalBoundary(current.value, schema) };
}
const words = lenient(boundary.refine(text, value => value.length > 0, 'expected text'));
const required = boundary.refine(text, value => value.length > 0, 'expected text');

const itemSchema = boundary.object({
  name: required, pr: lenient(boundary.json), prLink: lenient(boundary.string), paneLink: lenient(boundary.string),
  step: lenient(boundary.enumeration(...SESSION_BOARD_STEPS)),
  state: lenient(boundary.enumeration('now', 'need', 'blocked', 'failed', 'done')), next: words,
});
const doneSchema = boundary.object({ label: required, link: lenient(boundary.string), detail: words });
const decisionSchema = boundary.object({ id: words, item: words, answer: required, by: words, when: words });
const pageSchema = boundary.object({ label: required, link: boundary.string, note: words, group: words });

function entries<Value>(list: JsonValue | undefined, schema: BoundarySchema<Value>): Value[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_ENTRIES).map(entry => decodeOptionalBoundary(entry, schema)).filter(entry => entry !== undefined);
}

/** The Pane a `pane://open?pane=<id>` link names. */
function paneOf(link: string | undefined): string | undefined {
  const url = link === undefined ? null : URL.parse(link);
  return url?.protocol === 'pane:' ? url.searchParams.get('pane') || undefined : undefined;
}

/** "#1234", "1234", 1234, or the pull request's own URL. */
function prOf(pr: JsonValue | undefined, link: string | undefined): number | undefined {
  const match = /^#?(\d{1,9})$/.exec(String(pr ?? '').trim()) ?? /\/pull\/(\d{1,9})/.exec(link ?? '');
  return match ? Number(match[1]) : undefined;
}

/** Relative links start at the status page (`session/index.html`), as the page itself reads them. */
function safeLink(link: string | undefined, folder: string): string | undefined {
  if (!link) return undefined;
  const url = URL.parse(link, pathToFileURL(path.join(folder, 'session', 'index.html')).href);
  return url && ['http:', 'https:', 'file:', 'pane:'].includes(url.protocol) ? url.href : undefined;
}

/** Drops absent fields, so the board's facts cross every boundary as plain JSON. */
function compact<Value extends object>(value: Value): Value {
  // SAFETY: Only undefined properties are removed, which every optional field allows.
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as Value;
}

/**
 * A Session folder's `.agent/status.json`, for the live board. It is written by agents, so nothing in
 * it is trusted: an entry that can't be read is left out, and a missing or broken file is undefined.
 */
export async function readSessionStatusFile(folder: string): Promise<SessionStatusFile | undefined> {
  const file = path.join(folder, '.agent', 'status.json');
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
    const raw = decodeBoundary(JSON.parse(await fs.readFile(file, 'utf8')), listsSchema);
    return {
      items: entries(raw.items, itemSchema).map(({ name, pr, prLink, paneLink, step, state, next }) =>
        compact({ name, paneId: paneOf(paneLink), pr: prOf(pr, prLink), step, state, next })),
      done: entries(raw.done, doneSchema).map(entry => compact({ ...entry, link: safeLink(entry.link, folder) })),
      decisions: entries(raw.decisions, decisionSchema).map(compact),
      pages: [...entries(raw.sources, pageSchema), ...entries(raw.links, pageSchema)].flatMap(page => {
        const link = safeLink(page.link, folder);
        return link ? [compact({ ...page, link })] : [];
      }),
    };
  } catch {
    return undefined;
  }
}
