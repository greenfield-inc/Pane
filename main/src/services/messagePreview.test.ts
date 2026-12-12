import { describe, expect, it } from 'vitest';
import { messagePreview } from './messagePreview';

describe('messagePreview', () => {
  it.each([
    ['## Done\n\n**PR [#12](https://example.com/12)** is _green_ and ~~red~~ *ready*.', 'Done PR #12 is green and red ready.'],
    ['- [x] First\n- Second\n\n> Quoted', 'First Second Quoted'],
    ['Run `__init__` with **`a * b`**:\n\n```ts\nconst x = 1;\n```\n\n---\nnext', 'Run __init__ with a * b: const x = 1; next'],
    ['| Name | State |\n| --- | :-: |\n| one | ok |', 'Name State one ok'],
    ['![shot](a.png) <https://example.com> <!-- hidden -->', 'shot https://example.com'],
    ['Use [a](https://x.y/Foo_(bar)) now', 'Use a now'],
    ['snake_case_name, 2 * 3 * 4 and Array<string> stay', 'snake_case_name, 2 * 3 * 4 and Array<string> stay'],
  ])('flattens %j', (markdown, expected) => {
    expect(messagePreview(markdown)).toBe(expected);
  });

  it('cuts a long message at 160 characters without splitting one', () => {
    const preview = messagePreview('😀'.repeat(5_000))!;
    expect([...preview]).toHaveLength(160);
    expect(preview).toBe(`${'😀'.repeat(159)}…`);
  });

  it('drops an inline image the source cut left unfinished', () => {
    expect(messagePreview(`Here it is: ![x](data:image/png;base64,${'A'.repeat(5_000)})`)).toBe('Here it is:');
  });

  it('has nothing to show for a message that is only markup', () => {
    expect(messagePreview('---\n\n```\n```\n')).toBeUndefined();
  });
});
