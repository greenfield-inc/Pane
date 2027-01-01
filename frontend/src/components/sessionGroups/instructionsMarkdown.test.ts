import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { parseInstructions, serializeInstructions } from './instructionsMarkdown';

const STOREFRONT = `# Storefront

The online shop: catalog, search, cart and checkout, on web and mobile. **Checkout speed comes first** until the spring sale.

## Ground rules
- Run \`pnpm test:checkout\` before you open a pull request
- Never change prices or tax rules *without asking*
  - The same goes for \`tax_rules.json\` and SHIPPING_ZONES
- If p95 < 300 ms && errors > 0, stop and say so

Before a release:
1. Merge the open \`fix/*\` branches
2. Tag it

- [ ] Light and dark pictures
- [x] Load test

> Ask before you spend money.
> It's the owner's card.

\`\`\`ts
const price = (cents: number) => \`$\${cents / 100}\`;

// <b>kept</b> & untouched_
\`\`\`

---

### Where things live
The shop is \`shop-web\`, described at https://docs.example.com/shop_web and in the [API notes](https://example.com/api?x=1&y=2).
`;

const opensRich = {
  'a whole file with tight headings, lists, code and links': STOREFRONT,
  'nothing': '',
  'a file ending in blank lines': 'One line.\n\n\n',
  'line breaks inside a paragraph': 'one\ntwo  \nthree',
  'names in angle brackets and underscores': 'Deploy <service> with deploy_prod_now; keep 2 * 3 * 4 and [x] as is.',
  'a footnote, as its own text': 'Rates[^1]\n\n[^1]: From 2026.',
  'a link and bold on code': 'See [`deploy.md`](https://docs.example.com/deploy) first.\n\n- **`store`**: the shop\n\nThen:\n\n- [ ] ~~`old`~~ and *`new`*',
  'wrapped lines': 'A hard-wrapped line of\ntext, *and\nmore*.\n\n- An item that\n  wraps  \n  twice\n  - and one\n    inside\n\n10. Ten\n    wraps\n\n- [x] Done\n  long ago',
  'an escape that matters': 'Write \\*\\*not bold\\*\\* here',
};

const opensPlain = {
  'HTML': '<details>\n<summary>Rules</summary>\n\nBe kind.\n\n</details>',
  'inline HTML': 'Press <kbd>Enter</kbd> to send.',
  'a comment': '# Rules\n\n<!-- generated: do not edit -->\n\n- One',
  'a table': '| Service | Owner |\n|---|---|\n| shop | Mia |',
  'front matter': '---\nname: shop\n---\n\n# Shop',
  'other list marks': '* one\n* two',
  'a wrapped list line that is not lined up': '- one\ntwo',
  'a link the editor refuses': '[run](javascript:alert)',
  'a spaced list': '- one\n\n- two',
  'an image': 'See ![the map](map.png).',
  'a reference link': '[notes][1]\n\n[1]: https://example.com',
  'Windows line ends': '# Rules\r\n\r\n- One\r\n',
  'extra blank lines': 'one\n\n\n\ntwo',
  'underlined headings': 'Rules\n=====\n\nBe kind.',
};

describe('instructions in the rich editor', () => {
  // The reader uses the browser's own HTML parser, so the samples need one.
  beforeAll(() => { const window = new Window(); vi.stubGlobal('window', window); vi.stubGlobal('document', window.document); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it.each(Object.entries(opensRich))('writes back exactly: %s', (_name, markdown) => {
    const parsed = parseInstructions(markdown);
    expect(parsed).not.toBeNull();
    expect(serializeInstructions(parsed!.document) + parsed!.ending).toBe(markdown);
  });

  it.each(Object.entries(opensPlain))('leaves to the plain editor: %s', (_name, markdown) => {
    expect(parseInstructions(markdown)).toBeNull();
  });

  it('changes only the edited line', () => {
    const { document, ending } = parseInstructions(STOREFRONT)!;
    const edited = JSON.parse(JSON.stringify(document).replace('Tag it', 'Tag it as <version>'));
    expect(serializeInstructions(edited) + ending).toBe(STOREFRONT.replace('Tag it', 'Tag it as <version>'));
  });

  it('keeps apart two paragraphs that were a paragraph and its list', () => {
    const { document } = parseInstructions('Rules:\n- One')!;
    document.content![1] = { type: 'paragraph', content: [{ type: 'text', text: 'One' }] };
    expect(serializeInstructions(document)).toBe('Rules:\n\nOne');
  });

  it('puts bold on half of some code on all of it', () => {
    const code = { type: 'code' };
    expect(serializeInstructions({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'pnpm ', marks: [code] }, { type: 'text', text: 'test', marks: [{ type: 'bold' }, code] }] }] })).toBe('**`pnpm test`**');
  });

  it('opens again what it saved, whatever was typed', () => {
    for (const text of ['a * b *c*', '<div>hi</div>', '`x', 'a_b_c', '[x](y)', '**b**', '&amp;', '\\', 'https://example.com/a_b', '$HOME/*']) {
      const saved = serializeInstructions({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, { type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: 'End' }] }] });
      expect([text, parseInstructions(saved)?.document.content?.length]).toEqual([text, 2]);
    }
  });
});
