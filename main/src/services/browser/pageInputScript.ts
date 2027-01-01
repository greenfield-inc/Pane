/**
 * Runs in each browser page's isolated preload world (browserPagePreload.ts), before the page's
 * scripts and immune to their prototype overrides. It tells main that the person edited text
 * through a path Electron reports no input event for: IME and composition, a paste into
 * contenteditable, or any other DOM input. It sends no text, no input type and nothing about the
 * page, and a held key costs at most one message a second.
 */
export function reportPageInput(notify: () => void): void {
  const nonTextInputs = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
  let lastSent = -Infinity;

  /** Whether the event's target takes text, so toggling a checkbox or moving a slider says nothing. */
  const editsText = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLInputElement) return !nonTextInputs.has(target.type.toLowerCase());
    if (target instanceof HTMLTextAreaElement) return true;
    // `isContentEditable` is an HTMLElement member, but an SVG target is an Element too.
    if ('isContentEditable' in target && target.isContentEditable === true) return true;
    return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
  };

  const signal = (event: Event) => {
    // A page can dispatch its own input events; only the person's count.
    if (!event.isTrusted) return;
    const target = event.composedPath?.().find((node): node is Element => node instanceof Element) ?? event.target;
    if (!editsText(target)) return;
    const now = Date.now();
    if (now - lastSent < 1_000) return;
    lastSent = now;
    notify();
  };

  document.addEventListener('input', signal, true);
  document.addEventListener('compositionend', signal, true);
}