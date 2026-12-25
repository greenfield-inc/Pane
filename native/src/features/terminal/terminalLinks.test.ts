import { expect, it } from 'vitest';

import { hostLinkAt } from './terminalLinks';

it('finds the page on the computer under a tap, and nothing beside it or on the web', () => {
  const line = '  ➜  Local:   http://localhost:5173/app?x=1. See https://example.com or file:///Users/someone/plan.html';
  const at = (word: string) => hostLinkAt(line, line.indexOf(word));
  expect(at('localhost')).toBe('http://localhost:5173/app?x=1');
  expect(at('plan.html')).toBe('file:///Users/someone/plan.html');
  expect(at('Local:')).toBeNull();
  expect(at('. See')).toBeNull();
  expect(at('example.com')).toBeNull();
});
