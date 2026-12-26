import { describe, expect, it } from 'vitest';
import { formattableBlocks } from './formatLimit';

describe('formattableBlocks', () => {
  it('formats what people and agents write, long lists, tables and code included', () => {
    const list = Array.from({ length: 100 }, (_, index) => `- **Step ${index}**: run \`pnpm test\``).join('\n');
    const table = `| a | b | c |\n| - | - | - |\n${'| 1 | 2 | 3 |\n'.repeat(100)}`;
    const code = `\`\`\`ts\n${'const [first] = list[0];\n'.repeat(150)}\`\`\``;
    const text = [list, table, code, ...Array.from({ length: 300 }, () => 'A paragraph with a [link](https://a.example/) and *stress*.')].join('\n\n');
    expect(formattableBlocks(text)?.join('\n')).toContain('Step 99');
    expect(formattableBlocks('> > - 1. nested')).toHaveLength(1);
  });

  it.each([
    ['deep quotes', '>'.repeat(200)],
    ['deep lists on one line', '- '.repeat(200)],
    ['deep lists by indentation', Array.from({ length: 120 }, (_, depth) => `${'  '.repeat(depth)}- a`).join('\n')],
    ['many marks in one block', '*a_'.repeat(5000)],
    ['many links in one block', '[a](https://a.example/) '.repeat(4000)],
    ['one endless list', '- a\n\n'.repeat(5000)],
    ['many blocks', 'a\n\n'.repeat(50_000)],
    ['tables a reference ties together', `[a]: x\n\n${'|a|b|\n|-|-|\n|x|y|\n\n'.repeat(2000)}`],
    ['great length', 'word '.repeat(100_000)],
  ])('leaves %s as plain text', (_name, text) => {
    expect(formattableBlocks(text)).toBeUndefined();
  });
});
