import { expect, type Locator } from '@playwright/test';

/**
 * The chat input is an editor (ChatComposerEditor, T-198), not a <textarea>: its element carries
 * the draft as `value` and has `setSelectionRange`, but Playwright's toHaveValue and inputValue
 * take only real form fields. These read and move it the same way.
 */
type ComposerElement = HTMLElement & { value: string; selectionStart: number; selectionEnd: number; setSelectionRange(start: number, end: number): void };

export function composerValue(box: Locator): Promise<string> {
  // SAFETY: every [data-chat-composer] element is ChatComposerEditor's, which defines these members.
  return box.evaluate(element => (element as ComposerElement).value);
}

/** Waits for the draft to read `text` (toHaveValue for the editor), with the config's expect timeout. */
export async function expectComposerValue(box: Locator, text: string, options?: { timeout?: number }): Promise<void> {
  await expect(box).toHaveJSProperty('value', text, options);
}

export function composerSelection(box: Locator): Promise<[number, number]> {
  return box.evaluate(element => {
    // SAFETY: as in composerValue.
    const composer = element as ComposerElement;
    return [composer.selectionStart, composer.selectionEnd];
  });
}

/** Focuses the input and selects [start, end) of its draft. */
export async function selectInComposer(box: Locator, start: number, end = start): Promise<void> {
  await box.evaluate((element, [from, to]) => {
    element.focus();
    // SAFETY: as in composerValue.
    (element as ComposerElement).setSelectionRange(from, to);
  }, [start, end] as const);
}
