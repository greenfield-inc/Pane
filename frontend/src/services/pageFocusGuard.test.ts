// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { allowPageFocus, installPageFocusGuard, type PageFocusGuardDeps } from './pageFocusGuard';

let now = 1_000;
let keep = false;
let asked = 0;
let stop: () => void = () => undefined;
/** Where the guard told main focus settled after each page took it: true when it went back to the window. */
let settledWith: boolean[] = [];

function deps(mayKeep: PageFocusGuardDeps['mayKeep']): PageFocusGuardDeps {
  return { mayKeep, settled: (_page, returned) => { settledWith.push(returned); }, now: () => now };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

function setup() {
  document.body.innerHTML = '<textarea aria-label="Message Claude"></textarea><webview tabindex="0"></webview><button>Send</button>';
  const chat = document.querySelector('textarea')!;
  // SAFETY: the markup above holds one webview.
  const page = document.querySelector('webview') as HTMLElement;
  chat.focus();
  stop = installPageFocusGuard(deps(async () => { asked += 1; return keep; }));
  return { chat, page, button: document.querySelector('button')! };
}

// Each test starts well after the one before, so a Pane move into a page (allowPageFocus) never carries over.
beforeEach(() => { now += 60_000; keep = false; asked = 0; settledWith = []; });
afterEach(() => stop());

it('gives focus back to the chat when an agent\'s click moves it into the page', async () => {
  const { chat, page } = setup();
  page.focus();
  await settle();
  expect(asked).toBe(1);
  expect(document.activeElement).toBe(chat);
  // Keys main held while the page had focus go to the chat.
  expect(settledWith).toEqual([true]);
});

it('leaves focus in the page when the person clicked there, and stays out of their way afterwards', async () => {
  const { chat, page } = setup();
  keep = true;
  page.focus();
  await settle();
  expect(document.activeElement).toBe(page);
  expect(settledWith).toEqual([false]);
  // While the person is in the page, the agent's calls take nothing away and nothing is asked again.
  keep = false;
  page.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await settle();
  expect(document.activeElement).toBe(page);
  expect(asked).toBe(1);
  chat.focus();
  expect(document.activeElement).toBe(chat);
  // Main hears they left, so it holds keys an agent's next click would send to the page.
  expect(settledWith).toEqual([false, true]);
});

it('lets Pane move focus into a page for the person (region keys, find, Tab) without asking', async () => {
  const { page } = setup();
  allowPageFocus();
  page.focus();
  await settle();
  expect(document.activeElement).toBe(page);
  expect(asked).toBe(0);
  expect(settledWith).toEqual([false]);
});

it('leaves the person\'s newer focus alone when main answers late', async () => {
  const { page, button } = setup();
  let answer: (value: boolean) => void = () => undefined;
  stop();
  stop = installPageFocusGuard(deps(() => new Promise(resolve => { answer = resolve; })));
  page.focus();
  await settle();
  button.focus();
  answer(false);
  await settle();
  expect(document.activeElement).toBe(button);
  expect(settledWith).toEqual([true]);
});

it('looks again when the window comes back, for a page that took focus while it was away', async () => {
  const { page } = setup();
  // Chromium moves focus into a page without any focus event while the window is in the background.
  stop();
  page.focus();
  stop = installPageFocusGuard(deps(async () => { asked += 1; return false; }));
  window.dispatchEvent(new FocusEvent('focus'));
  await settle();
  expect(asked).toBe(1);
  expect(document.activeElement).not.toBe(page);
});

it('looks when an agent\'s call on a tab ends, for a page that took focus without an event', async () => {
  const { page } = setup();
  stop();
  page.focus();
  stop = installPageFocusGuard(deps(async () => { asked += 1; return false; }));
  window.dispatchEvent(new CustomEvent('browser-panel:busy', { detail: { panelId: 'tab', busy: false } }));
  await settle();
  expect(asked).toBe(1);
  expect(document.activeElement).not.toBe(page);
});
