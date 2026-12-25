import { describe, expect, it } from 'vitest';

import { LINK_ACTION_LABELS, linkActions } from './linkActions';

const labels = (url: string, paneId?: string) => linkActions(url, paneId).map(action => LINK_ACTION_LABELS[action]);

describe('linkActions', () => {
  it('offers the desktop popover’s three actions for a web link in a Pane', () => {
    expect(labels('https://example.com/docs', 'pane-1')).toEqual(['Open in Pane', 'Open in browser', 'Copy link', 'Share link']);
  });

  it('never offers the phone’s browser a page on the computer', () => {
    expect(labels('http://localhost:5173/', 'pane-1')).toEqual(['Open in Pane', 'Copy link', 'Share link']);
    expect(labels('file:///Users/you/plan.html')).toEqual(['Copy link', 'Share link']);
  });

  it('leaves out Open in Pane outside a Pane', () => {
    expect(labels('https://example.com/docs')).toEqual(['Open in browser', 'Copy link', 'Share link']);
  });

  it('leaves out Open in Pane for a scheme Pane’s browser tab refuses', () => {
    expect(labels('mailto:someone@example.com', 'pane-1')).toEqual(['Open in browser', 'Copy link', 'Share link']);
  });

  it('only copies a relative link, which means nothing outside its page', () => {
    expect(labels('./notes.md', 'pane-1')).toEqual(['Copy link']);
  });
});
