import { describe, expect, it } from 'vitest';
import { linesOutsideCode, textsToLeavePlain } from './formatLimit';

const staysPlain = (text: string) => textsToLeavePlain([{ role: 'assistant', text }]).has(text);
const typescript = 'export const read = (items: Array<string>): Map<string, number[]> => new Map(items.map((a) => [a, [1]]));\n';

describe('textsToLeavePlain', () => {
  it.each([
    ['a long code block', `## The file\n\nSee [the docs](https://example.com):\n\n\`\`\`ts\n${typescript.repeat(600)}\`\`\`\n\nDone, **all good**.`],
    ['code right under its sentence, holding a very long line', `Here:\n\`\`\`\n${'x'.repeat(50_000)}\n\`\`\`\nDone.`],
    ['a 200-row table', `| Name | File | State | Who | Note |\n|-|-|-|-|-|\n${'| `a_b` | [x.ts](x.ts) | **ok** | me | fine |\n'.repeat(200)}`],
    ['a 300-item checklist', '- [x] **Fix** the `a_b` in [x.ts](x.ts)\n'.repeat(300)],
    ['a nested checklist', '- [ ] **Fix**\n  - [x] the `a_b`\n    - in [x.ts](x.ts)\n'.repeat(100)],
    ['a deeply indented line', `# Hi\n\n- in a list\n\n  \`\`\`\n${' '.repeat(140)}x\n  \`\`\``],
    ['a long document with a comment', `<!-- Generated -->\n\n${'## Part\n\nA paragraph with a [link](https://a.example/), `code` and *stress*.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n'.repeat(800)}`],
  ])('formats %s', (_name, text) => {
    expect(staysPlain(text)).toBe(false);
  });

  it.each([
    ['deep quotes', '>'.repeat(200)],
    ['deep lists on one line', '- '.repeat(200)],
    ['deep lists by indentation', Array.from({ length: 120 }, (_, depth) => `${'  '.repeat(depth)}- a`).join('\n')],
    ['many lines of lists in lists', `${'- '.repeat(49)}x\n`.repeat(990)],
    ['many lines of numbered lists in lists', `${'1. '.repeat(33)}x\n`.repeat(990)],
    ['many lists in lists by indentation', Array.from({ length: 48 }, (_, depth) => `${'  '.repeat(depth)}- a\n`).join('').repeat(20)],
    ['many marks in one block', '*a_'.repeat(5000)],
    ['many links in one block', '[a](https://a.example/) '.repeat(4000)],
    ['one endless list', '- a\n\n'.repeat(5000)],
    ['many blocks', 'a\n\n'.repeat(50_000)],
    ['a long run without a space', '.'.repeat(3000)],
    ['an address with many parts', `www.a.example/${'&a; '.repeat(5000)}`],
    ['great length', 'word '.repeat(100_000)],
    ['marks after code that has ended', `~~~\n~~~\n${'*a_'.repeat(5000)}`],
  ])('leaves %s plain', (_name, text) => {
    expect(staysPlain(text)).toBe(true);
  });

  it('counts messages that arrive together, and a person’s file marks', () => {
    const texts = Array.from({ length: 100 }, (_, index) => `${'*a_'.repeat(600)} ${index}`);
    const plain = textsToLeavePlain(texts.map(text => ({ role: 'assistant', text })));
    expect(plain.has(texts[0])).toBe(false);
    expect(plain.has(texts[99])).toBe(true);
    const [few, many] = ['See @src/a.ts and `b`.', '@a/b.ts '.repeat(12_500)];
    expect([...textsToLeavePlain([{ role: 'user', text: few }, { role: 'user', text: many }])]).toEqual([many]);
  });

  it('takes nothing for code that a Markdown parser may not', () => {
    for (const [text, outside] of [
      ['<div>\n```\nx', ['<div>', '```', 'x']],
      [' ~~~\n```\n~~~\nx', [' ~~~', '```', '~~~', 'x']],
      ['```\na\n~~~\n ```` \nx', ['x']],
      ['~~~\r~~~\rx', ['x']],
      ['``` a`b\nx', ['``` a`b', 'x']],
    ] as const) expect(linesOutsideCode(text)).toEqual(outside);
  });
});
