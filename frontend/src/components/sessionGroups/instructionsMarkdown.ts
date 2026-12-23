import { Extension, getExtensionField, getSchema, type JSONContent, type MarkdownParseHelpers, type MarkdownParseResult, type MarkdownToken } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { MarkdownManager } from '@tiptap/markdown';
import { DOMParser, DOMSerializer } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';

/**
 * A group's instructions between Markdown and the rich editor. The file belongs to the person: the
 * rich editor opens one only when writing it back gives the same characters (`parseInstructions`);
 * any other file (HTML, tables, its own list marks) is edited as plain text.
 */

/** Ends a block whose next line follows with no blank line, such as a heading right above its list. */
const TIGHT = '\uE000';

/** Wraps the number of a web address held out of the writing, so it isn't escaped inside. */
const ADDRESS = '\uE001';
const WEB_ADDRESS = /https?:\/\/[^\s<>]+/g;
const PRIVATE = /[\uE000\uE001]/;

/** `tight`: the block's next line follows with no blank line. A new paragraph made from one starts without it. */
const TightBlocks = Extension.create({
  name: 'tightBlocks',
  addGlobalAttributes: () => [{ types: ['paragraph', 'heading'], attributes: { tight: {
    default: false, keepOnSplit: false,
    parseHTML: element => element.hasAttribute('data-tight'),
    renderHTML: attributes => (attributes.tight ? { 'data-tight': '' } : {}),
  } } }],
});

/** The kit, holding what Markdown can that it would drop: plain line ends, tight blocks, and bold or a link on code. */
const Kit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map(extension => {
      if (extension.name === 'paragraph' || extension.name === 'heading') {
        const parse = getExtensionField<(token: MarkdownToken, helpers: MarkdownParseHelpers) => MarkdownParseResult>(extension, 'parseMarkdown', { name: extension.name, options: extension.options, storage: extension.storage });
        return extension.extend({
          whitespace: 'pre',
          parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers) {
            const parsed = parse(token, helpers);
            const tight = /[^\n]\n$/.test(token.raw ?? '');
            return tight && !Array.isArray(parsed) && 'type' in parsed ? { ...parsed, attrs: { ...parsed.attrs, tight } } : parsed;
          },
        });
      }
      // Last, so code is written innermost: a mark inside it would be part of its text.
      return extension.name === 'code' ? extension.extend({ excludes: '', priority: 1 }) : extension;
    });
  },
});

/** The nodes and marks both the editor and the Markdown reader use. Underline has no Markdown. */
export const instructionExtensions = [
  Kit.configure({ underline: false, trailingNode: false, link: { openOnClick: false, defaultProtocol: 'https', shouldAutoLink: url => /^https?:/i.test(url) } }),
  TightBlocks,
  TaskList,
  TaskItem.configure({ nested: true }),
];

const manager = new MarkdownManager({ extensions: instructionExtensions });
const schema = getSchema(instructionExtensions);

/** The document as the editor has it once someone types: it reads the block they type in back from the page. */
function asEdited(content: JSONContent): JSONContent {
  const page = document.createElement('div');
  page.append(DOMSerializer.fromSchema(schema).serializeFragment(schema.nodeFromJSON(content).content));
  return DOMParser.fromSchema(schema).parse(page, { preserveWhitespace: true }).toJSON();
}

/** The document with each wrapped line of a list item lined up under its text. `hang` is that indent, inside the item's first paragraph. */
function withHangingLines(node: JSONContent, hang?: string): JSONContent {
  const hangOf = (index: number) => {
    if (node.type === 'orderedList') return ' '.repeat(`${Number(node.attrs?.start ?? 1) + index}. `.length);
    if (node.type === 'bulletList') return '  ';
    // Tiptap indents these itself.
    if (node.type === 'taskList') return '';
    return node.type === 'paragraph' || index === 0 ? hang : undefined;
  };
  return {
    ...node,
    // The reader leaves part of the indent on some lines.
    text: hang !== undefined ? node.text?.replace(/\n */g, `\n${hang}`) : node.text,
    content: node.content?.map((child, index, all) => {
      const written = withHangingLines(child, hangOf(index));
      return hang !== undefined && all[index - 1]?.type === 'hardBreak' ? { ...written, text: written.text && `${hang}${written.text.trimStart()}` } : written;
    }),
  };
}

