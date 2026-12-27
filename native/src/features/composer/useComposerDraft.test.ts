import { createElement, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { drawTouchable } from '@/testing/touch';

vi.mock('./composerDrafts', async () => {
  const { DraftStore } = await import('./draftStore');
  return { composerDraftStore: new DraftStore({ read: () => '', write: () => undefined }) };
});
const { useComposerDraft } = await import('./useComposerDraft');

/** One message box, which shows the open tab's draft as a column of a Pane does. */
let box: ReturnType<typeof useComposerDraft>;
let openTab: (key: string) => void;
function Box() {
  const [key, setKey] = useState('A');
  openTab = setKey;
  box = useComposerDraft(key);
  return null;
}
let close: () => void;
function Phone() {
  const [shown, setShown] = useState(true);
  close = () => setShown(false);
  return shown ? createElement(Box) : null;
}
const settle = () => vi.advanceTimersByTimeAsync(100);
const open = async (key: string) => { openTab(key); await settle(); };
const type = async (text: string, cursor = text.length) => {
  box.setDraft(text);
  box.onSelectionChange({ start: cursor, end: cursor });
  await settle();
};

beforeEach(async () => {
  vi.useFakeTimers();
  drawTouchable(createElement(Phone));
  await settle();
  await open('B');
  await type('');
  await open('A');
  await type('fix the build');
});
afterEach(async () => {
  close();
  await settle();
  vi.useRealTimers();
});

it('puts a file at the cursor of its own box, also after a look at another tab', async () => {
  box.onSelectionChange({ start: 8, end: 13 });
  const land = box.insertLater();
  await open('B');
  await open('A');
  await type('fix the build using the picture');
  land('/p/shot.png');
  await settle();
  expect(box.draft).toBe('fix the build using the picture /p/shot.png ');
});

it('puts a file at the end of its own box while another tab is open', async () => {
  const land = box.insertLater();
  await open('B');
  await type('run the tests');
  land('/p/shot.png');
  await settle();
  expect(box.draft).toBe('run the tests');
  await open('A');
  expect(box.draft).toBe('fix the build /p/shot.png ');
});
