import { expect, it } from 'vitest';

import { linkTarget } from './linkTarget';

it('opens web pages and Panes, and nothing for a file on the computer', () => {
  expect(linkTarget('https://example.com/plan')).toEqual({ kind: 'web', url: 'https://example.com/plan' });
  expect(linkTarget('pane://open?pane=p-1&panel=t-2')).toEqual({ kind: 'pane', paneId: 'p-1', panelId: 't-2' });
  expect(linkTarget('pane://open?pane=p-1')).toEqual({ kind: 'pane', paneId: 'p-1' });
  expect(linkTarget('file:///Users/you/plan.html')).toBeUndefined();
  expect(linkTarget('pane://open?session=s-1')).toBeUndefined();
  expect(linkTarget(undefined)).toBeUndefined();
});
