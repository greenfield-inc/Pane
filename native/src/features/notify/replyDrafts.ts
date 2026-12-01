/**
 * What the person has typed on an approval and not sent, kept while the app runs so that leaving
 * the card (Next, a flick, Back) and coming back shows it again. Keyed by the approval and the
 * form it was typed in. A secret is never kept here.
 */
const drafts = new Map<string, string>();

/** The most drafts kept; the oldest goes first. */
const MAX_DRAFTS = 50;

export function replyDraft(key: string): string {
  return drafts.get(key) ?? '';
}

/** Keeps `text` as the draft for `key`; empty text forgets it. */
export function keepReplyDraft(key: string, text: string): void {
  drafts.delete(key);
  if (!text) return;
  drafts.set(key, text);
  if (drafts.size > MAX_DRAFTS) {
    const oldest = drafts.keys().next();
    if (!oldest.done) drafts.delete(oldest.value);
  }
}

export function clearReplyDrafts(): void {
  drafts.clear();
}
