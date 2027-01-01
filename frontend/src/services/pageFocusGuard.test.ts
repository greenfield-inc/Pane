// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { allowPageFocus, installPageFocusGuard, type PageFocusGuardDeps } from './pageFocusGuard';

let now = 1_000;
let keep = false;
let asked = 0;
let stop: () => void = () => undefined;
/** Where the guard told main focus settled after each page took it. */
let settledWith: string[] = [];

function deps(mayKeep: PageFocusGuardDeps['mayKeep']): PageFocusGuardDeps {
  return { mayKeep, settled: (_page, where) => { settledWith.push(where); }, now: () => now };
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
afterEach(() => {
  stop();
  document.body.replaceChildren();
});

it('gives focus back to the chat when an agent\'s click moves it into the page', async () => {
  const { chat, page } = setup();
  page.focus();
  await settle();
  expect(asked).toBe(1);
  expect(document.activeElement).toBe(chat);
  // Keys main held while the page had focus go to the chat.
  expect(settledWith).toEqual(['returned']);
});

it('leaves focus in the page when the person clicked there, and stays out of their way afterwards', async () => {
  const { chat, page } = setup();
  keep = true;
  page.focus();
  await settle();
  expect(document.activeElement).toBe(page);
  expect(settledWith).toEqual(['kept']);
  // While the person is in the page, the agent's calls take nothing away and nothing is asked again.
  keep = false;
  page.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await settle();
  expect(document.activeElement).toBe(page);
  expect(asked).toBe(1);
  chat.focus();
  expect(document.activeElement).toBe(chat);
  // Main hears they left, so it holds keys an agent's next click would send to the page.
  expect(settledWith.at(-1)).toBe('left');
});

it('lets Pane move focus into a page for the person (region keys, find) without asking', async () => {
  const { page } = setup();
  allowPageFocus(page);
  page.focus();
  await settle();
  expect(document.activeElement).toBe(page);
  expect(asked).toBe(0);
  expect(settledWith).toEqual(['kept']);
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
  // Not where the page took focus from, so main drops the keys it caught.
  expect(settledWith).toEqual(['left']);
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

/** A Tab press as the browser runs it: the key, then the focus move it makes. */
function tab(from: HTMLElement, to: HTMLElement | undefined): void {
  from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  to?.focus();
}

it('lets Tab move focus into a page', async () => {
  const { chat, page } = setup();
  tab(chat, page);
  await settle();
  expect(document.activeElement).toBe(page);
  expect(asked).toBe(0);
});

it('gives focus back when an agent clicks just after Tab moved the person between Pane\'s controls', async () => {
  const { chat, page, button } = setup();
  tab(chat, button);
  await settle();
  page.focus();
  await settle();
  expect(asked).toBe(1);
  expect(document.activeElement).toBe(button);
});

it('gives focus back when an agent clicks just after a Tab that moved nothing (a terminal\'s completion)', async () => {
  const { chat, page } = setup();
  tab(chat, undefined);
  await settle();
  page.focus();
  await settle();
  expect(document.activeElement).toBe(chat);
});

it('gives focus back when Pane meant to focus another page', async () => {
  const { chat, page } = setup();
  allowPageFocus(document.createElement('webview'));
  page.focus();
  await settle();
  expect(document.activeElement).toBe(chat);
});

it('ignores main\'s older answer once the person left the page and came back to it', async () => {
  const { chat, page } = setup();
  stop();
  const answers: Array<(value: boolean) => void> = [];
  stop = installPageFocusGuard(deps(() => new Promise(resolve => { answers.push(resolve); })));
  page.focus();
  await settle();
  chat.focus();
  page.focus();
  await settle();
  expect(answers).toHaveLength(2);
  answers[1](true);
  await settle();
  answers[0](false);
  await settle();
  expect(document.activeElement).toBe(page);
  expect(settledWith.at(-1)).toBe('kept');
});

it('says focus did not return when what the page took it from is gone', async () => {
  const { chat, page } = setup();
  page.focus();
  chat.remove();
  await settle();
  expect(document.activeElement).toBe(document.body);
  expect(settledWith).toEqual(['left']);
});

it('knows where the person is in a window in the background, where focus moves without an event', async () => {
  const { chat, page, button } = setup();
  const silence = (event: Event) => event.stopImmediatePropagation();
  stop();
  for (const type of ['focusin', 'focusout']) window.addEventListener(type, silence, true);
  stop = installPageFocusGuard(deps(async () => { asked += 1; return false; }));
  const agentCall = () => window.dispatchEvent(new CustomEvent('browser-panel:busy', { detail: { panelId: 'tab', busy: true } }));
  button.focus();
  agentCall();
  await settle();
  page.focus();
  agentCall();
  await settle();
  for (const type of ['focusin', 'focusout']) window.removeEventListener(type, silence, true);
  expect(chat).not.toBe(document.activeElement);
  expect(document.activeElement).toBe(button);
  expect(settledWith).toEqual(['returned']);
});