/** The document with each web address that links to itself as plain text: Markdown reads both the same, and the plain one stays as typed. */
function withPlainAddresses(node: JSONContent): JSONContent {
  const marks = node.marks?.filter(mark => mark.type !== 'link' || mark.attrs?.href !== node.text);
  const content: JSONContent[] = [];
  for (const child of (node.content ?? []).map(withPlainAddresses)) {
    const last = content.at(-1);
    const sameText = last?.type === 'text' && child.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(child.marks);
    // Bold on half of some code goes on all of it, since nothing can start inside code.
    const sameCode = [last, child].every(item => item?.marks?.some(mark => mark.type === 'code'));
    if (last && (sameText || sameCode)) {
      const added = child.marks?.filter(mark => !last.marks?.some(kept => kept.type === mark.type)) ?? [];
      content.splice(-1, 1, { ...last, text: `${last.text}${child.text}`, marks: last.marks && [...last.marks, ...added] });
    }
    else content.push(child);
  }
  return { ...node, marks: marks?.length ? marks : undefined, content: node.content && content };
}

const compared = (markdown: string) => JSON.stringify(withPlainAddresses(manager.parse(markdown)));

const ESCAPE = /\\([\\`*_[\]~])|&(lt|gt|amp);/g;
const unescaped = (mark: string | undefined, entity: string) => mark ?? (entity === 'lt' ? '<' : entity === 'gt' ? '>' : '&');

/** Drops the escapes that change nothing, so `snake_case` and `a < b` reach the agent as typed. */
function withoutNeedlessEscapes(markdown: string): string {
  const wanted = compared(markdown);
  const lines = markdown.split('\n');
  const unescape = (line: string, only?: string) => line.replace(ESCAPE, (escape, mark: string | undefined, entity: string) => {
    const plain = unescaped(mark, entity);
    return only === undefined || only === plain ? plain : escape;
  });
  const keepIfSame = (from: number, tried: string[]) => {
    if (compared([...lines.slice(0, from), ...tried, ...lines.slice(from + tried.length)].join('\n')) !== wanted) return false;
    lines.splice(from, tried.length, ...tried);
    return true;
  };
  // All the lines together; where that changes the document, half of them, down to one line, one kind of escape at a time.
  const drop = (from: number, to: number) => {
    const current = lines.slice(from, to);
    const tried = current.map(line => unescape(line));
    if (tried.every((line, index) => line === current[index]) || keepIfSame(from, tried)) return;
    if (to - from === 1) {
      for (const kind of new Set(Array.from(current[0].matchAll(ESCAPE), ([, mark, entity]) => unescaped(mark, entity)))) keepIfSame(from, [unescape(lines[from], kind)]);
      return;
    }
    const middle = Math.ceil((from + to) / 2);
    drop(from, middle);
    drop(middle, to);
  };
  drop(0, lines.length);
  return lines.join('\n');
}

/** The Markdown for what the editor shows. Empty paragraphs, which Markdown can't hold, are left out. */
export function serializeInstructions(document: JSONContent): string {
  const blocks = (withPlainAddresses(document).content ?? []).filter(node => node.type !== 'paragraph' || node.content?.length);
  const content = blocks.map((node, index) => {
    const next = blocks[index + 1];
    // Two paragraphs with no blank line between them would be one.
    const tight = node.attrs?.tight && next && (node.type === 'heading' || next.type !== 'paragraph');
    return tight ? { ...node, content: [...(node.content ?? []), { type: 'text', text: TIGHT }] } : node;
  });
  if (content.length === 0) return '';
  const addresses: string[] = [];
  const holdAddresses = (node: JSONContent): JSONContent => ({
    ...node,
    content: node.content?.map(holdAddresses),
    text: node.marks?.some(mark => mark.type === 'code') ? node.text : node.text?.replace(WEB_ADDRESS, address => `${ADDRESS}${addresses.push(address) - 1}${ADDRESS}`),
  });
  const written = manager.serialize(holdAddresses(withHangingLines({ type: 'doc', content })))
    .split(`${TIGHT}\n\n`).join('\n')
    .replace(new RegExp(`${ADDRESS}(\\d+)${ADDRESS}`, 'g'), (_held, index) => addresses[Number(index)]);
  return withoutNeedlessEscapes(written);
}

export interface ParsedInstructions {
  document: JSONContent;
  /** The line ends after the last block, put back on every save. */
  ending: string;
}

/** The instructions as the rich editor opens them, or null when it would not write the same file back after a key is typed. */
export function parseInstructions(markdown: string): ParsedInstructions | null {
  const body = markdown.replace(/\n+$/, '');
  if (PRIVATE.test(body)) return null;
  const parsed = body ? manager.parse(body) : { type: 'doc', content: [{ type: 'paragraph' }] };
  return serializeInstructions(asEdited(parsed)) === body ? { document: parsed, ending: markdown.slice(body.length) } : null;
}
