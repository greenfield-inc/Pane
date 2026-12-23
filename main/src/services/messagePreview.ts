/** Two lines of a phone's Session row, with some room for search. */
const PREVIEW_LENGTH = 160;
/** Only the start of a message can reach the preview, so a long one is never flattened whole. */
const SOURCE_LENGTH = 4_000;
/** Holds an inline code span's place while the markup around it is removed. */
const CODE_MARK = '\uE000';

/** The start of a Markdown message as one line of plain text, or undefined when no text is left. */
export function messagePreview(markdown: string): string | undefined {
  const code: string[] = [];
  const source = markdown.slice(0, SOURCE_LENGTH);
  // An inline image (data URL) the cut left unfinished would show as raw data.
  const text = (markdown.length > SOURCE_LENGTH ? source.replace(/!\[[^\]\n]*\]\([^)\n]*$/, '') : source)
    .replaceAll(CODE_MARK, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Lines that are only markup: code fences, rules and the line under a table's header.
    .replace(/^[ \t]*(?:(?:`{3,}|~{3,}).*|[-*_](?:[ \t]*[-*_]){2,}[ \t]*|\|[ \t:|-]+)$/gm, '')
    .replace(/(`+)([^`\n]+)\1/g, (_span, _ticks, inner: string) => { code.push(inner.trim()); return CODE_MARK; })
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_row, cells: string) => cells.replaceAll('|', ' '))
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)?/gm, '')
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/(\*\*|~~)(?=\S)(.+?)\1/g, '$2')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+)\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)(__?)(?=[^\s_])(.+?)\1(?!\w)/g, '$2')
    .replaceAll(CODE_MARK, () => code.shift() ?? '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();
  if (!text) return undefined;
  const characters = [...text];
  return characters.length <= PREVIEW_LENGTH ? text : `${characters.slice(0, PREVIEW_LENGTH - 1).join('').trimEnd()}…`;
}
